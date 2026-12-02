'use strict';
// Draws the cat on this monitor's overlay. All behaviour lives in the main process; this page
// only turns the state it receives into pixels (and reports clicks on the cat).

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');

let origin = { x: 0, y: 0 }; // this overlay's top-left, in screen DIPs
let sheet = null;            // { frameW, frameH, pixelBlock, img }
let prepared = null;         // scaled source for the current physical scale
let state = null;
let lastBox = null;          // area drawn last frame (canvas px), cleared before the next one
let raf = 0;

function resize() {
  const d = window.devicePixelRatio || 1;
  canvas.width = Math.round(innerWidth * d);
  canvas.height = Math.round(innerHeight * d);
  lastBox = null;
  prepared = null;
  schedule();
}
addEventListener('resize', resize);
resize();

theoOverlay.onOrigin(a => {
  origin = { x: a.x, y: a.y };
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  lastBox = null;
  schedule();
});

theoOverlay.onSheet(async s => {
  const img = new Image();
  img.src = s.dataUrl;
  await img.decode();
  sheet = { frameW: s.frameW, frameH: s.frameH, pixelBlock: s.pixelBlock, img };
  prepared = null;
  schedule();
});

theoOverlay.onState(st => { state = st; schedule(); });

// Theo's meow, made on the spot (no sound files): a buzzy voice whose pitch rises then falls, shaped
// by two "mouth" filters that glide from "ee" to "ah" to "ow", so it says "mi-aaow".
//   reminder: one clear meow · focus done: two happy, higher meows · break over: one short, lower meow
const MEOWS = {
  reminder: [{ at: 0, pitch: 1, len: 0.75 }],
  focus: [{ at: 0, pitch: 1.15, len: 0.5 }, { at: 0.62, pitch: 1.25, len: 0.7 }],
  break: [{ at: 0, pitch: 0.85, len: 0.55 }],
};
let audio = null;
function meow(a, out, t, pitch, len) {
  const f0 = 520 * pitch;
  const src = a.createOscillator();
  src.type = 'sawtooth';
  src.frequency.setValueAtTime(f0 * 0.82, t);                          // "m": starts a little low
  src.frequency.linearRampToValueAtTime(f0 * 1.45, t + len * 0.35);    // "i-a": rises
  src.frequency.linearRampToValueAtTime(f0 * 0.95, t + len);           // "ow": falls away
  const wob = a.createOscillator(), wobAmt = a.createGain();           // a little natural wobble
  wob.frequency.value = 6.5; wobAmt.gain.value = f0 * 0.025;
  wob.connect(wobAmt); wobAmt.connect(src.frequency);
  const env = a.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(1, t + 0.06);
  env.gain.setValueAtTime(1, t + len * 0.65);
  env.gain.exponentialRampToValueAtTime(0.0001, t + len);
  src.connect(env);
  // the mouth: two resonances moving from "ee" (300/2300 Hz) to "ah" (950/1500) to "ow" (550/900)
  for (const [path, gain] of [[[300, 950, 550], 1], [[2300, 1500, 900], 0.55]]) {
    const bp = a.createBiquadFilter(), g = a.createGain();
    bp.type = 'bandpass'; bp.Q.value = 6; g.gain.value = gain;
    bp.frequency.setValueAtTime(path[0] * pitch, t);
    bp.frequency.linearRampToValueAtTime(path[1] * pitch, t + len * 0.35);
    bp.frequency.linearRampToValueAtTime(path[2] * pitch, t + len);
    env.connect(bp); bp.connect(g); g.connect(out);
  }
  src.start(t); wob.start(t); src.stop(t + len + 0.05); wob.stop(t + len + 0.05);
}
theoOverlay.onChime(kind => {
  try {
    audio = audio || new AudioContext();
    if (audio.state === 'suspended') audio.resume();
    const out = audio.createGain(); out.gain.value = 0.9; out.connect(audio.destination);
    const t0 = audio.currentTime + 0.05;
    for (const m of MEOWS[kind] || MEOWS.reminder) meow(audio, out, t0 + m.at, m.pitch, m.len);
  } catch (e) { /* no sound device: the notification still shows */ }
});

function schedule() {
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); });
}

// Painted art: smooth scaling. Pixel art at a whole multiple: nearest-neighbour (hard edges).
// Pixel art in between: "sharp bilinear" - enlarge with nearest-neighbour to the next whole
// multiple, then smooth down, so every art pixel ends up the same width.
function prepare(ps) {
  const key = ps.toFixed(4);
  if (prepared && prepared.key === key) return prepared;
  const n = sheet.pixelBlock;
  if (n <= 1) {
    prepared = { key, source: sheet.img, srcScale: 1, smooth: true };
  } else {
    const k = n * ps; // screen px per art pixel
    if (Math.abs(k - Math.round(k)) < 0.12) {
      prepared = { key, source: sheet.img, srcScale: 1, smooth: false };
    } else {
      const M = Math.ceil(k);
      const off = document.createElement('canvas');
      off.width = Math.round(sheet.img.width / n * M);
      off.height = Math.round(sheet.img.height / n * M);
      const o = off.getContext('2d');
      o.imageSmoothingEnabled = false;
      o.drawImage(sheet.img, 0, 0, off.width, off.height);
      prepared = { key, source: off, srcScale: M / n, smooth: true };
    }
  }
  return prepared;
}

function drawFrame(p, row, col, flip, x, y, w, h, alpha) {
  const ss = p.srcScale;
  const sx = col * sheet.frameW * ss, sy = row * sheet.frameH * ss, sw = sheet.frameW * ss, sh = sheet.frameH * ss;
  ctx.globalAlpha = alpha;
  if (flip) {
    ctx.save();
    ctx.translate(x + w, y);
    ctx.scale(-1, 1);
    ctx.drawImage(p.source, sx, sy, sw, sh, 0, 0, w, h);
    ctx.restore();
  } else {
    ctx.drawImage(p.source, sx, sy, sw, sh, x, y, w, h);
  }
  ctx.globalAlpha = 1;
}

// Theo's toy: the ball of yarn from sprites/yarn.png (4 views; 96 px each, ball 72 px across,
// centred). As it rolls it turns through the 4 views. If the picture can't load, a simple drawn
// ball stands in.
const YARN = { img: new Image(), ready: false, frame: 96, d: 72 };
YARN.img.onload = () => { YARN.ready = true; schedule(); };
YARN.img.src = '../../sprites/yarn.png';

let lastToyBox = null;
function drawToy(t, d) {
  const cx = (t.x - origin.x) * d, cy = (t.y - origin.y) * d, r = t.r * d;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.globalAlpha = 1;
  // soft shadow on the taskbar edge
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.beginPath(); ctx.ellipse(0, r * 0.98, r * 0.85, r * 0.18, 0, 0, Math.PI * 2); ctx.fill();
  if (YARN.ready) {
    const view = ((Math.floor(t.angle / 0.8) % 4) + 4) % 4;   // a new view every ~45° of rolling
    const size = YARN.frame * (2 * r / YARN.d);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(YARN.img, view * YARN.frame, 0, YARN.frame, YARN.frame, -size / 2, -size / 2, size, size);
    ctx.restore();
    const m = size / 2 + 6;
    lastToyBox = { x: cx - m, y: cy - m, w: 2 * m, h: 2 * m };
    return;
  }
  ctx.rotate(t.angle);
  const g = ctx.createRadialGradient(-r * 0.35, -r * 0.35, r * 0.1, 0, 0, r);
  g.addColorStop(0, '#ff9db5'); g.addColorStop(1, '#d9466f');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(120,20,50,0.55)';
  ctx.lineWidth = Math.max(1, r * 0.09);
  ctx.save();
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.clip();
  for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.ellipse(i * r * 0.32, 0, r * 0.22, r * 1.05, 0.5, 0, Math.PI * 2); ctx.stroke(); }
  ctx.beginPath(); ctx.ellipse(0, 0, r * 1.05, r * 0.35, -0.9, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
  // a loose end of yarn
  ctx.beginPath(); ctx.moveTo(r * 0.7, r * 0.7);
  ctx.quadraticCurveTo(r * 1.4, r * 1.1, r * 1.8, r * 0.6); ctx.stroke();
  ctx.restore();
  const m = r * 2.2 + 6;
  lastToyBox = { x: cx - m, y: cy - m, w: 2 * m, h: 2 * m };
}

function draw() {
  const d = window.devicePixelRatio || 1;
  if (lastBox) ctx.clearRect(lastBox.x, lastBox.y, lastBox.w, lastBox.h);
  if (lastToyBox) ctx.clearRect(lastToyBox.x, lastToyBox.y, lastToyBox.w, lastToyBox.h);
  lastBox = null; lastToyBox = null;
  if (state && state.toy) drawToy(state.toy, d);
  if (!state || !sheet) return;

  const ps = state.scale * d;          // canvas px per sprite px
  const p = prepare(ps);
  const fw = sheet.frameW, fh = sheet.frameH;
  const left = Math.round((state.box.x - origin.x) * d);
  const top = Math.round((state.box.y - origin.y) * d);
  const w = Math.round(fw * ps), h = Math.round(fh * ps);
  const spriteTop = top + Math.round(state.head * ps);

  ctx.imageSmoothingEnabled = p.smooth;
  ctx.imageSmoothingQuality = 'high';
  drawFrame(p, state.row, state.col, state.flip, left, spriteTop, w, h, 1);
  if (state.prev) drawFrame(p, state.prev.row, state.prev.col, state.prev.flip, left, spriteTop, w, h, 1 - state.fade);

  // hearts, Zzz and "!" - outlined so they read on any wallpaper
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  let tx0 = Infinity, tx1 = -Infinity, ty0 = Infinity, ty1 = -Infinity;   // where text was drawn
  // the focus timer's clock, in a small rounded tag just above his head
  // Tags just above his head, stacked upwards: the focus clock, then a reminder waiting to be
  // clicked away (a stronger colour so it's noticed).
  const tags = [];
  if (state.label) tags.push({ text: state.label, bg: '#fffaf4', ink: '#7a4a12', edge: 'rgba(122,74,18,0.35)' });
  if (state.notice) tags.push({ text: state.notice, bg: '#fff3c4', ink: '#6b3d00', edge: 'rgba(201,138,43,0.9)', hint: 'click to dismiss' });
  if (state.song) tags.push({ text: state.song, bg: '#eef2ff', ink: '#3b3f8a', edge: 'rgba(90,98,200,0.45)' });
  let below = null;   // the top of the tag drawn just before (canvas px)
  for (const tag of tags) {
    const fs = Math.max(11, Math.round(15 * ps * 1.4));
    ctx.font = `600 ${fs}px "Segoe UI", system-ui, sans-serif`;
    const tw = ctx.measureText(tag.text).width, padX = fs * 0.55, h = fs * (tag.hint ? 2.4 : 1.5);
    let hw = 0;
    if (tag.hint) { ctx.font = `${Math.round(fs * 0.72)}px "Segoe UI", system-ui, sans-serif`; hw = ctx.measureText(tag.hint).width; }
    const bw = Math.max(tw, hw) + 2 * padX;
    const at = state.labelAt;   // his body (screen DIPs): centre the tag just above it
    const lx = at ? (at.x + at.w / 2 - origin.x) * d : left + w / 2;
    const bottom = below != null ? below - 4 * d : (at ? (at.y - origin.y) * d - 4 * d : top + Math.round((state.head - 4) * ps));
    const ly = bottom - h / 2;
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = tag.bg; ctx.strokeStyle = tag.edge; ctx.lineWidth = tag.hint ? 1.5 : 1;
    ctx.beginPath(); ctx.roundRect(lx - bw / 2, ly - h / 2, bw, h, Math.min(h / 2, fs * 0.75)); ctx.fill(); ctx.stroke();
    ctx.globalAlpha = 1; ctx.fillStyle = tag.ink;
    ctx.font = `600 ${fs}px "Segoe UI", system-ui, sans-serif`;
    if (tag.hint) {
      ctx.fillText(tag.text, lx, ly - fs * 0.38);
      ctx.font = `${Math.round(fs * 0.72)}px "Segoe UI", system-ui, sans-serif`;
      ctx.globalAlpha = 0.75; ctx.fillText(tag.hint, lx, ly + fs * 0.55); ctx.globalAlpha = 1;
    } else ctx.fillText(tag.text, lx, ly + 1);
    tx0 = Math.min(tx0, lx - bw / 2 - 2); tx1 = Math.max(tx1, lx + bw / 2 + 2);
    ty0 = Math.min(ty0, ly - h / 2 - 2); ty1 = Math.max(ty1, ly + h / 2 + 2);
    below = ly - h / 2;
  }
  for (const q of state.particles) {
    if (q.alpha <= 0) continue;
    const em = q.size * ps;
    const fx = left + q.x * ps, fy = top + q.y * ps;
    const family = q.font === 'symbol'
      ? '"Segoe UI Symbol", "Apple Symbols", "Segoe UI", -apple-system, sans-serif'
      : '"Segoe UI", -apple-system, "Helvetica Neue", sans-serif';
    ctx.font = `bold ${em.toFixed(1)}px ${family}`;
    ctx.globalAlpha = q.alpha;
    ctx.lineWidth = Math.max(2, 4 * ps);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.strokeText(q.text, fx, fy);
    ctx.fillStyle = q.color;
    ctx.fillText(q.text, fx, fy);
    const half = ctx.measureText(q.text).width / 2 + ctx.lineWidth + 2;   // long text (a song name) is wider than Theo
    tx0 = Math.min(tx0, fx - half); tx1 = Math.max(tx1, fx + half);
    ty0 = Math.min(ty0, fy - em); ty1 = Math.max(ty1, fy + em);
  }
  ctx.globalAlpha = 1;

  const m = Math.round(40 * ps) + 4;
  lastBox = { x: left - m, y: top - m, w: w + 2 * m, h: Math.round((fh + state.head) * ps) + 2 * m };
  if (tx0 < tx1) {   // make sure next frame clears all the text too
    const x0 = Math.min(lastBox.x, Math.floor(tx0)), y0 = Math.min(lastBox.y, Math.floor(ty0));
    const x1 = Math.max(lastBox.x + lastBox.w, Math.ceil(tx1)), y1 = Math.max(lastBox.y + lastBox.h, Math.ceil(ty1));
    lastBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
}

// Clicks only reach this page while the cursor is over the cat or his toy (click-through otherwise).
addEventListener('mousedown', e => { if (e.button === 0) theoOverlay.mouse('down'); });
addEventListener('mouseup', e => { if (e.button === 0) theoOverlay.mouse('up'); });
addEventListener('contextmenu', e => { e.preventDefault(); theoOverlay.mouse('menu'); });
addEventListener('dragstart', e => e.preventDefault());
