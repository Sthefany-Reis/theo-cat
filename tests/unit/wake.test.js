'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createWake, script } = require('../../src/wake');
const { calendarLink } = require('../../src/remind');

test('the wake-up task: set for the next reminder, moved when it changes, removed with none left', async () => {
  const at = new Date(2026, 11, 2, 15, 30).getTime();
  const ps = script(at, "C:\Users\O'Neil\Theo.exe");
  assert.match(ps, /-Execute 'C:\Users\O''Neil\Theo\.exe' -Argument '--reminder-wake'/);   // quotes doubled
  assert.match(ps, /\[datetime\]'2026-12-02T15:30:00'/);
  assert.match(ps, /-StartWhenAvailable/);
  assert.match(script(null, 'x'), /^Unregister-ScheduledTask -TaskName 'Theo reminder wake-up'/);
  const ran = [], saved = [];
  const w = createWake({ exe: 'theo.exe', saved: at, onSaved: a => saved.push(a), runner: async p => { ran.push(p); return true; } });
  await w.set(at);
  assert.strictEqual(ran.length, 0, 'already set for that time: PowerShell isn’t run again');
  await w.set(at + 60000); await w.set(null);
  assert.strictEqual(ran.length, 2); assert.deepStrictEqual(saved, [at + 60000, null]);
  // a failure is remembered as not done, so the next change tries again
  const f = createWake({ exe: 'x', runner: async () => false });
  await f.set(at); assert.strictEqual(f.scheduled, null);
});

test('Add to Google Calendar: the reminder’s text and time, in UTC', () => {
  const u = new URL(calendarLink({ text: 'Call Mum & Dad', at: Date.UTC(2026, 11, 2, 15, 0) }));
  assert.strictEqual(u.host, 'calendar.google.com');
  assert.strictEqual(u.searchParams.get('text'), 'Call Mum & Dad');
  assert.strictEqual(u.searchParams.get('dates'), '20261202T150000Z/20261202T151500Z');
});
