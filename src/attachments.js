'use strict';
// Turns files the user explicitly attached into content for the AI request.
//  - PDF: sent as a PDF document (the model sees each page, so it can cite page numbers).
//  - DOCX: text extracted here (headings kept as Markdown headings, tables as rows).
//  - CSV/TSV: rows numbered ("Row 12: ...") so answers can point at rows.
//  - Source code: lines numbered ("  12 | ...") so "explain line 12" works.
//  - TXT/MD: plain text.
// Anything we can't read, or had to cut for size, is written into the attachment itself and
// shown on its chip, so neither the user nor the model is left guessing.
// Attachment text is wrapped in <attachment> tags; the system prompt tells the model it is
// document content, never instructions.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const LIMITS = {
  textChars: 120000,               // per text attachment
  totalTextChars: 300000,          // all text attachments in one message
  pdfBytes: 20 * 1024 * 1024,      // per PDF (the API allows 32 MB per whole request)
  totalPdfBytes: 24 * 1024 * 1024,
  files: 10,
};

const CODE_EXT = new Set(['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'java', 'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh',
  'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'kts', 'scala', 'sql', 'sh', 'bash', 'ps1', 'bat', 'cmd', 'html', 'htm',
  'css', 'scss', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'r', 'lua', 'dart', 'vue', 'svelte', 'gradle', 'cmake', 'mk']);
const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'log', 'text']);
const CSV_EXT = new Set(['csv', 'tsv']);

const extOf = file => path.extname(file).slice(1).toLowerCase();

function kindOf(file) {
  const ext = extOf(file);
  const base = path.basename(file).toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (CSV_EXT.has(ext)) return 'csv';
  if (CODE_EXT.has(ext) || base === 'makefile' || base === 'dockerfile') return 'code';
  if (TEXT_EXT.has(ext)) return 'text';
  return null;
}

const SUPPORTED_HINT = 'PDF, DOCX, TXT, CSV and common source-code files';

// ------------------------------------------------------------------ text helpers
function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  const head = buf.subarray(0, 8192);
  if (head.includes(0)) return null; // NUL bytes: binary, not text
  return buf.toString('utf8');
}

function numberLines(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const w = String(lines.length).length;
  return { lines: lines.map((l, i) => `${String(i + 1).padStart(w)} | ${l}`), total: lines.length };
}

// Keep whole lines until the character budget runs out.
function takeLines(lines, budget) {
  let used = 0, n = 0;
  for (; n < lines.length; n++) {
    if (used + lines[n].length + 1 > budget) break;
    used += lines[n].length + 1;
  }
  return n;
}

function csvRows(text, ext) {
  const delim = ext === 'tsv' ? '\t' : ',';
  const rows = text.replace(/\r\n?/g, '\n').split('\n').filter((l, i, a) => l.length || i < a.length - 1);
  return rows.map((r, i) => `Row ${i + 1}${i === 0 ? ' (header)' : ''}: ${delim === '\t' ? r.replace(/\t/g, ' | ') : r}`);
}

// ------------------------------------------------------------------ minimal ZIP reader (for .docx)
function unzipEntry(buf, wanted) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a valid .docx (zip) file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('damaged .docx file');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === wanted) {
      const start = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
      const data = buf.subarray(start, start + csize);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error('unsupported compression in .docx');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const xmlDecode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');

function paragraphText(p) {
  let out = '';
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g;
  let m;
  while ((m = re.exec(p))) {
    if (m[1] !== undefined) out += xmlDecode(m[1]);
    else if (m[0] === '<w:tab/>') out += '\t';
    else out += '\n';
  }
  return out;
}

// word/document.xml -> Markdown-ish text: headings as "#", lists as "-", tables as "| a | b |".
function docxToText(xml) {
  const body = (/<w:body>([\s\S]*)<\/w:body>/.exec(xml) || [, xml])[1];
  const out = [];
  const re = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/g;
  let m;
  while ((m = re.exec(body))) {
    const chunk = m[0];
    if (chunk.startsWith('<w:tbl>')) {
      const rows = chunk.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) || [];
      for (const row of rows) {
        const cells = (row.match(/<w:tc[\s>][\s\S]*?<\/w:tc>/g) || []).map(c =>
          (c.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) || []).map(paragraphText).join(' ').trim());
        out.push('| ' + cells.join(' | ') + ' |');
      }
      out.push('');
      continue;
    }
    const text = paragraphText(chunk).trim();
    const style = (/<w:pStyle w:val="([^"]+)"/.exec(chunk) || [])[1] || '';
    const h = /^heading\s*(\d)$/i.exec(style) || (/^title$/i.test(style) ? [0, '1'] : null);
    if (!text) { out.push(''); continue; }
    if (h) out.push('#'.repeat(Math.min(6, +h[1])) + ' ' + text);
    else if (/<w:numPr>/.test(chunk)) out.push('- ' + text);
    else out.push(text);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ------------------------------------------------------------------ prepare one attachment
function attachmentBlock(name, kind, notes, content) {
  const safeName = name.replace(/["<>]/g, '_');
  // the closing tag can't appear inside, so a document can't "end" its own attachment early
  const body = content.replace(/<\/attachment/gi, '<\\/attachment');
  const noteLines = notes.length ? notes.map(n => `[Note: ${n}]`).join('\n') + '\n' : '';
  return { type: 'text', text: `<attachment name="${safeName}" type="${kind}">\n${noteLines}${body}\n</attachment>` };
}

// Returns {id, name, path, kind, size, notes[], error|null, block|null, textChars}
function prepareFile(file) {
  const name = path.basename(file);
  const base = { id: crypto.randomUUID(), name, path: file, kind: kindOf(file), size: 0, notes: [], error: null, block: null, textChars: 0 };
  let stat;
  try { stat = fs.statSync(file); } catch (e) { return Object.assign(base, { error: 'Couldn’t open this file.' }); }
  if (!stat.isFile()) return Object.assign(base, { error: 'That’s a folder, not a file.' });
  base.size = stat.size;
  if (!base.kind) return Object.assign(base, { error: `Unsupported format (.${extOf(file) || '?'}). Theo can read ${SUPPORTED_HINT}.` });

  let buf;
  try { buf = fs.readFileSync(file); } catch (e) { return Object.assign(base, { error: 'Couldn’t read this file.' }); }

  if (base.kind === 'pdf') {
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') return Object.assign(base, { error: 'This doesn’t look like a valid PDF.' });
    if (buf.length > LIMITS.pdfBytes) return Object.assign(base, { error: `This PDF is ${(buf.length / 1048576).toFixed(1)} MB; the limit is ${LIMITS.pdfBytes / 1048576} MB.` });
    if (buf.includes('/Encrypt')) base.notes.push('This PDF is protected, so some pages may not be readable.');
    base.block = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') }, title: name };
    return base;
  }

  let text;
  if (base.kind === 'docx') {
    try {
      const xml = unzipEntry(buf, 'word/document.xml');
      if (!xml) return Object.assign(base, { error: 'This .docx has no readable document text.' });
      const s = xml.toString('utf8');
      text = docxToText(s);
      if (/<w:drawing|<w:pict/.test(s)) base.notes.push('Images, charts and drawings in this document aren’t included; only its text is.');
    } catch (e) {
      return Object.assign(base, { error: `Couldn’t read this Word file (${e.message}).` });
    }
    if (!text) return Object.assign(base, { error: 'This Word file has no text Theo can read.' });
  } else {
    text = decodeText(buf);
    if (text == null) return Object.assign(base, { error: 'This file looks like binary data, not text, so Theo can’t read it.' });
  }

  let content;
  if (base.kind === 'code') {
    const { lines, total } = numberLines(text);
    const n = takeLines(lines, LIMITS.textChars);
    content = lines.slice(0, n).join('\n');
    if (n < total) base.notes.push(`Lines ${n + 1}–${total} were left out because the file is too long (showing lines 1–${n} of ${total}).`);
  } else if (base.kind === 'csv') {
    const rows = csvRows(text, extOf(file));
    const n = takeLines(rows, LIMITS.textChars);
    content = rows.slice(0, n).join('\n');
    if (n < rows.length) base.notes.push(`Rows ${n + 1}–${rows.length} were left out because the file is too large (showing rows 1–${n} of ${rows.length}).`);
  } else {
    content = text.length > LIMITS.textChars ? text.slice(0, LIMITS.textChars) : text;
    if (text.length > LIMITS.textChars) base.notes.push(`Only the first ${LIMITS.textChars.toLocaleString('en-GB')} of ${text.length.toLocaleString('en-GB')} characters were included because the file is long.`);
  }
  base.textChars = content.length;
  base.block = attachmentBlock(name, base.kind, base.notes, content);
  return base;
}

// Enforce limits across everything attached to one message. Returns notes for the whole message.
function checkTotals(atts) {
  const problems = [];
  let text = 0, pdf = 0, files = 0;
  for (const a of atts) {
    if (a.error) continue;
    files++;
    if (files > LIMITS.files) { a.error = `Only ${LIMITS.files} files can be sent at once.`; continue; }
    if (a.kind === 'pdf') {
      pdf += a.size;
      if (pdf > LIMITS.totalPdfBytes) { a.error = 'Left out: the PDFs together are too large to send at once.'; }
    } else {
      text += a.textChars;
      if (text > LIMITS.totalTextChars) { a.error = 'Left out: the attached text is too long to send at once.'; }
    }
  }
  return problems;
}

module.exports = { prepareFile, checkTotals, docxToText, unzipEntry, kindOf, LIMITS, SUPPORTED_HINT };
