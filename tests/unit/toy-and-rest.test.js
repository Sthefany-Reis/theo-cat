'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Toy } = require('../../src/toy');
const { Cat } = require('../../src/cat');

const AREA = { x: 0, y: 0, width: 1920, height: 1040 };   // one screen, taskbar top at y=1040

function makeToy() {
  const t = new Toy();
  t.setScale(0.58); t.setScreens([AREA]); t.place(800);
  return t;
}
const run = (fn, seconds, dt = 0.02) => { for (let i = 0; i < seconds / dt; i++) fn(dt, i * dt); };

test('the toy sits on the taskbar, rolls when kicked, slows down and stops', () => {
  const t = makeToy();
  assert.strictEqual(t.y, 1040 - t.r);
  t.kick(500, 0);
  run(dt => t.update(dt, { x: 0, y: 0 }), 0.5);
  assert.ok(t.x > 900, 'it rolled to the right');
  assert.ok(t.angle > 0, 'and turned as it rolled');
  run(dt => t.update(dt, { x: 0, y: 0 }), 10);
  assert.strictEqual(t.vx, 0, 'it stops by itself');
  assert.ok(t.resting);
});

test('the toy bounces off the screen edge and never leaves the screen', () => {
  const t = makeToy();
  t.place(1880); t.kick(2000, -800);
  run(dt => t.update(dt, { x: 0, y: 0 }), 4);
  assert.ok(t.x <= t.maxX && t.x >= t.minX);
  assert.ok(t.x < 1880, 'it bounced back off the right edge');
});

test('click flicks the toy away from the click; drag and let go throws it', () => {
  const t = makeToy();
  t.grab({ x: t.x + 5, y: t.y }); t.release({ x: t.x + 5, y: t.y }, 0, 0);
  assert.ok(t.vx < 0 && t.vy < 0, 'clicked on its right: flicked up and to the left');
  const u = makeToy();
  u.grab({ x: u.x, y: u.y });
  u.update(0.02, { x: u.x + 100, y: u.y - 200 });            // dragged
  u.release({ x: u.x + 100, y: u.y - 200 }, 900, -400);
  assert.ok(u.vx > 600 && u.vy < 0, 'thrown with the mouse’s speed');
});

// A small stand-in sprite sheet, enough for the cat's brain.
function sheet() {
  const names = ['idle', 'walk', 'run', 'sit', 'play', 'sleep', 'stretch', 'jump', 'petted'];
  const anims = {}, bounds = [];
  names.forEach((n, row) => {
    anims[n] = { name: n, row, durations: [100, 100, 100, 100], loop: ['idle', 'walk', 'run', 'play', 'petted'].includes(n) };
    bounds.push([0, 1, 2, 3].map(() => ({ x: 40, y: 60, w: 110, h: 120 })));
  });
  return { anims, bounds, frameW: 192, frameH: 192, footY: 180 };
}
function makeCat() {
  const c = new Cat();
  c.setSheet(sheet()); c.setScale(0.58); c.setScreens([AREA]);
  c.restArea = AREA;
  c.x = 900; c.y = 1040; c.goTo('Idle', 0);
  return c;
}
const far = { x: -5000, y: -5000 };   // the mouse is nowhere near

test('when not in use, Theo goes to his resting spot and naps or sits there', () => {
  for (const side of ['right', 'left']) {
    const c = makeCat();
    c.restSide = side; c.restAfter = 5; c.lastUse = 0;
    let t = 10;
    run(dt => { t += dt; c.update(dt, t, far); }, 60);
    assert.ok(Math.abs(c.x - c.restX()) < 30, `${side}: he is at the ${side} side (x=${Math.round(c.x)})`);
    assert.ok(side === 'right' ? c.x > 1700 : c.x < 220);
    assert.ok(['LieDown', 'Sleeping', 'SitDown', 'Sitting', 'Stretch', 'WakeUp', 'Idle', 'StandUp'].includes(c.state), c.state);
  }
});

test('while in use he does not rest, and "Anywhere" switches the resting spot off', () => {
  const c = makeCat();
  c.restAfter = 5;
  c.noteUse(100);
  assert.strictEqual(c.isResting(103), false);
  assert.strictEqual(c.isResting(106), true);
  c.restSide = 'off';
  assert.strictEqual(c.isResting(1000), false);
});

test('Theo walks up to his toy and bats it', () => {
  const c = makeCat();
  const t = makeToy(); t.place(1300);
  c.toy = t; c.energy = 90; c.lastUse = 1e9;   // in use, so he doesn't go off to rest
  c.toyBats = 1; c.goTo('ToyChase');
  let t0 = 0, batted = false;
  run(dt => { t0 += dt; c.update(dt, t0, far); t.update(dt, far); if (t.speed > 50) batted = true; }, 15);
  assert.ok(batted, 'the toy was batted and rolled');
  assert.ok(c.toyBats <= 0);
});

test('a rolling toy catches his eye', () => {
  const c = makeCat();
  const t = makeToy(); t.place(1200);
  c.toy = t; c.energy = 90; c.lastUse = 1e9;
  c.goTo('Sitting', 30);
  t.kick(900, -300);
  c.update(0.02, 5, far);
  assert.strictEqual(c.state, 'ToyChase');
});
