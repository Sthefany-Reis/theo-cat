'use strict';
// Loads a sprite-sheet JSON + PNG and measures it: opaque bounds per frame, feet baseline,
// and whether it's pixel art (drawn in uniform n x n blocks).

const fs = require('fs');
const path = require('path');
const { nativeImage } = require('electron');

function isSheetJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).animations != null; } catch (e) { return false; }
}

// Every sheet JSON in the given folders becomes a "coat".
function findSheets(dirs) {
  const out = [];
  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).sort((a, b) => a.localeCompare(b))) {
      const full = path.join(dir, f);
      if (f.toLowerCase().endsWith('.json') && isSheetJson(full)) out.push(full);
    }
  }
  return out;
}

function coatName(jsonPath) {
  return path.basename(jsonPath, path.extname(jsonPath)).replace(/[-_]+/g, ' ');
}

function loadSheet(jsonPath) {
  const root = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const dir = path.dirname(jsonPath);

  // The json may name a png that was renamed: fall back to <json name>.png, then any png in the folder.
  let img = root.image ? path.join(dir, root.image) : null;
  if (!img || !fs.existsSync(img)) img = jsonPath.replace(/\.json$/i, '.png');
  if (!fs.existsSync(img)) {
    const png = fs.readdirSync(dir).find(f => f.toLowerCase().endsWith('.png'));
    if (!png) throw new Error('No PNG found next to ' + jsonPath);
    img = path.join(dir, png);
  }

  const buf = fs.readFileSync(img);
  const image = nativeImage.createFromBuffer(buf);
  const { width, height } = image.getSize();
  const px = image.toBitmap(); // 4 bytes per pixel, alpha is byte 3 on every platform

  const s = {
    path: jsonPath,
    name: coatName(jsonPath),
    frameW: root.frameWidth,
    frameH: root.frameHeight,
    columns: root.columns,
    rows: Math.floor(height / root.frameHeight),
    width, height,
    anims: {},
    dataUrl: 'data:image/png;base64,' + buf.toString('base64'),
    image,
  };
  for (const [name, a] of Object.entries(root.animations)) {
    s.anims[name] = {
      name,
      row: a.row,
      durations: a.durationsMs.map(d => Math.max(1, d | 0)),
      loop: a.playback === 'loop',
    };
  }

  // where the drawn yarn ball is in each "play with the toy" frame: [dx from centre, dy from feet, radius]
  s.toyBall = root.toyBall || null;
  measureBounds(s, px, width);
  detectPixelArt(s, px, width);
  return s;
}

function measureBounds(s, px, width) {
  s.bounds = [];
  for (let r = 0; r < s.rows; r++) {
    s.bounds.push([]);
    for (let c = 0; c < s.columns; c++) {
      let x0 = s.frameW, y0 = s.frameH, x1 = -1, y1 = -1;
      for (let y = 0; y < s.frameH; y++) {
        const rowOff = ((r * s.frameH + y) * width + c * s.frameW) * 4;
        for (let x = 0; x < s.frameW; x++) {
          if (px[rowOff + x * 4 + 3] > 40) {
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
      }
      s.bounds[r].push(x1 < 0 ? { x: 0, y: 0, w: s.frameW, h: s.frameH }
                              : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
    }
  }
  // Feet baseline = lowest opaque row of the standing (idle) frames.
  const idleRow = s.anims.idle ? s.anims.idle.row : 0;
  s.footY = 0; s.headY = s.frameH;
  for (let c = 0; c < s.columns; c++) {
    const b = s.bounds[idleRow][c];
    s.footY = Math.max(s.footY, b.y + b.h);
    s.headY = Math.min(s.headY, b.y);       // top of his head when standing
  }
  if (!s.footY) s.footY = s.frameH;
  if (s.headY >= s.footY) s.headY = 0;
}

// Is the art made of uniform n x n blocks? Test a few frames for every block size and grid offset.
function detectPixelArt(s, px, width) {
  s.pixelBlock = 1;
  const probes = [[0, 0], [1, 1], [3, 3], [4, 0]].filter(([r, c]) => r < s.rows && c < s.columns);
  for (let n = 6; n >= 2; n--) {
    for (let oy = 0; oy < n; oy++) {
      for (let ox = 0; ox < n; ox++) {
        let same = 0, total = 0;
        for (const [r, c] of probes) {
          const bx = c * s.frameW, by = r * s.frameH;
          for (let y = 0; y < s.frameH; y++) {
            for (let x = 0; x < s.frameW; x++) {
              const i = ((by + y) * width + bx + x) * 4;
              if (px[i + 3] < 128) continue;
              const cx = x - (((x - ox) % n) + n) % n, cy = y - (((y - oy) % n) + n) % n;
              const j = ((by + cy) * width + bx + cx) * 4;
              total++;
              if (Math.abs(px[i] - px[j]) < 10 && Math.abs(px[i + 1] - px[j + 1]) < 10 &&
                  Math.abs(px[i + 2] - px[j + 2]) < 10) same++;
            }
          }
        }
        if (total && same / total > 0.92) { s.pixelBlock = n; return; }
      }
    }
  }
}

// What the renderer needs (no nativeImage, no big pixel buffers).
function sheetForRenderer(s) {
  return { frameW: s.frameW, frameH: s.frameH, pixelBlock: s.pixelBlock, dataUrl: s.dataUrl };
}

// Small square crop around the cat's face in the first idle frame (tray icon / menu).
function faceIcon(s, size) {
  const row = s.anims.idle ? s.anims.idle.row : 0;
  const b = s.bounds[row][0];
  const side = Math.round(s.frameW * 0.42);
  const rect = {
    x: Math.max(0, b.x + b.w - side),
    y: row * s.frameH + Math.max(0, b.y - 4),
    width: side, height: side,
  };
  return s.image.crop(rect).resize({ width: size, height: size, quality: 'best' });
}

module.exports = { findSheets, loadSheet, sheetForRenderer, faceIcon, coatName };
