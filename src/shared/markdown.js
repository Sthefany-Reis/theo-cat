'use strict';
// A small, safe Markdown parser for chat replies. It produces a plain data structure; the chat
// window turns it into DOM nodes with textContent only, so model output can never inject HTML.
// Handles what chat answers use: paragraphs, headings, lists, quotes, rules, fenced code
// (an unclosed fence while streaming is still shown as code), tables, and inline
// `code`, **bold**, *italic* and [links](https://...).
(function (root) {
  // Inline formatting. Bold and italic can hold other formatting (a link in bold, italic in bold):
  // then their node also has `kids`. `*` and `_` only count at word edges, so snake_case_names and
  // sums like 2*3*4 stay as they are.
  const URL = String.raw`https?:\/\/[^\s<>()\[\]]*[^\s<>()\[\].,!?;:'"]`;
  const RE = new RegExp([
    '`([^`]+)`',                                                        // 1 code
    String.raw`\*\*\*([^*\n]+?)\*\*\*`,                                 // 2 bold italic
    String.raw`\*\*((?:[^*\n]|\*(?!\*))+?\*?)\*\*(?!\*)`,               // 3 bold (may end in an italic: **a *b***)
    String.raw`(?<![\p{L}\p{N}_])__((?:[^_\n]|_(?!_))+?)__(?![\p{L}\p{N}_])`, // 4 bold
    String.raw`(?<![\p{L}\p{N}*\\])\*([^*\s](?:[^*\n]*[^*\s\\])?)\*(?![\p{L}\p{N}*])`, // 5 italic
    String.raw`(?<![\p{L}\p{N}_])_([^_\s](?:[^_\n]*[^_\s])?)_(?![\p{L}\p{N}_])`,  // 6 italic
    String.raw`~~([^~\n]+)~~`,                                          // 7 struck out
    String.raw`!\[([^\]]*)\]\((${URL})\)`,                              // 8, 9 picture: shown as a link
    String.raw`\[([^\]]+)\]\((${URL})\)`,                               // 10, 11 link
    `(${URL})`,                                                         // 12 a bare web address
  ].join('|'), 'gu');

  function styled(t, v) {
    const kids = inline(v);
    return kids.length === 1 && kids[0].t === 'text' ? { t, v } : { t, v, kids };
  }

  function inline(text) {
    const out = [];
    const re = new RegExp(RE.source, RE.flags);
    let last = 0, m;
    const push = n => {
      const prev = out[out.length - 1];
      if (n.t === 'text' && prev && prev.t === 'text' && !prev.kids) prev.v += n.v; else out.push(n);
    };
    while ((m = re.exec(text))) {
      if (m.index > last) push({ t: 'text', v: text.slice(last, m.index) });
      if (m[1] !== undefined) push({ t: 'code', v: m[1] });
      else if (m[2] !== undefined) push({ t: 'b', v: m[2], kids: [{ t: 'i', v: m[2] }] });
      else if (m[3] !== undefined || m[4] !== undefined) push(styled('b', m[3] !== undefined ? m[3] : m[4]));
      else if (m[5] !== undefined || m[6] !== undefined) push(styled('i', m[5] !== undefined ? m[5] : m[6]));
      else if (m[7] !== undefined) push({ t: 's', v: m[7] });
      else if (m[8] !== undefined) push({ t: 'a', v: '🖼 ' + (m[8] || 'picture'), href: m[9] });
      else if (m[10] !== undefined) push({ t: 'a', v: m[10], href: m[11] });
      else push({ t: 'a', v: m[12], href: m[12] });
      last = re.lastIndex;
    }
    if (last < text.length) push({ t: 'text', v: text.slice(last) });
    // \* and \_ written to show a real star or underscore
    for (const n of out) if (n.t === 'text') n.v = n.v.replace(/\\([*_`~\\[\]])/g, '$1');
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
        const items = [], depths = [];
        const base = /^\s*/.exec(line)[0].length;
        while (i < lines.length && li.test(lines[i])) {
          // an item indented under the one before is a sub-point (shown nested, not numbered)
          const depth = /^\s*/.exec(lines[i])[0].length >= base + 2 && items.length ? 1 : 0;
          let item = lines[i++].replace(li, '');
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !li.test(lines[i])) item += ' ' + lines[i++].trim();
          items.push(inline(item)); depths.push(depth);
        }
        blocks.push(depths.some(d => d) ? { type: 'list', ordered, items, depths } : { type: 'list', ordered, items });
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
