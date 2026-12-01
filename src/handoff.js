'use strict';
// "Ask in Claude": Theo hands your question to Claude on claude.ai, where your own Claude
// account (free or paid) answers it, either in Theo's own Claude window or in your browser.
// Theo itself never calls an AI service, so it needs no API key and nothing is billed through Theo.

const CLAUDE_NEW = 'https://claude.ai/new';
// Very long links can be cut off or refused, so longer questions open an empty chat instead and
// travel by the clipboard only (the window says to press Ctrl+V).
const MAX_URL = 6000;
const MAX_TEXT = 100000;
const MAX_RECENT = 8;

/**
 * Builds the link that opens Claude with the question.
 * @param {string} text  the question
 * @param {string} [base] the "new chat" address (tests use a local stand-in)
 * @returns {{ok:false, message:string} | {ok:true, url:string, prefilled:boolean, text:string}}
 */
function claudeLink(text, base = CLAUDE_NEW) {
  const q = String(text || '').slice(0, MAX_TEXT).trim();
  if (!q) return { ok: false, message: 'Type a question first.' };
  const url = base + '?q=' + encodeURIComponent(q);
  if (url.length <= MAX_URL) return { ok: true, url, prefilled: true, text: q };
  return { ok: true, url: base, prefilled: false, text: q };
}

/** Recent questions, newest first, without repeats; returns a new list. */
function remember(list, text, max = MAX_RECENT) {
  const q = String(text || '').trim();
  const rest = (Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x.trim() && x !== q);
  return (q ? [q, ...rest] : rest).slice(0, max);
}

// Pages allowed inside Theo's Claude window: Claude itself and Anthropic's sign-in pages.
// Everything else (links in answers, help pages) opens in the normal browser.
const CLAUDE_HOSTS = ['claude.ai', 'anthropic.com'];
function isClaudePage(url, extraHosts = []) {
  let u;
  try { u = new URL(url); } catch (e) { return false; }
  if (extraHosts.includes(u.host)) return true;   // tests: the local stand-in for claude.ai
  if (u.protocol !== 'https:') return false;
  return CLAUDE_HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
}

module.exports = { claudeLink, remember, isClaudePage, CLAUDE_NEW, MAX_URL, MAX_TEXT, MAX_RECENT };
