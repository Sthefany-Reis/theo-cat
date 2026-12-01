'use strict';
// Ask Theo hands your question to Claude (claude.ai) or Gemini (gemini.google.com), where your own
// account answers it (free works), either right in the Ask Theo window or in your browser. Theo itself never
// calls an AI service, so it needs no API key and nothing is billed through Theo.

const ASSISTANTS = {
  claude: {
    name: 'Claude', company: 'Anthropic', newChat: 'https://claude.ai/new',
    hosts: ['claude.ai', 'anthropic.com'],             // pages allowed inside Ask Theo
    prefill: true,                                     // reads the question from ?q=
  },
  gemini: {
    name: 'Gemini', company: 'Google', newChat: 'https://gemini.google.com/app',
    hosts: ['gemini.google.com', 'consent.google.com'], // Gemini itself, and Google's cookie choices page
    prefill: false,                                    // Theo pastes the question into its box instead
  },
};
const assistantId = id => (ASSISTANTS[id] ? id : 'claude');

const CLAUDE_NEW = ASSISTANTS.claude.newChat;
// Very long links can be cut off or refused, so longer questions open an empty chat instead and
// travel by the clipboard only (the window says to press Ctrl+V).
const MAX_URL = 6000;
const MAX_TEXT = 100000;
const MAX_RECENT = 8;

/**
 * Builds the link that opens the assistant with the question filled in (both sites read ?q=).
 * @param {string} text  the question
 * @param {string} [base] the "new chat" address (tests use a local stand-in)
 * @returns {{ok:false, message:string} | {ok:true, url:string, prefilled:boolean, text:string}}
 */
function askLink(text, base = CLAUDE_NEW) {
  const q = String(text || '').slice(0, MAX_TEXT).trim();
  if (!q) return { ok: false, message: 'Type a question first.' };
  const url = base + '?q=' + encodeURIComponent(q);
  if (url.length <= MAX_URL) return { ok: true, url, prefilled: true, text: q };
  return { ok: true, url: base, prefilled: false, text: q };
}
const claudeLink = askLink;

/** Recent questions, newest first, without repeats; returns a new list. */
function remember(list, text, max = MAX_RECENT) {
  const q = String(text || '').trim();
  const rest = (Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x.trim() && x !== q);
  return (q ? [q, ...rest] : rest).slice(0, max);
}

// Is this one of the assistant's own pages? Everything else (links in answers, help pages) opens
// in the normal browser.
function isAssistantPage(id, url, extraHosts = []) {
  let u;
  try { u = new URL(url); } catch (e) { return false; }
  if (extraHosts.includes(u.host)) return true;   // tests: the local stand-in page
  if (u.protocol !== 'https:') return false;
  return ASSISTANTS[assistantId(id)].hosts.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
}
const isClaudePage = (url, extraHosts) => isAssistantPage('claude', url, extraHosts);

// Third-party sign-in pages Claude may send you to. Apple's and Microsoft's work inside Ask Theo;
// Google refuses to sign in inside apps, so Theo points you to email sign-in instead.
const APPLE_SIGN_IN = ['appleid.apple.com', 'idmsa.apple.com'];
const MICROSOFT_SIGN_IN = ['login.live.com', 'login.microsoftonline.com', 'account.live.com'];
function signInPage(url) {
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.hostname === 'accounts.google.com') return 'google';
  if (APPLE_SIGN_IN.includes(u.hostname)) return 'apple';
  if (MICROSOFT_SIGN_IN.includes(u.hostname)) return 'microsoft';
  return null;
}

module.exports = {
  ASSISTANTS, assistantId, askLink, claudeLink, remember, isAssistantPage, isClaudePage, signInPage,
  CLAUDE_NEW, MAX_URL, MAX_TEXT, MAX_RECENT,
};
