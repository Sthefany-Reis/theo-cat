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
