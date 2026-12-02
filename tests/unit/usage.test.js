'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Usage, pacificDay, nextReset } = require('../../src/usage');

test('Google’s day is Pacific time, and the free limit resets at the next midnight there', () => {
  // 07:30 UTC on 2 Dec = 23:30 on 1 Dec in California (PST, UTC-8)
  const now = Date.parse('2026-12-02T07:30:00Z');
  assert.strictEqual(pacificDay(now), '2026-12-01');
  assert.strictEqual(new Date(nextReset(now)).toISOString(), '2026-12-02T08:00:00.000Z');
  // in summer (PDT, UTC-7)
  const summer = Date.parse('2026-07-10T12:00:00Z');
  assert.strictEqual(new Date(nextReset(summer)).toISOString(), '2026-07-11T07:00:00.000Z');
});

test('questions are counted per Google day, saved, and reset the next day', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'theo-usage-')), 'ask-usage.json');
  const u = new Usage(file).load();
  const t = Date.parse('2026-12-02T10:00:00Z');
  u.answered(t); u.answered(t + 1000); u.hitLimit(t + 2000);
  assert.deepStrictEqual([u.view(t + 3000).count, u.view(t + 3000).limitHit], [2, true]);
  const again = new Usage(file).load();
  assert.strictEqual(again.view(t + 4000).count, 2, 'kept after a restart');
  assert.strictEqual(again.view(t + 24 * 3600e3).count, 0, 'a new Google day starts from zero');
  assert.strictEqual(again.view(t + 24 * 3600e3).limitHit, false);
});
