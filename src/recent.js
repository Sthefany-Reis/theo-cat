'use strict';
// Ask Theo's recent questions: shown in an empty chat so they're easy to ask again. Saved on this
// computer only (ask-recent.json in Theo's data folder), and cleared with "Clear".

const MAX_RECENT = 8;

/** Recent questions, newest first, without repeats; returns a new list. */
function remember(list, text, max = MAX_RECENT) {
  const q = String(text || '').trim();
  const rest = (Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x.trim() && x !== q);
  return (q ? [q, ...rest] : rest).slice(0, max);
}

module.exports = { remember, MAX_RECENT };
