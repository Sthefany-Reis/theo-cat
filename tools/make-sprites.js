'use strict';
// Builds Theo's "play with the toy" and "dance" animations from the drawings in art/ and adds them
// to each coat's sprite sheet (sprites/*.png + .json). Run it again after changing the drawings:
//
//   npx electron tools/make-sprites.js
//
// Each drawing is a 4 x 4 grid on a transparent background: rows 1-2 = playing with the yarn
// (8 frames), rows 3-4 = dancing to music (8 frames). Every frame is scaled so Theo is the same size
// as in his other animations (matched on his sitting pose), lined up on the same feet line, and
// for pixel-art coats redrawn on the same pixel grid. Where the yarn ball is in each toy frame is
// saved too, so the real toy can take over exactly where the drawn one is.
//
// art/yarn.webp (4 views of the ball of yarn in a row) becomes sprites/yarn.png: the real toy,
// shown turning through those 4 views as it rolls. Each view is YARN_FRAME pixels square with the
// ball (YARN_D across) centred at (YARN_FRAME / 2, YARN_FRAME / 2); the loose end hangs below.

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const COATS = [
  { json: 'sprites/Theo-Clear.json', art: 'art/Theo-Clear-play-dance.webp' },
  { json: 'sprites/Classic-Theo.json', art: 'art/Classic-Theo-play-dance.webp' },
];
// new animations: name, frame durations (ms), playback; four frames each, in this order
const NEW = [
  ['toyA', [260, 150, 160, 240], 'once'],     // crouch, reach, bat, leap
  ['toyB', [200, 300, 300, 600], 'once'],     // land past it, roll hugging it, wriggle, hold it
  ['danceA', [280, 280, 280, 280], 'once'],   // sway, bow, wave, stand up
  ['danceB', [280, 300, 280, 500], 'once'],   // hop, tail swish, wiggle, content
];

const YARN_FRAME = 96, YARN_D = 72;

// Runs inside the hidden page: cuts the 4 yarn views, trims the faint glow, centres each ball.
async function buildYarn(p) {
  const load = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('could not read image')); i.src = src; });
  const art = await load(p.art);
  const ac = document.createElement('canvas'); ac.width = art.width; ac.height = art.height;
  const ag = ac.getContext('2d'); ag.drawImage(art, 0, 0);
  const A = ag.getImageData(0, 0, art.width, art.height), d = A.data;
  for (let i = 3; i < d.length; i += 4) d[i] = d[i] < 60 ? 0 : d[i] >= 240 ? 255 : d[i];   // no haze, solid ball
  ag.putImageData(A, 0, 0);
  const out = document.createElement('canvas'); out.width = p.frame * 4; out.height = p.frame;
  const og = out.getContext('2d');
  og.imageSmoothingEnabled = true; og.imageSmoothingQuality = 'high';
  const cw = art.width / 4;
  for (let q = 0; q < 4; q++) {
    const L = Math.round(q * cw), R = Math.round((q + 1) * cw);
    let x0 = 1e9, y0 = 1e9, x1 = -1;
    for (let y = 0; y < art.height; y++) for (let x = L; x < R; x++) {
      if (d[(y * art.width + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; }
    }
    const D = x1 - x0 + 1, s = p.d / D;                  // the ball is as wide as it is tall; the loose end hangs below
    const cx = x0 + D / 2, cy = y0 + D / 2;
    og.drawImage(ac, L, 0, R - L, art.height, q * p.frame + p.frame / 2 - (cx - L) * s, p.frame / 2 - cy * s, (R - L) * s, art.height * s);
  }
  return out.toDataURL('image/png');
}

process.on('uncaughtException', e => { console.error('make-sprites failed:', e && e.stack || e); app.exit(1); });

// Runs inside a hidden page (it has a canvas); returns the new sheet as a PNG data URL.
async function build(p) {
  const load = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('could not read image')); i.src = src; });
  const sheet = await load(p.sheet), art = await load(p.art);
  const ac = document.createElement('canvas'); ac.width = art.width; ac.height = art.height;
  const ag = ac.getContext('2d'); ag.drawImage(art, 0, 0);
  const A = ag.getImageData(0, 0, art.width, art.height), d = A.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] >= 240) d[i] = 255;      // fur is fully solid
  ag.putImageData(A, 0, 0);

  const cw = art.width / 4, ch = art.height / 4, cells = [];
  for (let r = 0; r < 4; r++) for (let q = 0; q < 4; q++) {
    const L = Math.round(q * cw), T = Math.round(r * ch), R = Math.round((q + 1) * cw), B = Math.round((r + 1) * ch);
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    for (let y = T; y < B; y++) for (let x = L; x < R; x++) {
      if (d[(y * art.width + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    cells.push({ r, L, T, w: R - L, h: B - T, x0, y0, x1, y1, cx: (L + R) / 2 });
  }
  // the floor of each row of drawings: its lowest point
  const ground = [0, 1, 2, 3].map(r => Math.max(...cells.filter(c => c.r === r).map(c => c.y1)));

  // same size as his sitting pose; then shrink if any frame wouldn't fit around the feet line
  let s = p.refH / (cells[15].y1 - cells[15].y0 + 1);
  for (const c of cells) {
    const g = ground[c.r];
    s = Math.min(s, (p.frameW / 2 - 2) / Math.max(1, c.cx - c.x0), (p.frameW / 2 - 2) / Math.max(1, c.x1 - c.cx), (p.footY - 2) / Math.max(1, g - c.y0));
  }

  const out = document.createElement('canvas');
  out.width = sheet.width; out.height = (p.baseRows + 4) * p.frameH;
  const og = out.getContext('2d');
  og.drawImage(sheet, 0, 0, sheet.width, p.baseRows * p.frameH, 0, 0, sheet.width, p.baseRows * p.frameH);
  const n = p.pixelBlock, balls = [];
  for (let i = 0; i < 16; i++) {
    const c = cells[i], g = ground[c.r], row = p.baseRows + Math.floor(i / 4), col = i % 4;
    // draw at the coat's pixel size, then enlarge block by block (pixel art stays crisp)
    const fc = document.createElement('canvas'); fc.width = Math.round(p.frameW / n); fc.height = Math.round(p.frameH / n);
    const fg = fc.getContext('2d');
    fg.imageSmoothingEnabled = true; fg.imageSmoothingQuality = 'high';
    fg.drawImage(ac, c.L, c.T, c.w, c.h, (p.frameW / 2 - (c.cx - c.L) * s) / n, (p.footY - (g - c.T) * s) / n, c.w * s / n, c.h * s / n);
    og.imageSmoothingEnabled = n === 1;
    og.drawImage(fc, 0, 0, fc.width, fc.height, col * p.frameW, row * p.frameH, p.frameW, p.frameH);
    // where the yarn ball is (strong pink-red pixels), for the first 8 frames (the toy ones)
    if (i < 8) {
      const f = og.getImageData(col * p.frameW, row * p.frameH, p.frameW, p.frameH).data;
      let sx = 0, sy = 0, k = 0;
      for (let y = 0; y < p.frameH; y++) for (let x = 0; x < p.frameW; x++) {
        const j = (y * p.frameW + x) * 4;
        if (f[j + 3] > 128 && f[j] > 140 && f[j + 1] < 110 && f[j] - f[j + 1] > 70 && f[j + 2] > 50) { sx += x; sy += y; k++; }
      }
      balls.push(k > 30 ? [Math.round(sx / k - p.frameW / 2), Math.round(sy / k - p.footY), Math.round(Math.sqrt(k / Math.PI))] : null);
    }
  }
  return { png: out.toDataURL('image/png'), balls, scale: +s.toFixed(3) };
}

app.whenReady().then(async () => {
  const { loadSheet } = require('../src/sprites');
  const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html,<p>sprites</p>');
  for (const coat of COATS) {
    const jsonPath = path.join(ROOT, coat.json);
    const root = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const newNames = NEW.map(a => a[0]);
    const baseRows = 1 + Math.max(...Object.entries(root.animations).filter(([k]) => !newNames.includes(k)).map(([, a]) => a.row));
    const sheet = loadSheet(jsonPath);                       // his current frames: sizes, feet line, pixel size
    const sit = sheet.bounds[sheet.anims.sit.row][3];
    const p = {
      sheet: 'data:image/png;base64,' + fs.readFileSync(path.join(path.dirname(jsonPath), root.image)).toString('base64'),
      art: 'data:image/webp;base64,' + fs.readFileSync(path.join(ROOT, coat.art)).toString('base64'),
      frameW: root.frameWidth, frameH: root.frameHeight, baseRows, footY: sheet.footY, refH: sit.h, pixelBlock: sheet.pixelBlock,
    };
    const r = await w.webContents.executeJavaScript(`(${build.toString()})(${JSON.stringify(p)})`);
    fs.writeFileSync(path.join(path.dirname(jsonPath), root.image), Buffer.from(r.png.split(',')[1], 'base64'));
    NEW.forEach(([name, durationsMs, playback], i) => { root.animations[name] = { row: baseRows + i, durationsMs, playback }; });
    root.toyBall = { toyA: r.balls.slice(0, 4), toyB: r.balls.slice(4, 8) };
    fs.writeFileSync(jsonPath, JSON.stringify(root, null, 2) + '\n');
    console.log(`${coat.json}: added ${newNames.join(', ')} (rows ${baseRows}-${baseRows + 3}), scale ${r.scale}, pixel size ${p.pixelBlock}, ball ${JSON.stringify(root.toyBall)}`);
  }
  const yarnArt = path.join(ROOT, 'art', 'yarn.webp');
  if (fs.existsSync(yarnArt)) {
    const png = await w.webContents.executeJavaScript(`(${buildYarn.toString()})(${JSON.stringify({ art: 'data:image/webp;base64,' + fs.readFileSync(yarnArt).toString('base64'), frame: YARN_FRAME, d: YARN_D })})`);
    fs.writeFileSync(path.join(ROOT, 'sprites', 'yarn.png'), Buffer.from(png.split(',')[1], 'base64'));
    console.log(`sprites/yarn.png: 4 views, ${YARN_FRAME}px each, ball ${YARN_D}px across`);
  }
  app.exit(0);
});
