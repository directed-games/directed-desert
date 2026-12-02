// Public API, presets, spectral seed, noise/patch masks, caching, evolution, and bake orchestration.
import { createRng } from './rng.js';
import { getDevice, runGpuBake } from './gpu.js';
import { analyzeSpectrum } from './analyze.js';

export { analyzeSpectrum } from './analyze.js';
export { createRng } from './rng.js';

export const VERSION = '0.2.0';
const PI = Math.PI, TAU = PI * 2, DEG = PI / 180;
const smooth = (t) => t * t * (3 - 2 * t);

export const DEFAULTS = {
  seed: 1, N: 512, cellSize: 1, mode: 'physics', wavelength: 40, amplitude: 0.06,
  winds: [{ dir: 0, weight: 1 }], windCycle: 16, sandDepth: Infinity,
  supplyMask: null, stabilityMask: null, flatMask: null, flatHeight: 0,
  steps: 400, A: 3, B: 1.5, threshold: 0.5, repose: 34, relax: 33, separation: 14,
  slopeCoupling: 1, lateralShear: true, skew: 0.8, dt: 0.065, smooth: 0,
};

export const PRESETS = {
  transverse: { winds: [{ dir: 70, weight: 1 }], steps: 2400 },
  barchan: { sandDepth: 1.05, steps: 300, angularPower: 4, supplyNoise: [3, 0.25, 1.4] },
  linear: { winds: [{ dir: 0, weight: 1 }, { dir: 120, weight: 0.8 }], sandDepth: 3 },
  star: { winds: [0, 90, 180, 270].map((dir, i) => ({ dir, weight: 1 - i * 0.05 })), windCycle: 32, steps: 480, angularPower: 1.5 },
};

export function makeNoiseMask(N, seed = 1, f = 4, min = 0.45, max = 1.35) {
  const g = Float32Array.from({ length: f * f }, createRng((seed ^ 0x517cc1b7) >>> 0)), out = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0, y = (j / N) * f, y0 = y | 0, y1 = (y0 + 1) % f, fy = smooth(y - y0); i < N; i++) {
    const x = (i / N) * f, x0 = x | 0, x1 = (x0 + 1) % f, fx = smooth(x - x0);
    const a = g[y0 * f + x0] + (g[y0 * f + x1] - g[y0 * f + x0]) * fx;
    out[j * N + i] = min + (a + (g[y1 * f + x0] + (g[y1 * f + x1] - g[y1 * f + x0]) * fx - a) * fy) * (max - min);
  }
  return out;
}

export function makePatchMask(N, b = 0.12) {
  const out = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0, vz = Math.min(j, N - 1 - j) / N; i < N; i++) {
    out[j * N + i] = smooth(Math.max(0, Math.min(1, 1 - Math.min(vz, Math.min(i, N - 1 - i) / N) / b)));
  }
  return out;
}

export function deriveLsat(wl, A = 3, B = 1.5) {
  let x = 0.3, rhs = (2 * B) / A;
  for (let i = 0; i < 8; i++) x -= (x * x * x + 3 * x - rhs) / (3 * x * x + 3);
  return (x * wl) / TAU;
}

export function bedformNormalAngle(winds) {
  if (!winds?.length) return 90;
  if (winds.length === 1) return ((winds[0].dir + 90) % 180 + 180) % 180;
  let best = 0, bestS = -1;
  for (let a = 0; a < 180; a++) {
    let s = 0, ar = a * DEG;
    for (const w of winds) s += (w.weight ?? 1) * Math.abs(Math.sin(w.dir * DEG - ar));
    if (s > bestS) { bestS = s; best = a; }
  }
  return best;
}

function buildSeed(o) {
  const { N, cellSize, wavelength, winds, seed, angularPower: ap = 8 } = o;
  const rng = createRng(seed), phi0 = ((bedformNormalAngle(winds) + 90) % 180) * DEG;
  const c0 = Math.cos(phi0), s0 = Math.sin(phi0), k0 = TAU / wavelength;
  const inv2s2 = 1 / (2 * (0.25 * k0) ** 2), dk = TAU / (N * cellSize), hf = N >> 1;
  const sp = new Float32Array(2 * N * N);
  for (let v = 0; v < N; v++) for (let u = 0, vp = (N - v) % N, kz = (v <= hf ? v : v - N) * dk; u < N; u++) {
    const up = (N - u) % N;
    if (v > vp || (v === vp && u > up) || (u === 0 && v === 0)) continue;
    const kx = (u <= hf ? u : u - N) * dk, k = Math.hypot(kx, kz), e = (k - k0) ** 2 * inv2s2;
    if (e > 20) continue;
    const amp = Math.sqrt(Math.exp(-e) * Math.abs((kx * c0 + kz * s0) / k) ** ap), idx = (v * N + u) * 2;
    if (u === up && v === vp) sp[idx] = rng() < 0.5 ? amp : -amp;
    else {
      const ph = rng() * TAU, re = amp * Math.cos(ph), im = amp * Math.sin(ph), ip = (vp * N + up) * 2;
      sp[idx] = re; sp[idx + 1] = im; sp[ip] = re; sp[ip + 1] = -im;
    }
  }
  return sp;
}

function hashKey(o) {
  let h1 = 2166136261, h2 = 1;
  const mix = (b) => { h1 = Math.imul(h1 ^ b, 16777619) >>> 0; h2 = ((h2 * 31) ^ b) >>> 0; };
  const s = JSON.stringify(o, (k, v) => {
    if (k === 'device' || k === 'cache') return 0;
    if (ArrayBuffer.isView(v)) {
      const u = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      for (let i = 0, st = Math.max(1, u.length >> 12); i < u.length; i += st) mix(u[i]);
      return u.length;
    }
    return v === Infinity ? 1e9 : v;
  });
  for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
  return `${VERSION}-${h1.toString(36)}${h2.toString(36)}`;
}

const idb = (m, fn) => (!globalThis.indexedDB ? Promise.resolve(null) : new Promise((res) => {
  const q = indexedDB.open('dd', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('b');
  q.onerror = () => res(null);
  q.onsuccess = () => {
    const db = q.result, r = fn(db.transaction('b', m).objectStore('b'));
    r.onsuccess = r.onerror = () => { db.close(); res(r.result ?? null); };
  };
}));

function wrapField(o, height, bedrock, masks, stats) {
  const N = o.N, cell = o.cellSize, origin = o.origin || [0, 0], [ox, oz] = origin, periodic = o.periodic !== false;
  const mk = N - 1, span = N * cell, inv = 1 / cell;
  const heightAt = (x, z) => {
    const lx = x - ox, lz = z - oz;
    if (!periodic && (lx < 0 || lz < 0 || lx >= span || lz >= span)) return null;
    let u = (lx * inv) % N; if (u < 0) u += N;
    let v = (lz * inv) % N; if (v < 0) v += N;
    const iu = u | 0, iv = v | 0, i0 = iu & mk, i1 = (i0 + 1) & mk, j0 = iv & mk, j1 = (j0 + 1) & mk;
    const fx = Math.fround(u - iu), fz = Math.fround(v - iv), r0 = j0 * N, r1 = j1 * N;
    const a = Math.fround(height[r0 + i0] + fx * (height[r0 + i1] - height[r0 + i0]));
    return Math.fround(a + fz * (Math.fround(height[r1 + i0] + fx * (height[r1 + i1] - height[r1 + i0])) - a));
  };
  const normalAt = (x, z) => {
    const hl = heightAt(x - cell, z), hr = heightAt(x + cell, z), hd = heightAt(x, z - cell), hu = heightAt(x, z + cell);
    if (hl === null || hr === null || hd === null || hu === null) return [0, 1, 0];
    const dx = (hr - hl) * 0.5 * inv, dz = (hu - hd) * 0.5 * inv, k = 1 / Math.hypot(dx, 1, dz);
    return [-dx * k, k, -dz * k];
  };
  const maskAt = (x, z) => {
    if (heightAt(x, z) === null) return null;
    const i = (Math.floor((x - ox) * inv + 0.5) & mk), j = (Math.floor((z - oz) * inv + 0.5) & mk), p = (j * N + i) * 4;
    const nx = masks[p] / 127.5 - 1, nz = masks[p + 1] / 127.5 - 1;
    return { nx, ny: Math.sqrt(Math.max(0, 1 - nx * nx - nz * nz)), nz, slip: masks[p + 2] / 255, ripple: masks[p + 3] / 255 };
  };
  const sampleChunk = (x0, z0, size, res) => {
    const out = new Float32Array(res * res), st = res > 1 ? size / (res - 1) : 0;
    for (let j = 0; j < res; j++) for (let i = 0, z = z0 + j * st, r = j * res; i < res; i++) out[r + i] = heightAt(x0 + i * st, z) ?? 0;
    return out;
  };
  return { N, cellSize: cell, origin, periodic, height, bedrock, masks, stats, options: o, heightAt, normalAt, maskAt, sampleChunk };
}

export async function bakeDunes(userOptions = {}) {
  const pr = userOptions.preset ? PRESETS[userOptions.preset] : null;
  if (userOptions.preset && !pr) throw new Error('Bad preset');
  const o = { ...DEFAULTS, ...pr, ...userOptions };
  if (!o.supplyMask && o.supplyNoise) o.supplyMask = makeNoiseMask(o.N, o.seed, ...o.supplyNoise);
  const { N, cellSize, wavelength, A, B, mode, winds, windCycle, cache } = o;
  if (N < 64 || N > 1024 || (N & (N - 1))) throw new Error('Bad N');
  const t0 = performance.now();
  const wl = winds?.length ? winds : [{ dir: 0, weight: 1 }];
  // Dunes coarsen as they mature (spacing grows with simulated time), so seed a shorter wavelength and let the
  // field coarsen up to the requested spacing. Empirical fit of final/seed spacing against dimensionless time
  // steps*dt; o.coarsen is the growth at the reference time 23.4 (0 disables the compensation).
  const cg = mode === 'physics' ? (o.coarsen ?? (wl.length > 1 ? 0.1 : 0.245)) * ((o.steps * o.dt) / 23.4) ** 0.82 : 0;
  const wlSeed = wavelength / (1 + cg);
  const lsat = deriveLsat(wlSeed, A, B), crestAngleDeg = bedformNormalAngle(wl);

  const key = cache ? hashKey(o) : null, fb = N * N * 4;
  let height, bedrock, masks, avalIters = 0, cached = false;
  const raw = key ? await (cache === true ? idb('readonly', (s) => s.get(key)) : cache.load(key)) : null;
  if (raw?.byteLength === fb * 3) {
    height = new Float32Array(raw.slice(0, fb));
    bedrock = new Float32Array(raw.slice(fb, fb * 2));
    masks = new Uint8Array(raw.slice(fb * 2));
    cached = true;
  } else {
    const device = await getDevice(o.device);
    if (mode === 'physics' && lsat < 0.9 * cellSize) console.warn('l_sat<0.9*cell');
    let sx = 0, sz = 0, maxW = 1e-6;
    const ws = wl.map((w) => {
      const r = w.dir * DEG, k = w.weight ?? 1, cx = Math.cos(r), cz = Math.sin(r);
      sx += cx * k; sz += cz * k; if (k > maxW) maxW = k;
      return [cx, cz, k];
    });
    ws.forEach((w) => { w[2] = wl.length === 1 ? (o.steps || 1) : Math.max(1, Math.round(windCycle * (w[2] / maxW))); });
    const l = Math.hypot(sx, sz), wx = l > 1e-6 ? sx / l : ws[0][0], wz = l > 1e-6 ? sz / l : ws[0][1];
    ({ height, bedrock, masks, avalIters } = await runGpuBake(device, o.initialHeight ? null : buildSeed({ ...o, wavelength: wlSeed }), o, wx, wz, lsat, ws));
    if (key) {
      const pk = new ArrayBuffer(fb * 3);
      [height, bedrock, masks].forEach((a, i) => new Uint8Array(pk, i * fb, fb).set(new Uint8Array(a.buffer, a.byteOffset, fb)));
      await (cache === true ? idb('readwrite', (s) => s.put(pk, key)) : cache.save(key, pk));
    }
  }
  return wrapField(o, height, bedrock, masks, { mode, bakeMs: performance.now() - t0, avalIters, lsat, crestAngleDeg, cached, key });
}

export const evolveDunes = (field, opts = {}) => bakeDunes({
  ...field.options, ...opts, mode: 'physics', initialHeight: field.height, bedrock: opts.bedrock ?? field.bedrock, cache: false,
});

export async function rebakeRegion(field, region, opts = {}) {
  const next = opts.reseed ? await bakeDunes({ ...field.options, ...opts, cache: false }) : await evolveDunes(field, opts);
  const { N, cellSize: c, origin: [ox, oz] } = field, r0 = region.radius, fe = region.feather ?? r0 * 0.25;
  const h = new Float32Array(field.height), b = new Float32Array(field.bedrock), m = new Uint8Array(field.masks);
  for (let j = 0; j < N; j++) for (let i = 0, dz = oz + j * c - region.z; i < N; i++) {
    const d = Math.hypot(ox + i * c - region.x, dz);
    if (d >= r0 + fe) continue;
    const w = d <= r0 ? 1 : smooth(1 - (d - r0) / fe), k = j * N + i;
    h[k] += (next.height[k] - h[k]) * w; b[k] += (next.bedrock[k] - b[k]) * w;
    for (let q = 0; q < 4; q++) m[k * 4 + q] += Math.round((next.masks[k * 4 + q] - m[k * 4 + q]) * w);
  }
  return wrapField(next.options, h, b, m, { ...next.stats, region });
}
