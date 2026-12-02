'use strict';
// Theo's toy: a little ball of yarn that rolls along the taskbar. Theo bats it about, and you can
// click it to flick it, or drag and throw it. Screen coordinates (DIPs), like the cat.

const GRAVITY = 2200;     // same feel as the cat (frame px/s², times scale)
const ROLL_DRAG = 1.6;    // how quickly it slows down when rolling (per second)
const BOUNCE = 0.42;      // how much of its speed it keeps when it lands or hits a screen edge

class Toy {
  constructor() {
    this.enabled = true;
    this.x = 0; this.y = 0; this.vx = 0; this.vy = 0; this.angle = 0;
    this.scale = 0.58; this.r = 13;
    this.held = false; this.grabDx = 0; this.grabDy = 0; this.downPos = null;
    this.hidden = false;   // while Theo plays with it in his own drawings, the real ball steps aside
    this.areas = []; this.minX = 0; this.maxX = 1000; this.virtualTop = 0;
  }

  // the same size as the ball in his drawings (about 12 frame pixels across the middle), so nothing
  // jumps when his drawn ball and the real one swap places
  setScale(s) { this.scale = s; this.r = 13 * s; this.setScreens(this.areas); }
  setScreens(areas) {
    this.areas = areas;
    if (!areas.length) return;
    this.minX = Math.min(...areas.map(a => a.x)) + this.r;
    this.maxX = Math.max(...areas.map(a => a.x + a.width)) - this.r;
    this.virtualTop = Math.min(...areas.map(a => a.y));
    if (this.x) this.x = Math.max(this.minX, Math.min(this.maxX, this.x));
  }
  place(x) { // put it on the ground at x
    this.x = Math.max(this.minX, Math.min(this.maxX, x));
    this.y = this.groundAt(this.x) - this.r;
    this.vx = this.vy = 0;
  }

  // Top of the taskbar of the monitor under px (like the cat's ground).
  groundAt(px) {
    let best = Infinity, ground = 0;
    for (const a of this.areas) {
      if (px >= a.x && px < a.x + a.width) return a.y + a.height;
      const d = Math.abs(px - (a.x + a.width / 2));
      if (d < best) { best = d; ground = a.y + a.height; }
    }
    return ground;
  }

  get speed() { return Math.hypot(this.vx, this.vy); }
  get resting() { return !this.held && this.speed < 5 && this.y >= this.groundAt(this.x) - this.r - 1; }

  contains(p, pad = 14) { return !this.hidden && Math.hypot(p.x - this.x, p.y - this.y) <= this.r + pad; }
  rect() { return { x: this.x - this.r, y: this.y - this.r, w: this.r * 2, h: this.r * 2 }; }

  kick(vx, vy) { this.vx = vx; this.vy = vy; }

  grab(cursor) {
    this.held = true;
    this.grabDx = cursor.x - this.x; this.grabDy = cursor.y - this.y;
    this.downPos = cursor;
  }
  // Let go: a drag throws it with the mouse's speed; a plain click flicks it a little.
  release(cursor, cursorVx, cursorVy) {
    if (!this.held) return;
    this.held = false;
    const moved = this.downPos ? Math.hypot(cursor.x - this.downPos.x, cursor.y - this.downPos.y) : 0;
    if (moved < 6) {
      const dir = cursor.x < this.x ? 1 : -1;  // flick away from the click
      this.kick(dir * (260 + Math.random() * 200) * this.scale / 0.58, -(250 + Math.random() * 200) * this.scale / 0.58);
    } else {
      this.kick(Math.max(-2200, Math.min(2200, cursorVx)) * 0.8, Math.max(-2200, Math.min(1200, cursorVy)) * 0.8);
    }
  }

  update(dt, cursor) {
    if (!this.enabled || this.hidden) return;
    if (this.held) {
      const nx = cursor.x - this.grabDx;
      this.angle += (nx - this.x) / this.r;
      this.x = Math.max(this.minX, Math.min(this.maxX, nx));
      this.y = Math.min(cursor.y - this.grabDy, this.groundAt(this.x) - this.r);
      this.vx = this.vy = 0;
      return;
    }
    const sc = this.scale / 0.58;
    this.vy += GRAVITY * sc * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    if (this.x < this.minX) { this.x = this.minX; this.vx = Math.abs(this.vx) * BOUNCE; }
    if (this.x > this.maxX) { this.x = this.maxX; this.vx = -Math.abs(this.vx) * BOUNCE; }
    const top = this.virtualTop + this.r;
    if (this.y < top) { this.y = top; this.vy = Math.abs(this.vy) * BOUNCE; }
    const floor = this.groundAt(this.x) - this.r;
    if (this.y >= floor) {
      this.y = floor;
      this.vy = this.vy > 160 * sc ? -this.vy * BOUNCE : 0;
      this.vx *= Math.exp(-ROLL_DRAG * dt);
      if (Math.abs(this.vx) < 5) this.vx = 0;
    }
    this.angle += this.vx * dt / this.r;     // it rolls
  }

  renderState() {
    if (!this.enabled || this.hidden) return null;
    return { x: this.x, y: this.y, r: this.r, angle: this.angle };
  }
}

module.exports = { Toy };
