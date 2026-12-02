'use strict';
// Theo's meow, made from scratch (no sound files), the way a cat makes one:
//
//  · the voice: vocal folds buzzing at a high pitch (about 560 Hz), so its harmonics are far apart;
//    the pitch rises as he opens up ("mi-") and falls away at the end ("-ow"), with the tiny random
//    wobbles of a real voice
//  · the mouth and throat: a cat's are about 7–8 cm long, much shorter than ours, so their
//    resonances sit higher than a person's. Each harmonic is made louder or quieter by those
//    resonances, which move as the mouth opens from a closed "m", to a wide "iaa", to a rounded "ow"
//  · a little breath, strongest while the mouth is open
//
// The sound is computed sample by sample, harmonic by harmonic (additive synthesis), into a plain
// array of samples. It runs in Theo's overlay window and in Node (for the tests).

(function (root) {
  const TAU = Math.PI * 2;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const smooth = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
  // a value that follows points [u, value] (u from 0 to 1), easing between them
  function path(points, u) {
    if (u <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [u1, v1] = points[i];
      if (u <= u1) { const [u0, v0] = points[i - 1]; return v0 + (v1 - v0) * smooth((u - u0) / (u1 - u0)); }
    }
    return points[points.length - 1][1];
  }
  // a small seeded random generator, so a meow can be repeated exactly (tests) or varied (Theo)
  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967296) * 2 - 1; };
  }

  /**
   * @param {number} sampleRate
   * @param {object} [o]
   * @param {number} [o.pitch=1]   1 = Theo's usual voice; higher is younger/happier, lower is sleepier
   * @param {number} [o.len=0.85]  seconds
   * @param {number} [o.seed]      the same seed gives the same meow; leave out for a fresh one
   * @param {boolean} [o.chirp]    a short, rising "mrrp?" instead of a full meow
   * @returns {Float32Array} samples between -1 and 1
   */
  function render(sampleRate, o = {}) {
    const rand = rng(o.seed != null ? o.seed : Math.floor(Math.random() * 1e9));
    const pitch = o.pitch || 1;
    const len = (o.len || 0.85) * (o.seed != null ? 1 : 1 + 0.06 * rand());
    const n = Math.floor(sampleRate * len);
    const out = new Float32Array(n);
    const f0Base = 560 * pitch * (1 + 0.03 * rand());

    // how the meow unfolds, u = 0 (start) .. 1 (end)
    const pitchShape = o.chirp
      ? [[0, 0.78], [0.25, 0.9], [0.75, 1.18], [1, 1.28]]                        // "mrrp?" rises
      : [[0, 0.8], [0.12, 0.95], [0.38, 1.24], [0.62, 1.16], [0.88, 0.92], [1, 0.82]];
    const openShape = o.chirp
      ? [[0, 0], [0.3, 0.55], [0.8, 0.75], [1, 0.4]]
      : [[0, 0], [0.1, 0.08], [0.32, 1], [0.6, 0.92], [0.85, 0.35], [1, 0.1]];   // m .. iaa .. ow
    const loudShape = o.chirp
      ? [[0, 0], [0.12, 0.75], [0.7, 1], [1, 0]]
      : [[0, 0], [0.07, 0.45], [0.3, 1], [0.62, 0.95], [0.88, 0.45], [1, 0]];
    const frontShape = [[0, 1], [0.3, 0.75], [0.7, 0.3], [1, 0]];               // "ee" .. "ah" .. "oo"

    // resonances of a cat-sized mouth and throat
    const k = Math.pow(pitch, 0.35);    // a younger (higher) cat is smaller: everything a bit higher
    const BW = [130, 200, 280, 380];

    let phase = 0, jitter = 0, shimmer = 0, hp = 0, lastNoise = 0;
    const H = 40;                         // the most harmonics we'll ever use
    const ph = new Float64Array(H + 1);
    let gains = new Float64Array(H + 1);
    const STEP = 32;                      // recompute the mouth every 32 samples (smooth enough)

    for (let i = 0; i < n; i++) {
      const t = i / sampleRate, u = i / n;
      if (i % STEP === 0) {
        jitter = jitter * 0.82 + rand() * 0.004;      // a real voice is never perfectly steady
        shimmer = shimmer * 0.8 + rand() * 0.03;
      }
      const vib = 0.008 * Math.sin(TAU * 5.8 * t);
      const f0 = f0Base * path(pitchShape, u) * (1 + jitter + vib);
      const open = path(openShape, u), loud = path(loudShape, u) * (1 + shimmer), front = path(frontShape, u);

      if (i % STEP === 0) {
        // where the resonances are now
        const F1 = (520 + 1050 * open) * k;                          // opens: 520 -> 1570 Hz
        const F2 = (1650 + 1250 * front + 250 * open) * k;           // "ee" high, "oo" low
        const F3 = (3900 + 500 * open) * k;
        const F4 = 5600 * k;
        const F = [F1, F2, F3, F4];
        // softer sounds are duller: the voice loses its upper harmonics when quiet or closed
        const tilt = 1.05 + 0.9 * (1 - clamp(loud, 0, 1)) + 0.5 * (1 - open);
        const nyq = sampleRate / 2;
        gains = new Float64Array(H + 1);
        for (let h = 1; h <= H; h++) {
          const f = h * f0;
          if (f > nyq * 0.92) break;
          let g = Math.pow(h, -tilt);                 // the buzz: each harmonic quieter than the last
          for (let r = 0; r < 4; r++) {               // the mouth: boosted near each resonance
            const Fr = F[r], B = BW[r] * (r === 0 ? 1 + 0.6 * (1 - open) : 1);
            g *= (Fr * Fr) / Math.sqrt((Fr * Fr - f * f) ** 2 + (B * f) ** 2);
          }
          if (open < 0.25) g *= f < 400 ? 1.6 : 1 - 0.6 * (0.25 - open) / 0.25;   // the closed "m": hummy, muffled
          gains[h] = g;
        }
      }

      phase += f0 / sampleRate;
      let s = 0;
      for (let h = 1; h <= H; h++) {
        if (!gains[h]) break;
        ph[h] += (h * f0) / sampleRate;
        if (ph[h] > 1) ph[h] -= 1;
        s += gains[h] * Math.sin(TAU * ph[h]);
      }
      // breath: a soft hiss, brighter when the mouth is open
      const white = rand();
      hp = 0.9 * (hp + white - lastNoise); lastNoise = white;
      s = s * 0.16 + hp * 0.035 * open;
      // a slightly rough start, like a real "mrr-"
      const rough = u < 0.18 ? 1 - 0.35 * (0.18 - u) / 0.18 * (0.5 + 0.5 * Math.sin(TAU * f0 * 0.5 * t)) : 1;
      out[i] = s * clamp(loud, 0, 1.2) * rough;
    }

    // tidy up: no clicks at the ends, and a comfortable level
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
    const fade = Math.floor(sampleRate * 0.008);
    for (let i = 0; i < n; i++) {
      let g = peak ? 0.8 / peak : 0;
      if (i < fade) g *= i / fade;
      if (i > n - fade) g *= (n - i) / fade;
      out[i] *= g;
    }
    return out;
  }

  // What Theo says when: one meow for a reminder; "mrrp? meow!" when focus time is up (happy:
  // break time); one shorter, lower meow when the break is over.
  const PATTERNS = {
    reminder: [{ at: 0, pitch: 1, len: 0.85 }],
    focus: [{ at: 0, pitch: 1.08, len: 0.32, chirp: true }, { at: 0.4, pitch: 1.12, len: 0.8 }],
    break: [{ at: 0, pitch: 0.9, len: 0.62 }],
  };

  const api = { render, PATTERNS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TheoMeow = api;
})(typeof window !== 'undefined' ? window : globalThis);
