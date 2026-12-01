'use strict';
// "Ask in Claude": Theo hands your question to Claude on claude.ai, where your own Claude
// account (free or paid) answers it. Theo itself never calls an AI service, so it needs no API
// key and nothing is billed through Theo.

const CLAUDE_NEW = 'https://claude.ai/new';
// Very long links can be cut off by the browser or refused by the server, so longer questions
// open an empty chat instead and travel by the clipboard only (the window says to press Ctrl+V).
const MAX_URL = 6000;
const MAX_TEXT = 100000;

/**
 * Builds the link that opens Claude with the question.
 * @returns {{ok:false, message:string} | {ok:true, url:string, prefilled:boolean, text:string}}
 */
function claudeLink(text) {
  const q = String(text || '').slice(0, MAX_TEXT).trim();
  if (!q) return { ok: false, message: 'Type a question first.' };
  const url = CLAUDE_NEW + '?q=' + encodeURIComponent(q);
  if (url.length <= MAX_URL) return { ok: true, url, prefilled: true, text: q };
  return { ok: true, url: CLAUDE_NEW, prefilled: false, text: q };
}

module.exports = { claudeLink, CLAUDE_NEW, MAX_URL, MAX_TEXT };
