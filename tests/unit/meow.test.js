'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { render, PATTERNS } = require('../../src/renderer/meow');

// the voice's pitch around a moment of the meow (u = 0..1), by autocorrelation
function pitchAt(a, sr, u) {
  const s = Math.floor(u * a.length), w = 2048;
  const lo = Math.floor(sr / 1200), hi = Math.floor(sr / 300), corr = [];
  for (let l = lo; l < hi; l++) { let c = 0; for (let i = 0; i < w; i++) c += a[s + i] * a[s + i + l]; corr.push(c); }
  const max = Math.max(...corr);
  // the first strong repeat is one cycle of the voice (later ones are two, three cycles…)
  for (let k = 1; k < corr.length - 1; k++) if (corr[k] > 0.85 * max && corr[k] >= corr[k - 1] && corr[k] >= corr[k + 1]) return sr / (lo + k);
  return sr / (lo + corr.indexOf(max));
}

test('a meow: clean samples, a comfortable level, quiet ends, and a pitch that rises then falls', () => {
  const sr = 44100, a = render(sr, { seed: 7 });
  assert.ok(Math.abs(a.length / sr - 0.85) < 0.01);
  let peak = 0; for (const x of a) { assert.ok(Number.isFinite(x)); peak = Math.max(peak, Math.abs(x)); }
  assert.ok(peak > 0.7 && peak <= 0.81, 'loud enough, never clipping');
  assert.ok(Math.abs(a[0]) < 1e-3 && Math.abs(a[a.length - 1]) < 1e-3, 'no click at either end');
  const start = pitchAt(a, sr, 0.1), mid = pitchAt(a, sr, 0.38), end = pitchAt(a, sr, 0.85);
  assert.ok(mid > start * 1.15 && mid > end * 1.15, `mi-AA-ow: ${Math.round(start)} → ${Math.round(mid)} → ${Math.round(end)} Hz`);
  assert.ok(mid > 550 && mid < 800, 'in a cat’s range');
});

test('each meow is a little different, but the same seed gives the same meow', () => {
  const a = render(22050, { seed: 3 }), b = render(22050, { seed: 3 }), c = render(22050);
  assert.deepStrictEqual(a, b);
  assert.ok(a.length !== c.length || a.some((x, i) => x !== c[i]));
});

test('what he says when: one meow, “mrrp? meow!”, a shorter lower one', () => {
  assert.strictEqual(PATTERNS.reminder.length, 1);
  assert.ok(PATTERNS.focus[0].chirp && PATTERNS.focus.length === 2);
  assert.ok(PATTERNS.break[0].pitch < 1 && PATTERNS.break[0].len < PATTERNS.reminder[0].len);
  const chirp = render(44100, { seed: 1, chirp: true, len: 0.32 });
  assert.ok(pitchAt(chirp, 44100, 0.75) > pitchAt(chirp, 44100, 0.15), 'the chirp rises, like a question');
});
