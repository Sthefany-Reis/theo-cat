'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseReminder, looksLikeReminder, whenText, Reminders } = require('../../src/remind');

// 10:00 local time on a Wednesday
const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime();
const at = (h, m = 0, dayOffset = 0) => new Date(2026, 11, 2 + dayOffset, h, m, 0).getTime();
const p = s => parseReminder(s, NOW);

test('times of day', () => {
  assert.deepStrictEqual(p('remind me at 3pm to submit the form'), { ok: true, at: at(15), text: 'Submit the form' });
  assert.deepStrictEqual(p('Remind me to submit the form at 3pm'), { ok: true, at: at(15), text: 'Submit the form' });
  assert.strictEqual(p('remind me at 15:30 to call Mum').at, at(15, 30));
  assert.strictEqual(p('remind me at 3:15 pm to stretch').at, at(15, 15));
  assert.strictEqual(p('remind me at 3 to email the tutor').at, at(15), '“at 3” in the day means 3pm');
  assert.strictEqual(p('remind me at noon to eat').at, at(12));
  assert.strictEqual(p('remind me at 11am to join the call').at, at(11));
});

test('a time that has already passed today means tomorrow', () => {
  assert.strictEqual(p('remind me at 9am to water the plants').at, at(9, 0, 1));
  assert.strictEqual(p('remind me at 10:00 to check the oven').at, at(10, 0, 1));
});

test('in N minutes / hours', () => {
  assert.deepStrictEqual(p('remind me in 20 minutes to take the washing out'), { ok: true, at: NOW + 20 * 6e4, text: 'Take the washing out' });
  assert.strictEqual(p('remind me in an hour to stand up').at, NOW + 36e5);
  assert.strictEqual(p('remind me in half an hour to call Sam').at, NOW + 30 * 6e4);
  assert.strictEqual(p('remind me in 2h to leave').at, NOW + 2 * 36e5);
  assert.strictEqual(p('remind me to drink water in 45 mins').at, NOW + 45 * 6e4);
});

test('tomorrow', () => {
  assert.strictEqual(p('remind me tomorrow at 9:30 to hand in the essay').at, at(9, 30, 1));
  assert.strictEqual(p('remind me tomorrow to book the dentist').at, at(9, 0, 1), 'tomorrow without a time: 9am');
  assert.strictEqual(p('remind me tomorrow to book the dentist').text, 'Book the dentist');
});

test('unclear requests get a helpful answer instead of a wrong reminder', () => {
  assert.strictEqual(p('remind me to submit the form').ok, false);
  assert.match(p('remind me to submit the form').message, /When should I remind you/);
  assert.match(p('remind me at 3pm').message, /What should I remind you about/);
  assert.match(p('remind me at 25:00 to x').message, /didn’t understand the time/);
});

test('which chat messages are reminder requests', () => {
  assert.ok(looksLikeReminder('remind me at 3pm to submit the form'));
  assert.ok(looksLikeReminder('Can you remind me in 10 minutes to stretch?'));
  assert.ok(!looksLikeReminder('What is a pointer?'));
  assert.ok(!looksLikeReminder('This reminds me of a song'));
});

test('the list: saved, sorted, due ones (including missed) come out once', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'theo-rem-')), 'reminders.json');
  const r = new Reminders(file).load();
  r.add(at(15), 'Submit the form');
  const early = r.add(at(11), 'Call Mum');
  r.add(at(16), 'Stretch');
  assert.deepStrictEqual(r.upcoming().map(x => x.text), ['Call Mum', 'Submit the form', 'Stretch']);
  r.remove(r.upcoming()[2].id);
  const again = new Reminders(file).load();
  assert.deepStrictEqual(again.upcoming().map(x => x.text), ['Call Mum', 'Submit the form'], 'kept after a restart');
  const due = again.due(at(15, 30));
  assert.deepStrictEqual(due.map(x => x.text), ['Call Mum', 'Submit the form'], 'both are due by 3:30pm, earliest first');
  assert.strictEqual(due[0].id, early.id);
  assert.deepStrictEqual(again.upcoming(), []);
});

test('when reminders are due', () => {
  const r = new Reminders(null);
  r.add(at(11), 'Call Mum'); r.add(at(15), 'Submit the form');
  assert.deepStrictEqual(r.due(at(10, 59)), []);
  assert.deepStrictEqual(r.due(at(11)).map(x => x.text), ['Call Mum']);
  assert.deepStrictEqual(r.due(at(11, 1)), [], 'each one comes out only once');
  assert.deepStrictEqual(r.due(at(18)).map(x => x.text), ['Submit the form'], 'a missed one comes out later');
});

test('“when” reads naturally', () => {
  assert.match(whenText(at(15), NOW), /today$/);
  assert.match(whenText(at(9, 30, 1), NOW), /tomorrow$/);
});
