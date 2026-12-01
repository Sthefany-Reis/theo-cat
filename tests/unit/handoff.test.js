'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { claudeLink, CLAUDE_NEW, MAX_URL, MAX_TEXT } = require('../../src/handoff');

test('a question becomes a claude.ai link with the question filled in', () => {
  const r = claudeLink('  Explain C++ pointers & references?  ');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.prefilled, true);
  assert.strictEqual(r.text, 'Explain C++ pointers & references?');
  assert.strictEqual(r.url, CLAUDE_NEW + '?q=Explain%20C%2B%2B%20pointers%20%26%20references%3F');
  assert.strictEqual(new URL(r.url).searchParams.get('q'), r.text);
});

test('new lines and non-English text survive the link', () => {
  const q = 'Línea uno\nline two — 猫';
  assert.strictEqual(new URL(claudeLink(q).url).searchParams.get('q'), q);
});

test('an empty question is refused', () => {
  for (const q of ['', '   \n ', null, undefined]) assert.deepStrictEqual(claudeLink(q), { ok: false, message: 'Type a question first.' });
});

test('a very long question opens an empty chat and goes by the clipboard', () => {
  const q = 'x'.repeat(MAX_URL);
  const r = claudeLink(q);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.prefilled, false);
  assert.strictEqual(r.url, CLAUDE_NEW);
  assert.strictEqual(r.text, q);
});

test('the link always points at claude.ai, whatever is typed', () => {
  const r = claudeLink('https://evil.example/?a=1#x');
  assert.strictEqual(new URL(r.url).origin, 'https://claude.ai');
  assert.strictEqual(claudeLink('y'.repeat(MAX_TEXT + 50)).text.length, MAX_TEXT);
});

const { remember, isClaudePage, MAX_RECENT } = require('../../src/handoff');

test('recent questions: newest first, no repeats, limited', () => {
  let l = [];
  for (const q of ['a', 'b', 'a', '  ', 'c']) l = remember(l, q);
  assert.deepStrictEqual(l, ['c', 'a', 'b']);
  for (let i = 0; i < 20; i++) l = remember(l, 'q' + i);
  assert.strictEqual(l.length, MAX_RECENT);
  assert.strictEqual(l[0], 'q19');
  assert.deepStrictEqual(remember('not a list', 'x'), ['x']);
});

test('only Claude and Anthropic pages stay inside Theo’s Claude window', () => {
  for (const u of ['https://claude.ai/new', 'https://claude.ai/chat/123', 'https://www.anthropic.com/legal', 'https://support.claude.ai/x'])
    assert.strictEqual(isClaudePage(u), true, u);
  for (const u of ['http://claude.ai/new', 'https://claude.ai.evil.com/', 'https://evilclaude.ai/', 'https://accounts.google.com/', 'https://example.com/?u=https://claude.ai', 'javascript:alert(1)', 'not a url'])
    assert.strictEqual(isClaudePage(u), false, u);
  assert.strictEqual(isClaudePage('http://127.0.0.1:5000/new', ['127.0.0.1:5000']), true);
});
