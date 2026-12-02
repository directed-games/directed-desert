// WebGPU device, cached compute pipelines, fast/physics bake execution, and readback.
import { FFT_WGSL, FIELD_WGSL, SKEW_WGSL, AVAL_WGSL, PHYS1_WGSL, PHYS2_WGSL } from './shaders.js';

let dev0 = null;
const cache = new WeakMap();

export async function getDevice(injected) {
  if (injected) return injected;
  if (dev0) return dev0;
  const a = await globalThis.navigator?.gpu?.requestAdapter();
  if (!a) throw new Error('WebGPU unavailable');
  dev0 = await a.requestDevice();
  dev0.lost.then(() => { dev0 = null; });
  return dev0;
}

function writeSlots(dev, buf, slots, uc = 2) {
  const ab = new ArrayBuffer(slots.length * 256), u = new Uint32Array(ab), f = new Float32Array(ab);
  slots.forEach((vals, s) => vals.forEach((v, i) => (i < uc ? (u[s * 64 + i] = v) : (f[s * 64 + i] = v))));
  dev.queue.writeBuffer(buf, 0, ab);
}

function getCtx(dev) {
  let c = cache.get(dev);
  if (c) return c;
  const U = GPUBufferUsage;
  const mkL = (s) => dev.createBindGroupLayout({
    entries: [...s].map((ch, i) => ({
      binding: i, visibility: GPUShaderStage.COMPUTE,
      buffer: ch === 'U' ? { type: 'uniform', hasDynamicOffset: true }
        : { type: ch === 'r' ? 'read-only-storage' : 'storage' },
    })),
  });
  const mkP = (code, l, ns) => {
    const module = dev.createShaderModule({ code }), layout = dev.createPipelineLayout({ bindGroupLayouts: [l] });
    return ns.map((e) => dev.createComputePipeline({ layout, compute: { module, entryPoint: e } }));
  };
  const mkG = (l, bs, us) => dev.createBindGroup({
    layout: l, entries: bs.map((buffer, i) => ({ binding: i, resource: i === 0 && us ? { buffer, size: us } : { buffer } })),
  });

  const L = ['Us', 'Urssrrs', 'Urrsrrr', 'Usrsssrs', 'Usrrrsss'].map(mkL);
  const P = [
    ...mkP(FFT_WGSL, L[0], ['main']),
    ...mkP(FIELD_WGSL, L[1], ['red', 'seedInit']),
    ...mkP(SKEW_WGSL, L[2], ['main']),
    ...mkP(AVAL_WGSL, L[3], ['passA', 'passB', 'masks']),
    ...mkP(PHYS1_WGSL, L[1], ['packH', 'shear', 'shadow', 'qsatPass']),
    ...mkP(PHYS2_WGSL, L[4], ['relax', 'mkFlux', 'mkLim', 'applyDiv']),
    ...mkP(AVAL_WGSL, L[3], ['smA', 'smB']),
  ];
  const dum = dev.createBuffer({ size: 4, usage: U.STORAGE | U.COPY_DST }), fp = new Map();
  const fftBg = (N, buf) => {
    let u = fp.get(N);
    if (!u) {
      const lg = Math.round(Math.log2(N));
      u = dev.createBuffer({ size: 1024, usage: U.UNIFORM | U.COPY_DST });
      writeSlots(dev, u, [[N, lg, 0, -1], [N, lg, 1, -1], [N, lg, 0, 1], [N, lg, 1, 1]], 3);
      fp.set(N, u);
    }
    return mkG(L[0], [u, buf], 16);
  };
  const go = (p, pi, bg, x, y = 1, off = 0) => {
    p.setPipeline(P[pi]);
    p.setBindGroup(0, bg, [off]);
    p.dispatchWorkgroups(x, y, 1);
  };
  const fft = (p, bg, N, inv) => { const b = inv ? 512 : 0; go(p, 0, bg, N, 1, b); go(p, 0, bg, N, 1, b + 256); };
  const rb = async (specs) => {
    const st = specs.map(([, n]) => dev.createBuffer({ size: n, usage: U.COPY_DST | U.MAP_READ }));
    const enc = dev.createCommandEncoder();
    specs.forEach(([b, n], i) => enc.copyBufferToBuffer(b, 0, st[i], 0, n));
    dev.queue.submit([enc.finish()]);
    await Promise.all(st.map((s) => s.mapAsync(GPUMapMode.READ)));
    return st.map((s, i) => { const r = s.getMappedRange().slice(0); s.unmap(); s.destroy(); return new (specs[i][2] || Float32Array)(r); });
  };
  c = { L, dum, mkG, go, fft, fftBg, rb };
  cache.set(dev, c);
  return c;
}

export async function runFft2d(device, data, N, inv = false) {
  const dev = await getDevice(device), c = getCtx(dev), U = GPUBufferUsage, n = data.byteLength;
  const b = dev.createBuffer({ size: n, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC });
  dev.queue.writeBuffer(b, 0, data);
  const enc = dev.createCommandEncoder(), p = enc.beginComputePass();
  c.fft(p, c.fftBg(N, b), N, inv); p.end(); dev.queue.submit([enc.finish()]);
  const [out] = await c.rb([[b, n]]); b.destroy(); return out;
}

export async function runGpuBake(device, spec, o, wx, wz, ls, ws) {
  const dev = await getDevice(device), c = getCtx(dev), U = GPUBufferUsage;
  const SRW = U.STORAGE | U.COPY_DST | U.COPY_SRC, SRO = U.STORAGE | U.COPY_DST, UNI = U.UNIFORM | U.COPY_DST;
  const { L, mkG, go, fft, fftBg, rb } = c;
  const N = o.N, cell = o.cellSize, cnt = N * N, fb = cnt * 4, wg = N >> 4;
  const fin = Number.isFinite(o.sandDepth), D = Math.PI / 180;
  const fl = (o.supplyMask ? 1 : 0) | (o.flatMask ? 2 : 0) | (fin ? 4 : 0) | (o.stabilityMask ? 16 : 0) | (o.shadow === false ? 32 : 0);
  const rep = Math.tan(o.repose * D), rel = Math.tan(o.relax * D), slp = Math.tan((o.repose - 4) * D), sep = Math.tan(o.separation * D);
  const own = [];
  const mk = (sz, us = U.STORAGE) => { const b = dev.createBuffer({ size: sz, usage: us }); own.push(b); return b; };
  const opt = (a) => { if (!a) return c.dum; const b = mk(fb, SRO); dev.queue.writeBuffer(b, 0, a); return b; };
  const run = (fn) => { const enc = dev.createCommandEncoder(), p = enc.beginComputePass(); fn(p, enc); p.end(); dev.queue.submit([enc.finish()]); };

  const cpx = mk(cnt * 8, SRW), h = mk(fb, SRW), bed = mk(fb, SRW);
  const o0 = mk(cnt * 16), o1 = mk(cnt * 16), rd = mk(N * 8), st = mk(4, SRW), msk = mk(fb, SRW);
  const sup = opt(o.supplyMask), flt = opt(o.flatMask);
  if (o.bedrock) dev.queue.writeBuffer(bed, 0, o.bedrock);
  const fBg = fftBg(N, cpx), fU = mk(1536, UNI), tr = (o.amplitude * o.wavelength) / (2 * Math.SQRT2), sd = fin ? o.sandDepth : 0;
  writeSlots(dev, fU, [[fl, tr, sd, o.flatHeight], [fl | 64, cell, wx, wz], [fl | 128, cell, wx, wz]].flatMap(([a, ...r]) => [[N, a, ...r], [N, a | 256, ...r]]));
  const fldBg = mkG(L[1], [fU, cpx, h, bed, sup, flt, rd], 32);
  const red = (p, s) => { go(p, 1, fldBg, N, 1, s * 512); go(p, 1, fldBg, 1, 1, s * 512 + 256); };

  if (o.initialHeight) {
    dev.queue.writeBuffer(h, 0, o.initialHeight);
  } else {
    dev.queue.writeBuffer(cpx, 0, spec);
    const enc = dev.createCommandEncoder(), p = enc.beginComputePass();
    fft(p, fBg, N, true); red(p, 0); go(p, 2, fldBg, wg, wg);
    if (o.mode === 'fast') {
      const h0 = mk(fb, SRW), hT = mk(fb, SRW), sU = mk(256, UNI);
      writeSlots(dev, sU, [[N, fl, cell, o.skew, wx, wz]]);
      red(p, 1); p.end();
      enc.copyBufferToBuffer(h, 0, h0, 0, fb);
      const p2 = enc.beginComputePass();
      for (const [a, b] of [[h0, h], [h, hT], [hT, h]]) go(p2, 3, mkG(L[2], [sU, h0, a, b, bed, flt, rd], 32), wg, wg);
      p2.end();
    } else p.end();
    dev.queue.submit([enc.finish()]);
  }

  const aU = mk(512, UNI);
  writeSlots(dev, aU, [0, 8].map((b) => [N, fl | b, cell, rep, rel, wx, wz, slp]));
  const aBg = mkG(L[3], [aU, h, bed, o0, o1, st, flt, msk], 32);
  const av = (p, k) => { for (let i = 0; i < k; i++) { go(p, 4, aBg, wg, wg); go(p, 5, aBg, wg, wg); } };

  if (o.mode === 'physics' && o.steps > 0) {
    const stb = opt(o.stabilityMask), qs = mk(cnt * 16), qA = mk(fb), qB = mk(fb), fC = mk(cnt * 8), fP = mk(cnt * 8);
    const dk = (2 * Math.PI) / (N * cell), kc = Math.min(0.5 * Math.PI / cell, 1.8 / ls);
    const al = cell / ls, c0 = al <= 1.5 ? (1 - 0.5 * al) / (1 + 0.5 * al) : 1 / (1 + al);
    const c1 = al <= 1.5 ? (0.5 * al) / (1 + 0.5 * al) : al / (2 * (1 + al));
    const K = Math.max(2, Math.ceil((4 * ls) / cell)), dtS = (ls * ls * o.dt) / cell, sc = 0.1 * o.slopeCoupling;

    const p1U = mk(ws.length * 256, UNI);
    writeSlots(dev, p1U, ws.map(([x, z]) => [N, fl, cell, dk, o.A, o.B, kc, x, z, sep, o.threshold, o.lateralShear ? 1 : 0]));
    const p2U = mk(512, UNI);
    writeSlots(dev, p2U, [0, 1].map((ab) => [N, fl, cell, c0, c1, sc, dtS, ab]));
    const p1Bg = mkG(L[1], [p1U, h, cpx, qs, stb, flt, rd], 48);
    const p2Bg = [mkG(L[4], [p2U, h, bed, qs, qA, qB, fC, fP], 32), mkG(L[4], [p2U, h, bed, qs, qB, qA, fC, fP], 32)];

    let qi = 0, wi = 0, wStep = 0;
    for (let s0 = 0; s0 < o.steps; s0 += 16) {
      const s1 = Math.min(o.steps, s0 + 16);
      run((p) => {
        for (let s = s0; s < s1; s++) {
          const wo = wi * 256;
          if (o.shadow !== false && wStep % (o.shadowEvery ?? 2) === 0) { red(p, 2); go(p, 9, p1Bg, wg, wg, wo); }
          go(p, 7, p1Bg, wg, wg, wo); fft(p, fBg, N, false);
          go(p, 8, p1Bg, wg, wg, wo); fft(p, fBg, N, true);
          go(p, 10, p1Bg, wg, wg, wo);
          for (let k = 0, sw = wStep === 0 ? K * 2 : K; k < sw; k++) { go(p, 11, p2Bg[qi], wg, wg); qi ^= 1; }
          const cur = p2Bg[qi], po = wStep === 0 ? 0 : 256;
          go(p, 12, cur, wg, wg, po); go(p, 13, cur, wg, wg, po); go(p, 14, cur, wg, wg, po);
          if (o.avalanche !== false) av(p, 2);
          if (++wStep >= ws[wi][2]) { wStep = 0; wi = (wi + 1) % ws.length; }
        }
      });
    }
  }

  let avalIters = 0;
  if (o.mode !== 'seed' && o.avalanche !== false) {
    const batch = o.mode === 'physics' ? 16 : 24, lim = rep + 0.01;
    for (let b = 0; b < 10; b++) {
      const enc = dev.createCommandEncoder(), p = enc.beginComputePass();
      av(p, batch); p.end(); enc.clearBuffer(st, 0, 4);
      const p2 = enc.beginComputePass(); go(p2, 4, aBg, wg, wg, 256); p2.end();
      dev.queue.submit([enc.finish()]);
      avalIters += batch;
      const [v] = await rb([[st, 4]]);
      if (v[0] <= lim) break;
    }
  }

  // Optional finish: o.smooth conservative diffusion steps (each pair of sand cells exchanges 0.2 of its height
  // difference). The avalanche leaves a brink that crosses the grid diagonally as a staircase of cell-sized
  // steps; about ten steps (a 2-cell Gaussian) round it off. Planes, and so slip faces, are unchanged.
  if (o.smooth) run((p) => { for (let i = 0; i < o.smooth; i++) { go(p, 15, aBg, wg, wg); go(p, 16, aBg, wg, wg); } });
  run((p) => go(p, 6, aBg, wg, wg));
  const [height, bedrock, masks] = await rb([[h, fb], [bed, fb], [msk, fb, Uint8Array]]);
  for (const b of own) b.destroy();
  return { height, bedrock, masks, avalIters };
}
