'use strict';
// Reminders: understands everyday sentences like "remind me at 3pm to submit the form",
// "in 20 minutes call Mum", "tomorrow at 9:30 hand in the essay", and keeps the list (saved on
// this computer only). main.js checks it every few seconds and lets Theo deliver what's due.
const fs = require('fs');

const MAX_TEXT = 200;

// A time of day ("3pm", "3:15 pm", "15:30", "noon", "midnight") -> [hours, minutes], or null.
function timeOfDay(s) {
  s = s.trim().toLowerCase();
  if (s === 'noon' || s === 'midday') return [12, 0];
  if (s === 'midnight') return [0, 0];
  const m = s.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/);
  if (!m) return null;
  let h = Number(m[1]); const min = m[2] ? Number(m[2]) : 0; const ap = m[3] ? m[3][0] : '';
  if (min > 59 || h > 23 || (ap && (h < 1 || h > 12))) return null;
  if (!ap && !m[2] && h > 12) return null;            // "at 17" alone is unclear; "17:00" is fine
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  if (!ap && !m[2] && h >= 1 && h <= 7) h += 12;      // "at 3" during the day almost always means 3pm
  return [h, min];
}

const UNIT = { s: 1e3, sec: 1e3, secs: 1e3, second: 1e3, seconds: 1e3,
  m: 6e4, min: 6e4, mins: 6e4, minute: 6e4, minutes: 6e4,
  h: 36e5, hr: 36e5, hrs: 36e5, hour: 36e5, hours: 36e5,
  d: 864e5, day: 864e5, days: 864e5, week: 6048e5, weeks: 6048e5 };
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
// "tomorrow morning", "on Friday evening": the time to use when no time is given
const PART = { morning: [9, 0], afternoon: [14, 0], evening: [18, 0], night: [20, 0] };
const WORD_NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, half: 0.5 };

/**
 * Reads a reminder sentence. Returns { ok: true, at, text } or { ok: false, message }.
 * @param {string} input  e.g. "remind me at 3pm to submit the form"
 * @param {number} now    current time (ms)
 */
function parseReminder(input, now = Date.now()) {
  let s = String(input || '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(please\s+)?(can you\s+|could you\s+)?(remind me|reminder|set a reminder|remind)\b[:,]?\s*/i, '');
  let at = null, m;
  let days = 0;            // 1 = tomorrow, 2… = a weekday later on, 7 = next week
  let part = null;         // morning / afternoon / evening, for when no time is given
  const cut = re => { s = s.replace(re, ' ').replace(/\s+/g, ' ').trim(); };
  // "an hour and a half", "2 and a half hours", "1 hour and a half" -> 90 minutes, 2.5 hours, …
  const num = n => (WORD_NUM[n.toLowerCase()] != null ? WORD_NUM[n.toLowerCase()] : Number(n));
  s = s.replace(/\b(an?|one)\s+hour\s+and\s+a\s+half\b/i, '90 minutes')
    .replace(/\b(\d+|one|two|three|four|five)\s+and\s+a\s+half\s+(hours?|minutes?|mins?)\b/i, (_, n, u) => `${num(n) + 0.5} ${u}`)
    .replace(/\b(\d+|one|two|three|four|five)\s+(hours?|minutes?|mins?)\s+and\s+a\s+half\b/i, (_, n, u) => `${num(n) + 0.5} ${u}`);

  // "in 20 minutes", "in an hour", "in half an hour", "in 1.5 hours", "in 2h"
  if ((m = s.match(/\bin\s+(half an hour|\d+(?:\.\d+)?|a|an|one|two|three|four|five|ten|fifteen|twenty|thirty)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?)?\b/i))) {
    if (/half an hour/i.test(m[1])) at = now + 30 * 6e4;
    else {
      const n = WORD_NUM[m[1].toLowerCase()] != null ? WORD_NUM[m[1].toLowerCase()] : Number(m[1]);
      const unit = UNIT[(m[2] || '').toLowerCase()];
      if (unit) at = now + n * unit;
    }
    if (at) cut(m[0]);
  }
  if (!at) {
    if (/\btomorrow\b/i.test(s)) { days = 1; cut(/\btomorrow\b/i); }
    else if ((m = s.match(/\b(?:on\s+|next\s+|this\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i))) {
      // "on Friday": the next Friday (a week today if it's Friday today)
      const want = DAYS.indexOf(m[1].toLowerCase()), today = new Date(now).getDay();
      days = ((want - today + 7) % 7) || 7;
      cut(m[0]);
    } else if (/\bnext week\b/i.test(s)) { days = 7; cut(/\bnext week\b/i); }
    if ((m = s.match(/\b(?:in the\s+|this\s+)?(morning|afternoon|evening|night)\b/i)) && (days || /^this/i.test(m[0]))) {
      part = PART[m[1].toLowerCase()]; cut(m[0]);
    }
    if (/\btonight\b/i.test(s)) { cut(/\btonight\b/i); if (!/\bat\b/i.test(s)) s = 'at 8pm ' + s; }
    m = s.match(/\b(?:at|by|for)\s+(noon|midday|midnight|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)(?=\s|$|[,.!?:;])/i)
      || s.match(/(?:^|\s)(\d{1,2}[:.]\d{2}\s*(?:am|pm)?|\d{1,2}\s*(?:am|pm))(?=\s|$|[,.!?:;])/i);
    let tod = m ? timeOfDay(m[1]) : (part || (days ? [9, 0] : null));
    const ampm = m && /[ap]\.?m/i.test(m[1]);
    // "at 10 to go to bed" said in the evening: 10pm tonight, not 10am tomorrow
    // (only once it's afternoon, and not for 24-hour times like "09:30")
    if (m && tod && !days && !ampm && tod[0] >= 8 && tod[0] <= 11 && new Date(now).getHours() >= 12 && !/^0/.test(m[1].trim())) {
      const am = new Date(now); am.setHours(tod[0], tod[1], 0, 0);
      if (am.getTime() <= now && am.getTime() + 12 * 36e5 > now) tod = [tod[0] + 12, tod[1]];
    }
    // "this evening at 7", "tomorrow evening at 8": the evening's 7, not 7am
    if (m && tod && part && part[0] >= 14 && tod[0] < 12 && !ampm) tod = [tod[0] + 12, tod[1]];
    if (m && !tod) return { ok: false, message: `I didn’t understand the time “${m[1]}”. Try “at 3pm” or “at 15:30”.` };
    if (tod) {
      if (m) cut(m[0]);
      const d = new Date(now);
      d.setHours(tod[0], tod[1], 0, 0);
      if (days) d.setDate(d.getDate() + days);
      else if (d.getTime() <= now) d.setDate(d.getDate() + 1);   // that time has passed today: tomorrow
      at = d.getTime();
    }
  }
  if (!at) return { ok: false, message: 'When should I remind you? Try “in 20 minutes …” or “at 3pm …”.' };

  let text = s.replace(/^(to|that|about|i need to|i have to)\s+/i, '').replace(/^[,:;\-–]\s*/, '').replace(/[.!]+$/, '').trim();
  if (!text) return { ok: false, message: 'What should I remind you about? Try “remind me at 3pm to submit the form”.' };
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT - 1) + '…';
  return { ok: true, at: Math.round(at), text };
}

// Does this message look like a reminder request (so the chat handles it instead of Gemini)?
function looksLikeReminder(text) {
  return /^\s*(please\s+)?(can you\s+|could you\s+)?(remind me|set a reminder|reminder:)/i.test(String(text || ''));
}

// "3:00 pm today", "9:30 am tomorrow", "Fri 9:30 am"
function whenText(at, now = Date.now()) {
  const d = new Date(at), today = new Date(now);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(today).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return `${time} today`;
  if (days === 1) return `${time} tomorrow`;
  return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

// "Add to Google Calendar": a link that opens Google Calendar with the reminder filled in (15 minutes
// long), so it also reaches the user's phone. Nothing is sent until they press Save there.
function calendarLink(r) {
  const z = t => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const p = new URLSearchParams({ action: 'TEMPLATE', text: r.text, dates: `${z(r.at)}/${z(r.at + 15 * 6e4)}`, details: 'A reminder set with Theo.' });
  return `https://calendar.google.com/calendar/render?${p}`;
}

class Reminders {
  constructor(file) { this.file = file; this.list = []; this.seq = 0; }
  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.list = (Array.isArray(d.list) ? d.list : []).filter(r => r && typeof r.text === 'string' && Number.isFinite(r.at));
      this.seq = Math.max(0, ...this.list.map(r => Number(String(r.id).slice(1)) || 0));
    } catch (e) { this.list = []; }
    return this;
  }
  save() { if (this.file) try { fs.writeFileSync(this.file, JSON.stringify({ list: this.list }, null, 1)); } catch (e) { /* not critical */ } }
  add(at, text) {
    const r = { id: 'r' + ++this.seq, at, text };
    this.list.push(r); this.list.sort((a, b) => a.at - b.at); this.save();
    return r;
  }
  remove(id) { const n = this.list.length; this.list = this.list.filter(r => r.id !== id); if (this.list.length !== n) this.save(); }
  // the reminders that are due now (removed from the list); missed ones (Theo wasn't running) too
  due(now) {
    const due = this.list.filter(r => r.at <= now);
    if (due.length) { this.list = this.list.filter(r => r.at > now); this.save(); }
    return due;
  }
  upcoming() { return this.list.slice(); }
}

module.exports = { parseReminder, looksLikeReminder, whenText, Reminders, timeOfDay, calendarLink };
