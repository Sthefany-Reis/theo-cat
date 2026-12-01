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

const { signInPage } = require('../../src/handoff');

test('Google and Apple sign-in pages are recognised (and nothing else)', () => {
  assert.strictEqual(signInPage('https://accounts.google.com/o/oauth2/v2/auth?client_id=x'), 'google');
  assert.strictEqual(signInPage('https://appleid.apple.com/auth/authorize?x=1'), 'apple');
  assert.strictEqual(signInPage('https://idmsa.apple.com/appleauth/'), 'apple');
  for (const u of ['http://accounts.google.com/', 'https://accounts.google.com.evil.com/', 'https://apple.com/', 'https://claude.ai/login', 'nope'])
    assert.strictEqual(signInPage(u), null, u);
});

const { isAssistantPage, assistantId } = require('../../src/handoff');

test('Microsoft sign-in is recognised; Claude’s page stays on Claude', () => {
  assert.strictEqual(signInPage('https://login.live.com/oauth20_authorize.srf'), 'microsoft');
  assert.strictEqual(isAssistantPage('claude', 'https://claude.ai/chat/1'), true);
  assert.strictEqual(isAssistantPage('claude', 'https://chatgpt.com/'), false);
  assert.strictEqual(assistantId('chatgpt'), 'claude');   // 2.3's ChatGPT choice falls back to Claude
});

test('Gemini: its own pages stay inside, the rest of Google does not', () => {
  const { isAssistantPage: page, assistantId: aid, ASSISTANTS: A } = require('../../src/handoff');
  assert.strictEqual(aid('gemini'), 'gemini');
  assert.strictEqual(A.gemini.prefill, false);
  assert.strictEqual(page('gemini', 'https://gemini.google.com/app/abc'), true);
  assert.strictEqual(page('gemini', 'https://consent.google.com/m?continue=x'), true);
  for (const x of ['https://www.google.com/', 'https://accounts.google.com/', 'https://mail.google.com/', 'https://gemini.google.com.evil.com/'])
    assert.strictEqual(page('gemini', x), false, x);
});
