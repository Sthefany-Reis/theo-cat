'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { remember, MAX_RECENT } = require('../../src/recent');

test('recent questions: newest first, no repeats, limited', () => {
  let l = [];
  for (const q of ['a', 'b', 'a', '  ', 'c']) l = remember(l, q);
  assert.deepStrictEqual(l, ['c', 'a', 'b']);
  for (let i = 0; i < 20; i++) l = remember(l, 'q' + i);
  assert.strictEqual(l.length, MAX_RECENT);
  assert.strictEqual(l[0], 'q19');
  assert.deepStrictEqual(remember('not a list', 'x'), ['x']);
});
