'use strict';
// UK date/time helpers: DD/MM/YYYY, 24-hour clock, the computer's local time zone.
// Shared by the main process (require) and the panels (<script>, exposed as window.TabbyTime).
// clock offset: lets the end-to-end tests move time forward; always 0 in normal use.
(function (root) {
  let offsetMs = 0;
  const now = () => Date.now() + offsetMs;
  const setOffset = ms => { offsetMs = ms || 0; };
  const getOffset = () => offsetMs;

  const pad = n => String(n).padStart(2, '0');
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const fmtDate = t => { const d = new Date(t); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; };
  const fmtTime = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fmtFull = t => `${DAYS[new Date(t).getDay()]} ${fmtDate(t)} ${fmtTime(t)}`;

  // "01/12/2026" -> {y, m, d} or null (rejects impossible dates like 31/02/2026)
  function parseDate(s) {
    const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(s || '');
    if (!m) return null;
    const d = +m[1], mo = +m[2], y = +m[3];
    const dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return { y, m: mo, d };
  }

  // "9:05" / "09:05" / "21:30" -> {h, min} or null
  function parseTime(s) {
    const m = /^\s*([01]?\d|2[0-3])[:.]([0-5]\d)\s*$/.exec(s || '');
    return m ? { h: +m[1], min: +m[2] } : null;
  }

  // local date + time strings -> epoch ms, or null
  function combine(dateStr, timeStr) {
    const d = parseDate(dateStr), t = parseTime(timeStr);
    if (!d || !t) return null;
    return new Date(d.y, d.m - 1, d.d, t.h, t.min, 0, 0).getTime();
  }

  function atLocal(base, addDays, h, min) {
    const d = new Date(base);
    d.setDate(d.getDate() + addDays);
    d.setHours(h, min, 0, 0);
    return d.getTime();
  }

  // Quick options for reminders. Each returns the exact time it would schedule.
  function presets(ref) {
    const t = ref == null ? now() : ref;
    const roundUp = ms => Math.ceil(ms / 60000) * 60000;
    let evening = atLocal(t, 0, 18, 0);
    if (evening <= t) evening = atLocal(t, 1, 18, 0);
    const day = new Date(t).getDay();
    const toMonday = ((8 - day) % 7) || 7;
    return [
      { key: 'in30', label: 'In 30 minutes', at: roundUp(t + 30 * 60000) },
      { key: 'in60', label: 'In 1 hour', at: roundUp(t + 60 * 60000) },
      { key: 'evening', label: evening - t < 86400000 && new Date(evening).getDate() === new Date(t).getDate() ? 'This evening' : 'Tomorrow evening', at: evening },
      { key: 'tomorrow', label: 'Tomorrow morning', at: atLocal(t, 1, 9, 0) },
      { key: 'monday', label: 'Next Monday', at: atLocal(t, toMonday, 9, 0) },
    ];
  }

  // "in 25 min", "in 3 h", "tomorrow 09:00", "overdue by 2 days", ...
  function relative(t, ref) {
    const r = ref == null ? now() : ref;
    const diff = t - r, abs = Math.abs(diff);
    const mins = Math.round(abs / 60000), hours = Math.round(abs / 3600000), days = Math.round(abs / 86400000);
    let span;
    if (mins < 1) span = 'less than a minute';
    else if (mins < 60) span = `${mins} min`;
    else if (hours < 36) span = `${hours} h`;
    else span = `${days} day${days === 1 ? '' : 's'}`;
    return diff >= 0 ? `in ${span}` : `${span} ago`;
  }

  // calendar-day difference (0 = today, 1 = tomorrow, -1 = yesterday)
  function dayDiff(t, ref) {
    const a = new Date(t); a.setHours(0, 0, 0, 0);
    const b = new Date(ref == null ? now() : ref); b.setHours(0, 0, 0, 0);
    return Math.round((a - b) / 86400000);
  }

  const api = { now, setOffset, getOffset, fmtDate, fmtTime, fmtFull, parseDate, parseTime, combine, atLocal, presets, relative, dayDiff };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TabbyTime = api;
})(typeof window !== 'undefined' ? window : globalThis);
