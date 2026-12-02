'use strict';
// The cat's body and brain. Platform-independent: works in screen coordinates (DIPs) and knows
// nothing about windows. main.js feeds it the cursor + monitors and draws what renderState() returns.

const HEAD = 60;            // transparent headroom above the sprite for hearts / Zzz (frame px)
const WALK_SPEED = 70;      // speeds/forces are in frame px; multiplied by scale at runtime
const RUN_SPEED = 300;
const ACCEL = 1000;
const GRAVITY = 2200;
const MAX_POUNCE = 420;
const FADE_TIME = 0.14;     // crossfade between poses (s)

const rand = (a, b) => a + Math.random() * (b - a);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const isNight = () => { const h = new Date().getHours(); return h >= 23 || h < 6; };

class Player {
  constructor() { this.anim = null; this.index = 0; this.reverse = false; this.done = false; this.frozen = false; this.t = 0; }
  play(a, reverse) { this.anim = a; this.reverse = !!reverse; this.done = false; this.frozen = false; this.t = 0; this.index = reverse ? a.durations.length - 1 : 0; }
  hold(a, i) { this.anim = a; this.index = Math.min(i, a.durations.length - 1); this.reverse = false; this.done = true; this.frozen = true; this.t = 0; }
  // Reversed clips are "getting up" moves: play them briskly instead of with the long settle-in holds.
  dur() { const d = this.anim.durations[this.index]; return this.reverse ? Math.min(d, 200) : d; }
  update(ms) {
    if (this.frozen || this.done || !this.anim) return;
    this.t += ms;
    const n = this.anim.durations.length;
    while (this.t >= this.dur()) {
      this.t -= this.dur();
      let next = this.reverse ? this.index - 1 : this.index + 1;
      if (next < 0 || next >= n) {
        if (this.anim.loop) next = this.reverse ? n - 1 : 0;
        else { this.done = true; return; } // "once" and "holdLast" both rest on the final frame
      }
      this.index = next;
    }
  }
}

class Cat {
  constructor() {
    this.player = new Player();
    this.particles = [];
    this.scale = 0.58;
    this.chaseEnabled = true;
    this.thinking = false; this.thinkT = 0; // true while Theo hands a question to Claude
    this.x = 0; this.y = 0; this.vx = 0; this.vy = 0; this.targetVx = 0; this.targetX = 0;
    this.jumpVx = 0; this.jumpH = 0; this.facing = 1; this.hitEdge = false; this.energy = 75;
    this.state = 'Idle'; this.stateT = 0; this.stateDur = 0;
    this.playAfterSit = false; this.chasePaw = false; this.firstLanding = true;
    this.chaseUntil = 0; this.chaseCooldown = 0; this.lastPounce = -10;
    this.zTimer = 0; this.heartTimer = 0; this.petAwayT = 0; this.petSitting = false; this.petCooldown = 0;
    this.prev = null; this.fade = 1;
    this.cursor = { x: 0, y: 0 }; this.lastCursor = null; this.cursorVx = 0; this.cursorVy = 0;
    this.cursorSpeed = 0; this.lastCursorMove = -100;
    this.mouseDown = false; this.downPos = { x: 0, y: 0 }; this.downAt = 0; this.grabDx = 0; this.grabDy = 0;
    this.hovering = false; this.hoverT = 0; this.clickTimes = [];
    this.areas = []; this.minX = 0; this.maxX = 1000; this.virtualTop = 0;
    this.now = 0;
    // the toy (set by main.js) and how keen he is on it right now
    this.toy = null; this.toyBats = 0; this.toyCooldown = 0; this.toyHome = false;
    this.lastSleepClick = -10;   // a second click soon after this one wakes him (double-click)
    this.focusing = false;       // a focus session is running: he naps beside you until the break
    this.music = false; this.noteT = 0;   // music is playing: notes float up and he dances / hops along
    this.toyStage = ''; this.danceLeft = 0;   // the drawn "play with the toy" and "dance" animations
    this.quiet = false;          // quiet mode: no chasing, zoomies, music notes, dancing or toy play
    this.label = '';             // a small line above his head (the focus timer's clock)
    this.notices = [];           // reminders that went off: shown above him until he's clicked
    this.song = '';              // what's playing ("Title — Artist"): shown while the mouse is over him
    // resting spot: after restAfter seconds without being used, he settles on one side of the main screen
    this.restSide = 'right'; this.restAfter = 120; this.restArea = null; this.lastUse = 0;
  }

  // ------------------------------------------------------------ setup
  setSheet(sheet) {
    this.sheet = sheet;
    if (this.player.anim) {
      const a = this.A(this.player.anim.name);
      this.player.anim = a;
      this.player.index = Math.min(this.player.index, a.durations.length - 1);
    }
    this.fade = 1; this.prev = null;
  }
  setScale(s) { this.scale = s; this.setScreens(this.areas); }
  setScreens(workAreas) {
    this.areas = workAreas;
    const half = 72 * this.scale;
    this.minX = Math.min(...workAreas.map(a => a.x)) + half;
    this.maxX = Math.max(...workAreas.map(a => a.x + a.width)) - half;
    this.virtualTop = Math.min(...workAreas.map(a => a.y));
    if (this.x) this.x = Math.max(this.minX, Math.min(this.maxX, this.x));
  }
  arrive(area) { // drop in from above the middle of the main screen
    this.x = area.x + area.width / 2;
    this.y = area.y + 120 * this.scale;
    this.facing = Math.random() < 0.5 ? 1 : -1;
    this.goTo('Airborne');
  }

  // ------------------------------------------------------------ main update
  update(dt, now, cursor) {
    this.now = now;
    this.readInput(dt, now, cursor);
    this.think(dt, now);
    this.thinkingTick(dt);
    this.musicTick(dt);
    this.physics(dt);
    this.player.update(dt * 1000);
    if (this.fade < 1) this.fade = Math.min(1, this.fade + dt / FADE_TIME);
    this.updateParticles(dt);
    this.updateEnergy(dt);
  }

  isBusy() { // moving or animating fast -> main loop runs at ~60 fps, else ~25 fps
    return Math.abs(this.vx) > 1 || this.fade < 1 || this.mouseDown || this.hovering ||   // the mouse is on him: be quick to catch a press
      ['Airborne', 'Dragged', 'Chase', 'Crouch', 'Land', 'ToyChase', 'ToyPlay', 'Dance'].includes(this.state) ||
      (this.toy && this.toy.enabled && (this.toy.held || this.toy.speed > 1));
  }

  readInput(dt, now, cursor) {
    this.cursor = cursor;
    if (!this.lastCursor) this.lastCursor = cursor;
    const ivx = (cursor.x - this.lastCursor.x) / dt, ivy = (cursor.y - this.lastCursor.y) / dt;
    this.lastCursor = cursor;
    this.cursorVx = this.cursorVx * 0.6 + ivx * 0.4;
    this.cursorVy = this.cursorVy * 0.6 + ivy * 0.4;
    const inst = Math.hypot(ivx, ivy);
    this.cursorSpeed = this.cursorSpeed * 0.7 + inst * 0.3;
    if (inst > 40) this.lastCursorMove = now;

    if (this.mouseDown) {
      // moving the mouse while holding him, or just holding him for a moment, picks him up
      if (this.state !== 'Dragged' && (dist(cursor, this.downPos) > 6 || now - this.downAt > 0.25)) {
        this.chaseUntil = 0; this.chasePaw = false; this.playAfterSit = false;
        this.goTo('Dragged');
      }
      if (now - this.downAt > 60) this.onMouseUp(); // safety net if a mouse-up was ever lost
    }

    // petting = resting / stroking the cursor over the cat
    const r = this.catRect();
    this.hovering = cursor.x >= r.x && cursor.x < r.x + r.w && cursor.y >= r.y && cursor.y < r.y + r.h;
    if (this.hovering && !this.mouseDown) this.hoverT += dt; else this.hoverT = 0;
    const s = this.state;
    if (this.hoverT > 0.6 && now >= this.petCooldown && now - this.lastCursorMove < 1.5 &&
        (s === 'Idle' || s === 'Sitting' || s === 'Walk' || (s === 'Play' && !this.chasePaw)))
      this.goTo('Petted');

    // noticing a fast-moving cursor nearby -> chase it
    if (this.chaseEnabled && !this.quiet && !this.thinking && !this.isResting(now) && now >= this.chaseCooldown && this.energy > 15 && !this.mouseDown &&
        (s === 'Idle' || s === 'Walk' || s === 'Sitting' || (s === 'Play' && !this.chasePaw)) &&
        this.cursorSpeed > 900 && dist(cursor, { x: this.x, y: this.y - 80 * this.scale }) < 700) {
      if (Math.random() < 0.6) this.startChase(now); else this.chaseCooldown = now + 4;
    }

    // a rolling or thrown toy is hard to resist (unless he's tired, busy or resting)
    const toy = this.toy;
    if (toy && toy.enabled && !toy.held && !this.quiet && toy.speed > 260 * this.scale && now >= this.toyCooldown &&
        !this.thinking && this.energy > 20 && !this.isResting(now) &&
        (s === 'Idle' || s === 'Walk' || s === 'Sitting' || s === 'Dance' || (s === 'Play' && !this.chasePaw))) {   // even mid-dance
      this.toyBats = 1 + Math.floor(Math.random() * 3);
      this.toyCooldown = now + 3;
      this.goTo('ToyChase');
    }
  }

  // ------------------------------------------------------------ behaviour
  think(dt, now) {
    this.stateT += dt;
    const sc = this.scale;
    switch (this.state) {
      case 'Idle':
        this.targetVx = 0;
        if (this.thinking) { this.goTo('SitDown'); break; }
        if (this.stateT > this.stateDur) this.chooseNextActivity(now);
        break;

      case 'Walk':
      case 'Run': {
        const d = this.targetX - this.x;
        const stopDist = this.vx * this.vx / (2 * ACCEL * sc);
        if (Math.abs(d) <= stopDist + 4 || this.hitEdge || this.stateT > 25) { this.goTo('Idle', rand(1.5, 5)); break; }
        const dir = d > 0 ? 1 : -1;
        this.face(dir);
        this.targetVx = dir * (this.state === 'Walk' ? WALK_SPEED : RUN_SPEED) * sc;
        break;
      }

      case 'SitDown':
        this.targetVx = 0;
        if (this.player.done) {
          if (this.playAfterSit) { this.playAfterSit = false; this.goTo('Play', rand(3, 6)); }
          else this.goTo('Sitting', rand(4, 12));
        }
        break;

      case 'Sitting':
        this.targetVx = 0;
        if (this.thinking) { this.stateT = 0; break; } // stays sat while thinking
        if (this.music && !this.quiet && !this.focusing && this.stateT > 1.5 && this.stateT > Math.min(this.stateDur, 2.5) && this.startDance()) break;
        if (this.stateT > this.stateDur) {
          const r = Math.random();
          if (r < 0.25) this.goTo('Play', rand(2.5, 6));
          else if (this.energy < 45 && r < 0.7 && !(this.music && !this.quiet)) this.goTo('LieDown');
          else this.goTo('StandUp');
        }
        break;

      case 'StandUp':
        if (this.player.done) this.goTo('Idle', rand(1, 3));
        break;

      case 'Play':
        this.targetVx = 0;
        if (this.chasePaw) {
          const dx = this.cursor.x - this.x, above = this.y - this.cursor.y;
          if (Math.abs(dx) > 12 * sc) this.face(dx > 0 ? 1 : -1);
          if (now < this.chaseUntil && (Math.abs(dx) > 110 * sc || above > 300 * sc)) { this.chasePaw = false; this.goTo('Chase'); break; }
          if (now - this.lastCursorMove > 2.5 || now >= this.chaseUntil) { this.chasePaw = false; this.stateT = 0; this.stateDur = rand(1.5, 3); }
        } else if (this.stateT > this.stateDur) {
          if (this.toyBats > 0) this.goTo('ToyChase'); else this.goTo('Sitting', rand(2, 6));
        }
        break;

      case 'ToyChase':
        this.thinkToy(now);
        break;

      case 'ToyPlay':
        this.targetVx = 0;
        if (this.player.done) this.toyPlayNext();
        break;

      case 'Dance':
        this.targetVx = 0;
        if (this.player.done) {
          if (this.player.anim.name === 'danceA') this.setAnim('danceB');
          else if (--this.danceLeft > 0 && this.music) this.setAnim('danceA');
          else this.goTo('Sitting', this.music ? rand(1, 2.5) : rand(2, 5));
        }
        break;

      case 'LieDown':
        this.targetVx = 0;
        if (this.player.done) this.goTo('Sleeping', rand(30, 90) * (isNight() ? 2.5 : 1));
        break;

      case 'Sleeping':
        this.targetVx = 0;
        this.zTimer -= dt;
        if (this.zTimer <= 0) { this.zTimer = 1.6; this.spawnZ(); }
        if (this.hoverT > 0.6) { this.heartTimer -= dt; if (this.heartTimer <= 0) { this.heartTimer = 0.9; this.spawnHeart(); } }
        if (this.stateT > this.stateDur && this.energy > 60 && !this.focusing) this.goTo('WakeUp');
        break;

      case 'WakeUp':
        if (this.player.done) this.goTo('Stretch');
        break;

      case 'Stretch':
        this.targetVx = 0;
        if (this.player.done) this.goTo('Idle', rand(1, 3));
        break;

      case 'Crouch':
        this.targetVx = 0;
        if (this.stateT > 0.16) this.launch();
        break;

      case 'Airborne':
        if (this.vy < -120 * sc) this.holdFrame('jump', 1); else this.holdFrame('jump', 2);
        break;

      case 'Land':
        this.targetVx = 0;
        if (this.stateT > 0.18) {
          if (this.firstLanding) { this.firstLanding = false; this.goTo('Stretch'); }
          else if (now < this.chaseUntil) this.goTo('Chase');
          else this.goTo('Idle', rand(1, 3));
        }
        break;

      case 'Chase':
        this.thinkChase(now);
        break;

      case 'Petted':
        this.targetVx = 0;
        this.lastUse = now;                            // being petted counts as being used
        this.heartTimer -= dt;
        if (this.heartTimer <= 0) { this.heartTimer = 0.55; this.spawnHeart(); }
        if (now - this.lastCursorMove > 3) { // a parked cursor isn't petting
          this.petCooldown = now + 8;
          this.goTo(this.petSitting ? 'Sitting' : 'Idle', rand(1.5, 4));
          break;
        }
        if (!this.hovering) {
          this.petAwayT += dt;
          if (this.petAwayT > 0.5) this.goTo(this.petSitting ? 'Sitting' : 'Idle', rand(1.5, 4));
        } else this.petAwayT = 0;
        break;

      case 'Dragged':
        if (this.cursorVx > 250) this.face(1); else if (this.cursorVx < -250) this.face(-1);
        break;
    }
  }

  // What does the cat feel like doing next? Called whenever an idle moment runs out.
  // This is the cat's "personality" - tweak the weights to make Theo lazier, more playful, etc.
  chooseNextActivity(now) {
    if (this.isResting(now)) { this.restNext(); return; }
    const e = this.energy / 100, tired = 1 - e;
    const toy = this.toy, toyNear = toy && toy.enabled && !toy.held && Math.abs(toy.x - this.x) < 1200;
    const cursorNearby = this.chaseEnabled && now >= this.chaseCooldown && now - this.lastCursorMove < 4 &&
      Math.abs(this.cursor.x - this.x) < 900;
    const w = [
      30,                                              // 0 wander (walk)
      this.quiet ? 0 : 14 * e,                         // 1 zoomies (run)
      16,                                              // 2 sit for a while
      8 * e,                                           // 3 sit and play
      this.music && !this.quiet ? 0 : 3 + 45 * tired * tired + (isNight() ? 25 : 0),   // 4 nap (not while music plays)
      5,                                               // 5 stretch
      5 * e,                                           // 6 hop
      cursorNearby && !this.quiet ? 12 * e : 0,        // 7 hunt the cursor
      toyNear && !this.quiet ? (this.music ? 80 : 24) * e : 0,   // 8 play with the toy (with music too, between dances)
      this.music && !this.quiet ? 300 : 0,             // 9 dance: while music plays, it's what he mostly does
    ];
    switch (weightedPick(w)) {
      case 0: this.startWander(false); break;
      case 1: this.startWander(true); break;
      case 2: this.goTo('SitDown'); break;
      case 3: this.playAfterSit = true; this.goTo('SitDown'); break;
      case 4: this.goTo('LieDown'); break;
      case 5: this.goTo('Stretch'); break;
      case 6: this.jumpVx = this.facing * rand(60, 200) * this.scale; this.jumpH = rand(70, 150) * this.scale; this.goTo('Crouch'); break;
      case 9: if (!this.startDance()) { this.jumpVx = 0; this.jumpH = rand(35, 75) * this.scale; this.spawnNote(); this.goTo('Crouch'); } break;
      case 8: this.toyHome = false; this.toyBats = 2 + Math.floor(Math.random() * 3); this.goTo('ToyChase'); break;
      default: this.startChase(now); break;
    }
  }

  // ------------------------------------------------------------ the toy
  // Walk or run up to the toy and bat it; after a little paw-play, go after it again a few times.
  // When he's resting (toyHome), he bats it back towards his resting spot instead, so the toy
  // ends up beside him there.
  thinkToy(now) {
    const toy = this.toy, sc = this.scale;
    if (!toy || !toy.enabled || toy.held || this.thinking || this.stateT > 15 || this.energy < 5) {
      this.toyBats = 0; this.toyHome = false; this.goTo('Idle', rand(1, 3)); return;
    }
    if (this.toyHome && this.restArea && Math.abs(toy.x - this.restX()) < 150 * sc && toy.speed < 30 * sc) {
      this.toyBats = 0; this.toyHome = false; this.goTo('SitDown'); return;   // it's home
    }
    const dx = toy.x - this.x, adx = Math.abs(dx), dir = dx > 0 ? 1 : -1;
    const reach = 46 * sc + toy.r;
    if (adx <= reach && toy.speed < 220 * sc && toy.y > this.y - 120 * sc) {
      this.targetVx = 0;
      if (!this.toyHome && this.canDraw('toyA') && this.sheet.toyBall) { this.startToyPlay(dir); return; }
      if (this.toyHome && this.restArea) {
        const home = this.restX() - toy.x, hd = home > 0 ? 1 : -1;
        this.face(hd);
        // just hard enough to roll it most of the way home (it slows down as it rolls)
        toy.kick(hd * Math.max(160 * sc, Math.min(620 * sc, Math.abs(home) * 1.5)), -rand(40, 160) * sc);
      } else {
        this.face(dir);
        toy.kick(dir * rand(260, 620) * sc, -rand(80, 380) * sc);   // bat it!
      }
      this.toyBats--;
      this.toyCooldown = now + 2;
      this.goTo('Play', rand(0.6, 1.4));
      return;
    }
    this.face(dir);
    this.targetVx = dir * (adx > 260 * sc ? RUN_SPEED : WALK_SPEED * 1.6) * sc;
    this.animForSpeed();
  }

  // His own drawings of playing with the yarn: the real ball steps aside and the drawn one takes
  // over in exactly the same place. He crouches, reaches, bats and leaps; then he either sends the
  // real ball rolling from where the drawn one flew to, or lands past it, hugs it and rolls about.
  canDraw(name) { return !!(this.sheet && this.sheet.anims[name] && this.sheet.anims[name].name === name); }
  drawnBall(name, i) {
    const b = this.sheet.toyBall && this.sheet.toyBall[name] && this.sheet.toyBall[name][i];
    return b ? { x: this.x + this.facing * b[0] * this.scale } : null;
  }
  startToyPlay(dir) {
    const toy = this.toy, first = this.sheet.toyBall.toyA[0];
    this.face(dir);
    // stand so the drawn ball sits exactly where the real one is
    this.x = Math.max(this.minX, Math.min(this.maxX, toy.x - this.facing * first[0] * this.scale));
    this.vx = 0;
    toy.hidden = true; toy.vx = toy.vy = 0;
    this.goTo('ToyPlay');
    this.toyStage = 'A';
    this.setAnim('toyA');
  }
  toyPlayNext() {
    const toy = this.toy, sc = this.scale;
    if (this.toyStage === 'A' && this.canDraw('toyB') && Math.random() < 0.45) {   // pounce and cuddle it
      this.toyStage = 'B';
      this.setAnim('toyB');
      return;
    }
    if (this.toyStage === 'A') {                // bat it away: the real ball rolls on from where the drawn one was
      this.releaseToy('toyA', 3);
      toy.kick(this.facing * rand(300, 640) * sc, -rand(60, 260) * sc);
      this.toyBats--;
      this.toyCooldown = this.now + 2;
      if (this.toyBats > 0) this.goTo('ToyChase'); else this.goTo('Idle', rand(1, 2));
      return;
    }
    this.releaseToy('toyB', 3);                 // cuddled: he keeps it beside him for a bit
    this.toyBats = 0;
    this.goTo('Sitting', rand(2, 4));
  }
  // While he plays with it in his drawings, is a press on the ball in his paws? Then you get the
  // ball (he lets go of it) instead of picking him up.
  takeDrawnBall(c) {
    const toy = this.toy;
    if (this.state !== 'ToyPlay' || !toy || !toy.hidden || !this.sheet || !this.sheet.toyBall) return false;
    const name = this.toyStage === 'B' ? 'toyB' : 'toyA';
    const b = this.sheet.toyBall[name] && this.sheet.toyBall[name][this.player.index];
    if (!b) return false;
    const bx = this.x + this.facing * b[0] * this.scale, by = this.y + b[1] * this.scale;
    const reach = Math.max(toy.r, (b[2] || 10) * this.scale) + 22;
    if (Math.hypot(c.x - bx, c.y - by) > reach) return false;
    toy.hidden = false; toy.place(bx); toy.vx = toy.vy = 0;
    this.toyStage = ''; this.toyBats = 0;
    this.goTo('Idle', rand(1, 2));
    return true;
  }
  // The real ball comes back where the drawn one is (also if he's interrupted, e.g. picked up).
  releaseToy(name, frame) {
    const toy = this.toy;
    if (!toy || !toy.hidden) return;
    const b = this.drawnBall(name || (this.toyStage === 'B' ? 'toyB' : 'toyA'), frame != null ? frame : this.player.index);
    toy.hidden = false;
    toy.place(b ? b.x : this.x + this.facing * 60 * this.scale);
    this.toyStage = '';
  }

  // His dance drawings: sway, bow, wave, stand up, hop, swish his tail, wiggle, content.
  startDance() {
    if (!this.canDraw('danceA')) return false;
    this.danceLeft = 2 + Math.floor(Math.random() * 2);
    this.goTo('Dance');
    return true;
  }

  // ------------------------------------------------------------ resting spot
  noteUse(now = this.now) { this.lastUse = now; }
  isResting(now = this.now) {
    if (this.focusing) return true;
    return this.restSide !== 'off' && !!this.restArea && now - this.lastUse > this.restAfter;
  }
  restX() {
    if (this.restSide === 'off' || !this.restArea) return this.x;   // no resting spot: right where he is
    const a = this.restArea, m = 70 * this.scale;
    const x = this.restSide === 'left' ? a.x + m : a.x + a.width - m;
    return Math.max(this.minX, Math.min(this.maxX, x));
  }
  // Not in use: go to the resting spot, then mostly nap or sit there (facing into the screen).
  restNext() {
    const rx = this.restX(), sc = this.scale, toy = this.toy;
    const toyFree = toy && toy.enabled && !toy.held && this.energy > 15 && !this.focusing && !this.quiet;
    if (toyFree && Math.abs(toy.x - rx) > 220 * sc) {               // bring the toy home first
      this.toyHome = true; this.toyBats = 8; this.goTo('ToyChase'); return;
    }
    if (Math.abs(rx - this.x) > 24 * sc) {
      this.targetX = rx;
      this.goTo(Math.abs(rx - this.x) > 700 * sc ? 'Run' : 'Walk');
      return;
    }
    this.face(this.restSide === 'left' ? 1 : -1);
    const r = Math.random();
    if (this.music && !this.focusing && !this.quiet && r < 0.85 && this.startDance()) return;                          // a little dance
    if (toyFree && r < 0.2) { this.toyHome = true; this.toyBats = 1; this.goTo('ToyChase'); return; }   // a lazy pat
    if (this.focusing || (r < 0.65 && !(this.music && !this.quiet))) this.goTo('LieDown');   // focus time: a proper nap (no naps through the music otherwise)
    else if (r < 0.92) this.goTo('SitDown');
    else this.goTo('Stretch');
  }

  thinkChase(now) {
    const sc = this.scale;
    const dx = this.cursor.x - this.x, above = this.y - this.cursor.y, adx = Math.abs(dx);
    const dir = dx > 0 ? 1 : -1;
    if (now >= this.chaseUntil || this.energy < 8 || now - this.lastCursorMove > 3.5) {
      this.chaseUntil = 0;
      this.chaseCooldown = now + rand(15, 40);
      if (this.energy < 30) this.goTo('SitDown'); else this.goTo('Idle', rand(1, 3));
      return;
    }
    const canPounce = above > 90 * sc && above < MAX_POUNCE * sc && now - this.lastPounce > 1.0;
    if (adx > 28 * sc) {
      this.face(dir);
      this.targetVx = dir * (adx > 200 * sc ? RUN_SPEED : WALK_SPEED * 1.4) * sc;
      if (adx < 150 * sc && canPounce) { this.pounce(dx, above, now); return; }
    } else {
      this.targetVx = 0;
      if (above < 240 * sc && above > -100 * sc) {
        if (Math.abs(this.vx) < 40 * sc) { this.chasePaw = true; this.playAfterSit = true; this.goTo('SitDown'); return; }
      } else if (canPounce) { this.pounce(dx, above, now); return; }
    }
    this.animForSpeed();
  }

  pounce(dx, above, now) {
    const sc = this.scale, g = GRAVITY * sc;
    this.jumpH = Math.max(60 * sc, Math.min(above - 30 * sc, MAX_POUNCE * sc));
    const tUp = Math.sqrt(2 * g * this.jumpH) / g;
    const maxVx = 700 * sc;
    this.jumpVx = Math.max(-maxVx, Math.min(maxVx, dx / tUp)); // reach the cursor at the top of the arc
    this.lastPounce = now;
    this.face(dx > 0 ? 1 : -1);
    this.goTo('Crouch');
  }

  launch() {
    this.vy = -Math.sqrt(2 * GRAVITY * this.scale * this.jumpH);
    this.vx = this.jumpVx;
    this.goTo('Airborne');
  }

  startChase(now) {
    this.chaseUntil = now + rand(7, 14);
    this.chasePaw = false;
    this.spawnBang();
    this.goTo('Chase');
  }

  startWander(run) {
    const d = rand(150, run ? 900 : 550);
    let dir = Math.random() < 0.5 ? 1 : -1;
    if (this.x - this.minX < 250) dir = 1; else if (this.maxX - this.x < 250) dir = -1;
    this.targetX = Math.max(this.minX, Math.min(this.maxX, this.x + dir * d));
    this.goTo(run ? 'Run' : 'Walk');
  }

  runAwayFromCursor() {
    let dir = this.cursor.x > this.x ? -1 : 1;
    if ((dir < 0 && this.x - this.minX < 200) || (dir > 0 && this.maxX - this.x < 200)) dir = -dir;
    this.targetX = Math.max(this.minX, Math.min(this.maxX, this.x + dir * rand(500, 900)));
    this.chaseUntil = 0;
    this.chaseCooldown = this.now + 30;
    this.goTo('Run');
  }

  // ------------------------------------------------------------ state entry + animation helpers
  goTo(s, dur = 0) {
    const prev = this.state;
    if (prev === 'ToyPlay' && s !== 'ToyPlay') this.releaseToy();   // never leave the real ball hidden
    this.state = s; this.stateT = 0; this.stateDur = dur;
    switch (s) {
      case 'Idle': this.setAnim('idle'); break;
      case 'Walk': this.setAnim('walk'); break;
      case 'ToyChase': this.chaseUntil = 0; this.animForSpeed(); break;
      case 'ToyPlay': this.chaseUntil = 0; break;   // the animation is chosen by startToyPlay
      case 'Dance': this.chaseUntil = 0; this.setAnim('danceA'); break;
      case 'Run': this.setAnim('run'); break;
      case 'SitDown': this.setAnim('sit'); break;
      case 'Sitting': this.holdFrame('sit', 3); break;
      case 'StandUp': this.setAnim('sit', true); break;
      case 'Play': this.setAnim('play'); break;
      case 'LieDown': this.setAnim('sleep'); break;
      case 'Sleeping': this.holdFrame('sleep', 3); this.zTimer = 0.5; break;
      case 'WakeUp': this.setAnim('sleep', true); break;
      case 'Stretch': this.setAnim('stretch'); break;
      case 'Crouch': this.holdFrame('jump', 0); break;
      case 'Airborne': this.holdFrame('jump', 2); break;
      case 'Land': this.holdFrame('jump', 3); break;
      case 'Dragged': this.holdFrame('jump', 2); break;
      case 'Chase': this.animForSpeed(); break;
      case 'Petted':
        this.petSitting = prev === 'Sitting' || prev === 'Play' || prev === 'SitDown';
        if (this.petSitting) this.holdFrame('sit', 3); else this.holdFrame('idle', 3); // eyes closed, enjoying it
        this.heartTimer = 0; this.petAwayT = 0;
        break;
    }
  }

  animForSpeed() {
    const s = Math.abs(this.vx) / this.scale;
    if (s > WALK_SPEED * 1.6) this.setAnim('run');
    else if (s > 12) this.setAnim('walk');
    else this.setAnim('idle');
  }

  A(name) { return this.sheet.anims[name] || Object.values(this.sheet.anims)[0]; }

  setAnim(name, reverse = false) {
    const a = this.A(name);
    const p = this.player;
    if (p.anim === a && a.loop && p.reverse === reverse && !p.frozen) return; // keep looping
    this.startFade();
    p.play(a, reverse);
  }

  holdFrame(name, index) {
    const a = this.A(name);
    const p = this.player;
    if (p.anim === a && p.frozen && p.index === index) return;
    this.startFade();
    p.hold(a, index);
  }

  face(dir) {
    if (dir === this.facing) return;
    this.startFade();
    this.facing = dir;
  }

  startFade() {
    if (!this.player.anim) return;
    this.prev = { row: this.player.anim.row, col: this.player.index, flip: this.facing < 0 };
    this.fade = 0;
  }

  // ------------------------------------------------------------ physics
  physics(dt) {
    const sc = this.scale;
    if (this.state === 'Dragged') {
      this.x = this.cursor.x - this.grabDx;
      this.y = Math.min(this.cursor.y - this.grabDy, this.groundAt(this.cursor.x - this.grabDx));
      this.vx = this.vy = 0;
      return;
    }

    if (this.state === 'Airborne') {
      this.vy += GRAVITY * sc * dt;
      this.x += this.vx * dt;
      this.y += this.vy * dt;
      if (this.x < this.minX) { this.x = this.minX; this.vx = -this.vx * 0.45; this.face(1); }
      if (this.x > this.maxX) { this.x = this.maxX; this.vx = -this.vx * 0.45; this.face(-1); }
      const top = this.virtualTop + (this.sheet.footY - 40) * sc;
      if (this.y < top) { this.y = top; if (this.vy < 0) this.vy = 0; }
      const gnd = this.groundAt(this.x);
      if (this.y >= gnd && this.vy > 0) { this.y = gnd; this.vy = 0; this.vx *= 0.25; this.goTo('Land'); }
      return;
    }

    // on the ground: ease toward the wanted speed
    const a = ACCEL * sc * dt;
    this.vx = this.vx < this.targetVx ? Math.min(this.targetVx, this.vx + a) : Math.max(this.targetVx, this.vx - a);
    this.x += this.vx * dt;
    this.hitEdge = false;
    if (this.x < this.minX) { this.x = this.minX; this.vx = 0; this.hitEdge = true; }
    if (this.x > this.maxX) { this.x = this.maxX; this.vx = 0; this.hitEdge = true; }

    const ground = this.groundAt(this.x);
    if (ground > this.y + 4) { this.vy = 0; this.goTo('Airborne'); } // walked off a ledge (e.g. onto a lower monitor)
    else this.y = ground;
  }

  // Bottom of the work area (= top of the Windows taskbar) of the monitor under px.
  groundAt(px) {
    const probeY = this.y - 20 * this.scale;
    let best = Infinity, ground = 0;
    for (const wa of this.areas) {
      if (px >= wa.x && px < wa.x + wa.width && probeY >= wa.y - 400 && probeY < wa.y + wa.height + 400) return wa.y + wa.height;
      const d = Math.abs(px - (wa.x + wa.width / 2));
      if (d < best) { best = d; ground = wa.y + wa.height; }
    }
    return ground;
  }

  // ------------------------------------------------------------ mouse
  onMouseDown() {
    this.noteUse();
    this.mouseDown = true;
    this.downAt = this.now;
    this.downPos = this.cursor;
    this.grabDx = this.cursor.x - this.x;
    this.grabDy = this.cursor.y - this.y;
  }

  onMouseUp() {
    if (!this.mouseDown) return;
    this.mouseDown = false;
    if (this.state === 'Dragged') { // fling!
      this.vx = Math.max(-1800, Math.min(1800, this.cursorVx)) * 0.8;
      this.vy = Math.max(-1800, Math.min(900, this.cursorVy)) * 0.8;
      this.goTo('Airborne');
    } else this.onClicked();
  }

  onClicked() {
    const now = this.now;
    this.clickTimes = this.clickTimes.filter(t => now - t <= 2.5);
    this.clickTimes.push(now);
    const s = this.state;
    if (this.notices.length) {           // a reminder is showing: this click means "got it" (whatever he's doing)
      this.notices.shift();
      this.clickTimes = [];
      this.spawnHeart();
      return;
    }
    if (s === 'Airborne' || s === 'Crouch' || s === 'Land') return;

    if (this.clickTimes.length >= 4) { this.clickTimes = []; this.spawnBang(); this.runAwayFromCursor(); return; } // too much!

    // Asleep: one click just makes him stir; a double-click wakes him up (he stretches and gets going).
    if (s === 'Sleeping' || s === 'LieDown') {
      if (now - this.lastSleepClick <= 0.5) {
        this.lastSleepClick = -10;
        this.energy = Math.max(this.energy, 65);
        this.spawnHeart();
        this.goTo('WakeUp');
      } else {
        this.lastSleepClick = now;
        this.spawnZ();
      }
      return;
    }
    if (s === 'WakeUp') return;

    const r = Math.random();
    if (r < 0.45) { this.goTo('Petted'); this.spawnHeart(); }
    else if (r < 0.75) { this.jumpVx = 0; this.jumpH = rand(90, 160) * this.scale; this.goTo('Crouch'); }
    else { this.playAfterSit = true; this.goTo('SitDown'); }
  }

  // ------------------------------------------------------------ menu commands
  callHere(c) {
    this.noteUse();
    this.x = Math.max(this.minX, Math.min(this.maxX, c.x));
    this.y = Math.min(c.y, this.groundAt(this.x));
    this.vx = this.vy = 0;
    this.chaseUntil = 0;
    this.goTo('Airborne');
  }
  nap() { this.noteUse(); if (this.state !== 'Sleeping' && this.state !== 'LieDown') { this.chaseUntil = 0; this.goTo('LieDown'); } }

  // ------------------------------------------------------------ focus timer + music
  // A focus session starts: he settles down for a nap (at his resting spot) until the break.
  startFocus() { this.focusing = true; this.chaseUntil = 0; if (!['Sleeping', 'LieDown'].includes(this.state) && !['Airborne', 'Dragged'].includes(this.state)) this.goTo('Idle', 0.2); }
  // The break: he wakes up, stretches and lets you know ("!").
  breakTime() {
    this.focusing = false;
    this.lastUse = this.now;                    // stay awake for the break rather than resting again
    this.energy = Math.max(this.energy, 70);
    this.spawnBang();
    if (this.state === 'Sleeping' || this.state === 'LieDown') this.goTo('WakeUp');
    else if (!['Airborne', 'Dragged', 'Crouch', 'Land'].includes(this.state)) this.goTo('Stretch');
  }
  stopFocus() { if (this.focusing) { this.focusing = false; this.lastUse = this.now; } }

  setMusic(on) {
    const starting = !!on && !this.music;
    this.music = !!on;
    if (!on) { this.noteT = 0; return; }
    // the music just started: if he's awake and free, he dances straight away
    if (starting && !this.focusing && !this.quiet && !this.thinking && ['Idle', 'Sitting', 'Walk', 'Play'].includes(this.state)) this.startDance();
  }
  musicTick(dt) {
    if (!this.music || this.quiet || this.thinking || ['Sleeping', 'LieDown', 'WakeUp', 'Dragged', 'Dance'].includes(this.state)) return;   // (his dance drawings have their own notes)
    this.noteT -= dt;
    if (this.noteT <= 0) { this.noteT = rand(1.2, 2.2); this.spawnNote(); }
  }
  spawnNote() { this.spawn(Math.random() < 0.5 ? '♪' : '♫', '#7a5cc4', 17, rand(-14, 14), -26, 2.2, 1, 'symbol', 10); }
  // A new song: a little "now playing" bubble above his head.
  // Quiet mode: he calms right down (anything lively stops now).
  setQuiet(on) {
    this.quiet = !!on;
    if (!on) return;
    this.chaseUntil = 0; this.toyBats = 0;
    if (['Chase', 'ToyChase', 'ToyPlay', 'Dance', 'Run'].includes(this.state)) this.goTo('Idle', 1);
  }

  // A speech bubble above his head (reminders, nudges).
  say(text, life = 7) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t) this.spawn(t.length > 60 ? t.slice(0, 59) + '…' : t, '#7a4a12', 22, 0, -3, life, 0, 'text', 0);
  }
  // A reminder is due: he gets up (wakes if asleep), says "!" and shows it.
  remind(text) {
    this.lastUse = this.now;
    this.energy = Math.max(this.energy, 60);
    this.spawnBang();
    if (this.state === 'Sleeping' || this.state === 'LieDown') this.goTo('WakeUp');
    else if (!['Airborne', 'Dragged', 'Crouch', 'Land'].includes(this.state)) this.goTo('Stretch');
    const t = String(text).replace(/\s+/g, ' ').trim();
    this.notices.push(t.length > 48 ? t.slice(0, 47) + '…' : t);   // stays above him until you click him
  }
  // A gentle break nudge: a big stretch and a suggestion to rest your eyes.
  nudge() {
    if (this.state === 'Sleeping' || this.state === 'LieDown') this.goTo('WakeUp');
    else if (!['Airborne', 'Dragged', 'Crouch', 'Land', 'ToyPlay'].includes(this.state)) this.goTo('Stretch');
    this.say('👀 Look away for 20 seconds', 8);
  }

  showSong(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return;
    this.spawn('🎵 ' + (t.length > 46 ? t.slice(0, 45) + '…' : t), '#3b5f8a', 22, 0, -5, 5, 0, 'text', 0);
  }

  // Ask Theo is handing a question over: sit down and show little thought dots; afterwards carry on as normal.
  setThinking(on) {
    if (on === this.thinking) return;
    this.thinking = on;
    if (on) {
      this.chaseUntil = 0;
      this.thinkT = 0;
      if (!['Airborne', 'Dragged', 'Crouch', 'Land', 'SitDown', 'Sitting'].includes(this.state)) this.goTo('SitDown');
    } else if (this.state === 'Sitting') {
      this.stateDur = Math.min(this.stateDur, 1.5);
    }
  }

  thinkingTick(dt) {
    if (!this.thinking) return;
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = 1.1;
      this.spawn('•••', '#8b7b6b', 15, 8, -20, 1.8, 3, 'text', 3);
    }
  }
  play() {
    this.noteUse();
    this.energy = Math.max(this.energy, 60);
    if (this.state === 'Sleeping') this.goTo('WakeUp'); else this.startChase(this.now);
  }

  // ------------------------------------------------------------ geometry for hit-testing + drawing
  // How tall he stands, ears to feet, in screen DIPs (his windows open above this, so he can walk
  // underneath without covering them)
  standHeight() {
    const s = this.sheet;
    if (!s) return 0;
    return (s.footY - (s.headY || 0)) * this.scale;
  }
  windowBox() { // the cat's drawing box in screen DIPs (sprite + headroom)
    const sc = this.scale, s = this.sheet;
    return { x: this.x - s.frameW * sc / 2, y: this.y - (HEAD + s.footY) * sc, w: s.frameW * sc, h: (s.frameH + HEAD) * sc };
  }

  // Where a press counts as "on Theo": his body with a little margin, so a press near his edge
  // (which moves from frame to frame) still catches him, plus the reminder tag above him.
  hitRect() {
    const r = this.catRect(), m = 10 * Math.max(0.6, this.scale);
    return { x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m };
  }
  // The reminder tag drawn above him (a generous estimate of what the renderer draws), or null.
  noticeRect() {
    if (!this.notices.length) return null;
    const r = this.catRect(), f = Math.max(11, 21 * this.scale);
    const text = this.notices[0] + (this.notices.length > 1 ? `  (+${this.notices.length - 1})` : '');
    const w = Math.max(text.length * 0.62 * f, 21 * 0.45 * f) + 1.1 * f + 12;
    let bottom = r.y - 2;
    if (this.label) bottom -= f * 1.5 + 4;
    const h = f * 2.4 + 8;
    return { x: r.x + r.w / 2 - w / 2, y: bottom - h, w, h: h + 4 };
  }
  // Is a screen point on Theo or on his reminder tag?
  isOver(c) {
    const has = (r) => r && c.x >= r.x && c.x < r.x + r.w && c.y >= r.y && c.y < r.y + r.h;
    return has(this.hitRect()) || has(this.noticeRect());
  }

  catRect() { // opaque area of the current frame, in screen DIPs
    if (!this.player.anim) return { x: 0, y: 0, w: 0, h: 0 };
    const s = this.sheet, sc = this.scale, box = this.windowBox();
    const b = s.bounds[this.player.anim.row][this.player.index];
    const bl = this.facing > 0 ? b.x : s.frameW - (b.x + b.w);
    return { x: box.x + bl * sc, y: box.y + (HEAD + b.y) * sc, w: b.w * sc, h: b.h * sc };
  }

  renderState() {
    if (!this.player.anim) return null;
    const box = this.windowBox();
    return {
      box,                        // screen DIPs
      scale: this.scale,
      head: HEAD,
      row: this.player.anim.row, col: this.player.index, flip: this.facing < 0,
      prev: this.fade < 1 ? this.prev : null,
      fade: this.fade,
      toy: this.toy ? this.toy.renderState() : null,
      label: this.label || '',
      song: this.hovering && this.music && this.song ? '🎵 ' + (this.song.length > 46 ? this.song.slice(0, 45) + '…' : this.song) : '',
      notice: this.notices.length ? this.notices[0] + (this.notices.length > 1 ? `  (+${this.notices.length - 1})` : '') : '',
      labelAt: this.label || this.notices.length || (this.hovering && this.music && this.song) ? this.catRect() : null,   // just above his body, whatever his pose
      particles: this.particles.map(p => ({
        text: p.text, color: p.color, x: p.x, y: p.y, size: p.size, font: p.font,
        alpha: Math.max(0, Math.min(1, Math.min(p.age / 0.2, (p.life - p.age) / 0.5))),
      })),
    };
  }

  // ------------------------------------------------------------ particles (in frame px, relative to the box)
  spawnHeart() { this.spawn('♥', '#f05c80', 20, 0, -36, 1.6, 0.15, 'symbol', 6); }
  spawnZ() { this.spawn(Math.random() < 0.5 ? 'z' : 'Z', '#6070b0', 14, 13, -22, 2.6, 5, 'text', -2); }
  spawnBang() { this.spawn('!', '#eba028', 30, 0, -14, 0.9, 0, 'text', 0); }

  spawn(text, color, size, vx, vy, life, grow, font, jitter) {
    if (!this.player.anim) return;
    const s = this.sheet;
    const b = s.bounds[this.player.anim.row][this.player.index];
    let hx = b.x + b.w - 34 + rand(-jitter, jitter); // just above the head (sprites face right)
    const hy = HEAD + b.y - 4;
    if (this.facing < 0) { hx = s.frameW - hx; vx = -vx; }
    this.particles.push({ text, color, size, grow, font, x: hx, y: hy, vx: vx + rand(-6, 6), vy, life, age: 0 });
  }

  updateParticles(dt) {
    for (const p of this.particles) { p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.size += p.grow * dt; }
    this.particles = this.particles.filter(p => p.age < p.life);
  }

  updateEnergy(dt) {
    const rates = { Walk: -0.35, Run: -1.5, Chase: -1.3, ToyChase: -1.1, ToyPlay: -0.9, Dance: -0.6, Play: -0.7, Crouch: -1, Airborne: -1,
                    Sleeping: 2, LieDown: 0.5, Sitting: 0.25, Petted: 0.25 };
    const rate = rates[this.state] !== undefined ? rates[this.state] : 0.08;
    this.energy = Math.max(0, Math.min(100, this.energy + rate * dt));
  }
}

function weightedPick(w) {
  const total = w.reduce((s, v) => s + Math.max(0, v), 0);
  let r = Math.random() * total;
  for (let i = 0; i < w.length; i++) { r -= Math.max(0, w[i]); if (r <= 0) return i; }
  return 0;
}

module.exports = { Cat, HEAD };
