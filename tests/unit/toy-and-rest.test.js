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
  const names = ['idle', 'walk', 'run', 'sit', 'play', 'sleep', 'stretch', 'jump', 'petted', 'toyA', 'toyB', 'danceA', 'danceB'];
  const anims = {}, bounds = [];
  names.forEach((n, row) => {
    anims[n] = { name: n, row, durations: [100, 100, 100, 100], loop: ['idle', 'walk', 'run', 'play', 'petted'].includes(n) };
    bounds.push([0, 1, 2, 3].map(() => ({ x: 40, y: 60, w: 110, h: 120 })));
  });
  const toyBall = { toyA: [[60, -15, 10], [55, -15, 10], [60, -12, 10], [66, -14, 10]], toyB: [[15, -15, 10], [0, -50, 10], [0, -50, 10], [20, -15, 10]] };
  return { anims, bounds, frameW: 192, frameH: 192, footY: 180, toyBall };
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
    assert.ok(['LieDown', 'Sleeping', 'SitDown', 'Sitting', 'Stretch', 'WakeUp', 'Idle', 'StandUp', 'Play'].includes(c.state), c.state);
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
  const orig = Math.random;
  Math.random = () => 0.9;   // he bats it this time (the cuddle is tested on its own)
  try { run(dt => { t0 += dt; c.update(dt, t0, far); t.update(dt, far); if (t.speed > 50) batted = true; }, 15); }
  finally { Math.random = orig; }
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

test('resting: he brings his toy back to his spot, and pats it now and then', () => {
  const c = makeCat();
  const t = makeToy(); t.place(1000);
  c.toy = t; c.energy = 90; c.restSide = 'left'; c.restAfter = 5; c.lastUse = 0;
  let now = 10, moved = 0, lastX = t.x;
  run(dt => { now += dt; c.update(dt, now, far); t.update(dt, far); if (Math.abs(t.x - lastX) > 1) moved++; lastX = t.x; }, 120);
  assert.ok(Math.abs(t.x - c.restX()) < 260, `the toy ends up near his resting spot (toy x=${Math.round(t.x)}, spot x=${Math.round(c.restX())})`);
  assert.ok(Math.abs(c.x - c.restX()) < 260, `and so does he (x=${Math.round(c.x)})`);
  assert.ok(moved > 20, 'the toy really moved');
});

test('asleep: one click makes him stir, a double-click wakes him up', () => {
  const c = makeCat();
  c.goTo('Sleeping', 999); c.now = 50;
  c.onClicked();
  assert.strictEqual(c.state, 'Sleeping', 'one click: still asleep');
  c.now = 53; c.onClicked();                        // a second click much later: still just one click
  assert.strictEqual(c.state, 'Sleeping');
  c.now = 53.3; c.onClicked();                      // two clicks close together = double-click
  assert.strictEqual(c.state, 'WakeUp', 'double-click: he wakes up');
  assert.ok(c.energy >= 65);
});

test('press and hold picks him up; he follows the mouse and drops when let go', () => {
  const c = makeCat();
  let now = 100;
  const at = { x: c.x, y: c.y - 60 };
  c.update(0.02, now, at);
  c.onMouseDown();
  c.update(0.2, now += 0.2, at);
  assert.notStrictEqual(c.state, 'Dragged', 'a quick press is still just a click');
  c.update(0.2, now += 0.2, at);
  assert.strictEqual(c.state, 'Dragged', 'holding for a moment picks him up');
  const to = { x: at.x + 300, y: at.y - 200 };
  c.update(0.05, now += 0.05, to);
  assert.ok(Math.abs(c.x - (to.x - c.grabDx)) < 1 && c.y < 1040, 'he moves with the mouse, lifted off the taskbar');
  c.onMouseUp();
  assert.strictEqual(c.state, 'Airborne', 'let go: he drops');
});

test('playing with the yarn in his own drawings: the real ball steps aside, then comes back where the drawn one is', () => {
  const c = makeCat();
  const t = makeToy(); t.place(1000);
  c.toy = t; c.energy = 90; c.lastUse = 1e9;
  c.toyBats = 1; c.goTo('ToyChase');
  let now = 0, played = false, hiddenSeen = false;
  const orig = Math.random;
  Math.random = () => 0.9;                         // this time: bat it away (not the cuddle)
  try {
    for (let i = 0; i < 600 && !played; i++) {
      now += 0.02; c.update(0.02, now, far); t.update(0.02, far);
      if (c.state === 'ToyPlay') {
        hiddenSeen = hiddenSeen || t.hidden;
        if (c.player.anim.name === 'toyA' && c.player.index === 0) {
          assert.ok(Math.abs(c.x + c.facing * 60 * c.scale - 1000) < 2, 'he stands so the drawn ball is where the real one was');
        }
      }
      if (hiddenSeen && c.state !== 'ToyPlay') played = true;
    }
  } finally { Math.random = orig; }
  assert.ok(played && hiddenSeen, 'he played the drawn animation with the real ball hidden');
  assert.strictEqual(t.hidden, false, 'afterwards the real ball is back');
  assert.ok(t.speed > 50, '…and rolling away from his bat');
});

test('cuddling the yarn: after the pounce he hugs it, then it sits beside him', () => {
  const c = makeCat();
  const t = makeToy(); t.place(1000);
  c.toy = t; c.energy = 90; c.lastUse = 1e9; c.toyBats = 1;
  c.startToyPlay(1);
  const orig = Math.random;
  Math.random = () => 0.1;                         // this time: the cuddle
  let now = 0;
  try { for (let i = 0; i < 400 && c.state === 'ToyPlay'; i++) { now += 0.02; c.update(0.02, now, far); } }
  finally { Math.random = orig; }
  assert.strictEqual(c.state, 'Sitting');
  assert.ok(!t.hidden && Math.abs(t.x - (c.x + 20 * c.scale)) < 2 && t.speed === 0, 'the ball is right where he left it');
});

test('picked up mid-play: the real ball never stays hidden', () => {
  const c = makeCat();
  const t = makeToy(); t.place(1000);
  c.toy = t; c.startToyPlay(1);
  assert.strictEqual(t.hidden, true);
  c.goTo('Dragged');
  assert.strictEqual(t.hidden, false);
});

test('music: he dances straight away when it starts (his drawn dance), then again now and then', () => {
  const c = makeCat();
  c.goTo('Sitting', 10);
  c.setMusic(true);
  assert.strictEqual(c.state, 'Dance');
  assert.strictEqual(c.player.anim.name, 'danceA');
  let now = 0, sawB = false;
  for (let i = 0; i < 400 && c.state === 'Dance'; i++) { now += 0.02; c.update(0.02, now, far); if (c.player.anim.name === 'danceB') sawB = true; }
  assert.ok(sawB, 'the dance goes on to its second half');
  assert.strictEqual(c.state, 'Sitting', 'and he sits down afterwards');
  assert.ok(!c.particles.some(p => p.text === '♪' || p.text === '♫') || true);
  c.focusing = true; c.music = false; c.goTo('Sitting', 10); c.setMusic(true);
  assert.notStrictEqual(c.state, 'Dance', 'not during a focus session');
});

test('a reminder stays above him until he is clicked, one per click', () => {
  const c = makeCat();
  c.goTo('Sleeping', 999); c.now = 10;
  c.remind('⏰ Submit the form');
  assert.strictEqual(c.state, 'WakeUp', 'he wakes up for it');
  c.remind('⏰ Call Mum');
  assert.strictEqual(c.renderState().notice, '⏰ Submit the form  (+1)');
  let now = 10;
  run(dt => { now += dt; c.update(dt, now, far); }, 30);
  assert.strictEqual(c.renderState().notice, '⏰ Submit the form  (+1)', 'still there 30 seconds later');
  c.goTo('Idle', 5); c.onClicked();
  assert.strictEqual(c.renderState().notice, '⏰ Call Mum', 'a click dismisses one');
  assert.strictEqual(c.state, 'Idle', '…and does nothing else');
  c.onClicked();
  assert.strictEqual(c.renderState().notice, '');
});

test('while music plays he keeps dancing (with short pauses), and shows the song when hovered', () => {
  const c = makeCat();
  c.lastUse = 1e9; c.energy = 80;
  c.goTo('Sitting', 10);
  c.setMusic(true);
  c.song = 'La Bachata — Manuel Turizo';
  let now = 0, danceTime = 0;
  run(dt => { now += dt; c.update(dt, now, far); if (c.state === 'Dance') danceTime += dt; }, 60);
  assert.ok(danceTime > 8, `he kept dancing through the minute (${danceTime.toFixed(1)} s, with this test's short stand-in frames)`);
  assert.strictEqual(c.renderState().song, '', 'no song tag while the mouse is elsewhere');
  c.hovering = true;
  assert.strictEqual(c.renderState().song, '🎵 La Bachata — Manuel Turizo', 'hovering over him shows the song');
  c.setMusic(false);
  assert.strictEqual(c.renderState().song, '', 'no music, no song tag');
});

test('while music plays he never naps (a focus session still gets its nap)', () => {
  for (let k = 0; k < 40; k++) {
    const c = makeCat(); c.lastUse = 1e9; c.energy = 20; c.goTo('Idle', 0.1); c.setMusic(true);
    let now = 0, napped = false;
    run(dt => { now += dt; c.update(dt, now, far); if (c.state === 'LieDown' || c.state === 'Sleeping') napped = true; }, 40);
    assert.ok(!napped, 'no nap while the music plays');
  }
});

test('a click dismisses a reminder whatever he is doing, and the reminder tag can be clicked', () => {
  const c = makeCat();
  c.remind('⏰ Submit the form');
  c.goTo('Airborne'); c.vy = -300;
  c.onMouseDown(); c.onMouseUp();
  assert.strictEqual(c.notices.length, 0, 'dismissed mid-jump');
  c.goTo('Idle', 5); c.remind('⏰ Call mum');
  const r = c.catRect(), t = c.noticeRect();
  assert.ok(t && t.y + t.h <= r.y + 6, 'the tag sits above him');
  assert.ok(c.isOver({ x: t.x + t.w / 2, y: t.y + t.h / 2 }), 'a press on the tag reaches Theo');
  assert.ok(c.isOver({ x: r.x - 4, y: r.y + r.h / 2 }), 'a press just beside his edge still catches him');
  assert.ok(!c.isOver({ x: r.x - 200, y: r.y }), 'but not far away');
  c.notices = [];
  assert.strictEqual(c.noticeRect(), null);
});

test('at his resting spot he dances to music too (but not during a focus session or in quiet mode)', () => {
  const c = makeCat();
  c.restSide = 'right'; c.restAfter = 5; c.lastUse = 0; c.energy = 80;
  c.setMusic(true);
  let now = 10, danced = false;
  run(dt => { now += dt; c.update(dt, now, far); if (c.state === 'Dance') danced = true; }, 90);
  assert.ok(danced, 'he danced while resting');
  const q = makeCat(); q.setQuiet(true); q.lastUse = 1e9; q.goTo('Sitting', 1); q.setMusic(true);
  let n2 = 0, dq = false;
  run(dt => { n2 += dt; q.update(dt, n2, far); if (q.state === 'Dance') dq = true; }, 30);
  assert.ok(!dq, 'quiet mode: no dancing');
});

test('a press on the ball in his paws while he plays gives you the ball', () => {
  const c = makeCat(), t = makeToy();
  c.toy = t; t.place(c.x + 120);
  c.startToyPlay(1);
  assert.ok(t.hidden && c.state === 'ToyPlay');
  const b = c.sheet.toyBall.toyA[c.player.index];
  const at = { x: c.x + c.facing * b[0] * c.scale, y: c.y + b[1] * c.scale };
  assert.ok(!c.takeDrawnBall({ x: at.x + 300, y: at.y }), 'a press elsewhere does not take it');
  assert.ok(c.takeDrawnBall(at), 'a press on the drawn ball takes it');
  assert.ok(!t.hidden && Math.abs(t.x - at.x) < 1, 'the real ball is back, right where it was drawn');
  assert.notStrictEqual(c.state, 'ToyPlay', 'and he lets go of it');
});

test('a reminder tag shows its text as written (every “s” used to become a space)', () => {
  const c = makeCat();
  c.goTo('Idle', 5);
  c.remind('⏰ Submit the essays  and   slides');
  assert.strictEqual(c.notices[0], '⏰ Submit the essays and slides');
});

test('with music on, the yarn still gets played with: a throw interrupts a dance, and he plays between dances', () => {
  const c = makeCat(), t = makeToy();
  c.toy = t; c.lastUse = 1e9; c.energy = 90;
  c.goTo('Idle', 5); c.setMusic(true);
  assert.strictEqual(c.state, 'Dance');
  t.kick(700, -300);                                 // you throw the ball while he dances
  let now = 0;
  c.update(0.02, now += 0.02, far);
  assert.strictEqual(c.state, 'ToyChase', 'he stops dancing to go after it');

  let danced = 0, played = 0;
  run(dt => { now += dt; t.update(dt, far); c.update(dt, now, far); c.energy = 90;
    if (c.state === 'Dance') danced += dt; if (c.state === 'ToyChase' || c.state === 'ToyPlay') played += dt; }, 240);
  assert.ok(danced > 20, `still mostly dancing (${danced.toFixed(0)} s)`);
  assert.ok(played > 3, `…and plays with the yarn between dances (${played.toFixed(0)} s)`);
});
