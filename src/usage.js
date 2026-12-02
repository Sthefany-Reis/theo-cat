'use strict';
// How much Ask Theo has been used today, for the gentle note under the chat. Google doesn't tell
// apps how much of the free limit is left (the limits depend on each person's project and are
// shown in AI Studio), so Theo counts the questions answered today, by Google's day: the free
// daily limit resets at midnight Pacific time. Saved on this computer only.
const fs = require('fs');

const PACIFIC = 'America/Los_Angeles';
const LIMITS_PAGE = 'https://aistudio.google.com/rate-limit?timeRange=last-28-days';

// Google's day (Pacific time) as "YYYY-MM-DD"
function pacificDay(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: PACIFIC, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

// When the free daily limit resets (the next midnight Pacific time), as a timestamp.
function nextReset(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: PACIFIC, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(now)).map(p => [p.type, Number(p.value)]));
  const pacificAsUTC = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const offset = pacificAsUTC - Math.floor(now / 1000) * 1000;              // Pacific clock minus real time
  const nextMidnightClock = Date.UTC(parts.year, parts.month - 1, parts.day + 1, 0, 0, 0);
  return nextMidnightClock - offset;
}

class Usage {
  constructor(file) { this.file = file; this.day = ''; this.count = 0; this.limitHit = false; }
  load() {
    try { Object.assign(this, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch (e) { /* none yet */ }
    return this;
  }
  save() {
    if (!this.file) return;
    try { fs.writeFileSync(this.file, JSON.stringify({ day: this.day, count: this.count, limitHit: this.limitHit })); } catch (e) { /* not critical */ }
  }
  roll(now) { const d = pacificDay(now); if (d !== this.day) { this.day = d; this.count = 0; this.limitHit = false; } }
  answered(now) { this.roll(now); this.count++; this.limitHit = false; this.save(); }
  hitLimit(now) { this.roll(now); this.limitHit = true; this.save(); }
  view(now) {
    this.roll(now);
    return { count: this.count, limitHit: this.limitHit, resetAt: nextReset(now), limitsPage: LIMITS_PAGE };
  }
}

module.exports = { Usage, pacificDay, nextReset, LIMITS_PAGE };
