'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { FocusTimer, clock } = require('../../src/focus');

const MIN = 60000;

test('a focus session counts down, then a break starts, then it asks for another round', () => {
  const t = new FocusTimer();
  let now = Date.parse('2026-12-02T10:00:00');
  t.start(25, now);
  assert.strictEqual(t.view(now).phase, 'focus');
  assert.strictEqual(t.view(now + 5 * MIN).msLeft, 20 * MIN);
  assert.strictEqual(t.tick(now + 24 * MIN, 5), null);
  assert.strictEqual(t.tick(now += 25 * MIN, 5), 'focus-done');
  const v = t.view(now);
  assert.deepStrictEqual([v.phase, v.msLeft, v.done], ['break', 5 * MIN, 1]);
  assert.strictEqual(t.tick(now += 5 * MIN, 5), 'break-done');
  assert.strictEqual(t.view(now).phase, 'idle');
  assert.strictEqual(t.view(now).breakOver, true);
  t.start(25, now);
  assert.strictEqual(t.view(now).breakOver, false);
});

test('pause holds the time; resume carries on; stop ends it', () => {
  const t = new FocusTimer();
  let now = 1e12;
  t.start(10, now);
  t.pause(now += 3 * MIN);
  assert.strictEqual(t.view(now + 60 * MIN).msLeft, 7 * MIN, 'paused: the clock doesn’t move');
  assert.strictEqual(t.tick(now + 60 * MIN, 5), null);
  t.resume(now += 60 * MIN);
  assert.strictEqual(t.view(now + MIN).msLeft, 6 * MIN);
  t.stop();
  assert.strictEqual(t.view(now).phase, 'idle');
  assert.strictEqual(t.tick(now + 99 * MIN, 5), null);
});

test('finished sessions are counted per day', () => {
  const t = new FocusTimer();
  let now = Date.parse('2026-12-02T22:00:00');
  t.start(1, now); t.tick(now += MIN, 1);
  assert.strictEqual(t.view(now).done, 1);
  now = Date.parse('2026-12-03T09:00:00');
  assert.strictEqual(t.view(now).done, 0, 'a new day starts from zero');
});

test('the clock reads naturally', () => {
  assert.strictEqual(clock(25 * MIN), '25:00');
  assert.strictEqual(clock(65 * 1000), '1:05');
  assert.strictEqual(clock(999), '0:01');
  assert.strictEqual(clock(62 * MIN), '1:02:00');
});
