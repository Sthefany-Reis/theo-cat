'use strict';
// The focus timer: a focus session (Theo naps beside you), then a break (he wakes and stretches),
// then he asks if you're ready for another round. Pure timing logic: main.js calls tick() every
// second and reacts to the changes it reports.

class FocusTimer {
  constructor() {
    this.phase = 'idle';        // 'idle' | 'focus' | 'break'
    this.paused = false;
    this.endsAt = 0;            // ms timestamp when the current phase ends (while running)
    this.left = 0;              // ms left (while paused)
    this.total = 0;             // ms length of the current phase
    this.done = 0;              // focus sessions finished today
    this.day = '';
    this.breakOver = false;     // a break just ended: "ready for another round?"
  }

  countToday(now) {
    const d = new Date(now).toDateString();
    if (d !== this.day) { this.day = d; this.done = 0; }
  }

  start(minutes, now) {
    this.countToday(now);
    this.phase = 'focus'; this.paused = false; this.breakOver = false;
    this.total = Math.max(1, minutes) * 60000; this.endsAt = now + this.total;
  }
  startBreak(minutes, now) {
    this.phase = 'break'; this.paused = false; this.breakOver = false;
    this.total = Math.max(1, minutes) * 60000; this.endsAt = now + this.total;
  }
  pause(now) { if (this.phase !== 'idle' && !this.paused) { this.left = Math.max(0, this.endsAt - now); this.paused = true; } }
  resume(now) { if (this.phase !== 'idle' && this.paused) { this.endsAt = now + this.left; this.paused = false; } }
  stop() { this.phase = 'idle'; this.paused = false; this.breakOver = false; }

  /**
   * Moves time on. Returns what happened: 'focus-done' (the break has started), 'break-done', or null.
   * @param {number} breakMinutes  the length of the break that follows a focus session
   */
  tick(now, breakMinutes) {
    if (this.phase === 'idle' || this.paused || now < this.endsAt) return null;
    if (this.phase === 'focus') {
      this.countToday(now);
      this.done++;
      this.startBreak(breakMinutes, now);
      return 'focus-done';
    }
    this.phase = 'idle';
    this.breakOver = true;
    return 'break-done';
  }

  msLeft(now) { return this.phase === 'idle' ? 0 : this.paused ? this.left : Math.max(0, this.endsAt - now); }

  view(now) {
    this.countToday(now);
    return { phase: this.phase, paused: this.paused, msLeft: this.msLeft(now), total: this.total, done: this.done, breakOver: this.breakOver };
  }
}

// "18:05", or "1:02:00" for an hour or more
function clock(ms) {
  const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = n => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

module.exports = { FocusTimer, clock };
