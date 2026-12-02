'use strict';
// A small, safe Markdown parser for chat replies. It produces a plain data structure; the chat
// window turns it into DOM nodes with textContent only, so model output can never inject HTML.
// Handles what chat answers use: paragraphs, headings, lists, quotes, rules, fenced code
// (an unclosed fence while streaming is still shown as code), tables, and inline
// `code`, **bold**, *italic* and [links](https://...).
(function (root) {
  function inline(text) {
    const out = [];
    const re = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push({ t: 'text', v: text.slice(last, m.index) });
      if (m[1] !== undefined) out.push({ t: 'code', v: m[1] });
      else if (m[2] !== undefined || m[3] !== undefined) out.push({ t: 'b', v: m[2] !== undefined ? m[2] : m[3] });
      else if (m[4] !== undefined || m[5] !== undefined) out.push({ t: 'i', v: m[4] !== undefined ? m[4] : m[5] });
      else out.push({ t: 'a', v: m[6], href: m[7] });
      last = re.lastIndex;
    }
    if (last < text.length) out.push({ t: 'text', v: text.slice(last) });
    return out;
  }

  const isTableSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => inline(c.trim()));

  function parse(src) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/.exec(line);
      if (fence) {
        const close = fence[1];
        const code = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(close)) code.push(lines[i++]);
        const closed = i < lines.length;
        i++;
        blocks.push({ type: 'code', lang: fence[2] || '', code: code.join('\n'), closed });
        continue;
      }
      if (!line.trim()) { i++; continue; }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) { blocks.push({ type: 'heading', level: h[1].length, inl: inline(h[2]) }); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ type: 'hr' }); i++; continue; }
      if (line.trim().startsWith('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(cells(lines[i++]));
        blocks.push({ type: 'table', head, rows });
        continue;
      }
      if (/^\s*>/.test(line)) {
        const q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
        blocks.push({ type: 'quote', inl: inline(q.join(' ')) });
        continue;
      }
      const li = /^\s*([-*+]|\d+[.)])\s+/;
      if (li.test(line)) {
        const ordered = /^\s*\d/.test(line);
        const items = [];
        while (i < lines.length && li.test(lines[i])) {
          let item = lines[i++].replace(li, '');
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !li.test(lines[i])) item += ' ' + lines[i++].trim();
          items.push(inline(item));
        }
        blocks.push({ type: 'list', ordered, items });
        continue;
      }
      const para = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>|[-*+]\s|\d+[.)]\s|\|)/.test(lines[i])) para.push(lines[i++]);
      blocks.push({ type: 'para', inl: inline(para.join('\n')) });
    }
    return blocks;
  }

  const api = { parse, inline };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TheoMarkdown = api;
})(typeof window !== 'undefined' ? window : globalThis);
