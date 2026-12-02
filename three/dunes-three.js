// Three.js WebGPU/TSL dune terrain adapter: 6-level 128x128 geometry clipmap, R32F textureLoad
// displacement, RGBA8 masks, fragment-only anti-aliased wind ripples, and exact CPU height queries.
import * as THREE from 'three/webgpu';
import {
  Fn, If, uniform, texture, textureLoad, ivec2, int, float, vec2, vec3, vec4,
  positionLocal, modelWorldMatrix, cameraViewMatrix,
  floor, mod, fract, abs, max, min, mix, clamp, smoothstep, dot, normalize, sqrt, cos,
  fwidth, dFdx, dFdy, varying, step, length, pow, Loop, screenCoordinate,
  positionWorld, cameraPosition, log2, exp2, sin, uv as uvNode,
} from 'three/tsl';

// Cheap procedural noise. The MaterialX Perlin nodes cost several times more per call, and the sand shader
// needs about twenty lookups per pixel. hash2: 0..1 per lattice cell (Hoskins hash12, no sin).
const hash2 = Fn(([p]) => {
  const a = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  a.addAssign(dot(a, a.yzx.add(33.33)));
  return fract(a.x.add(a.y).mul(a.z));
});
// vnoise: smooth value noise in -1..1.
const vnoise = Fn(([p]) => {
  const i = floor(p), f = fract(p);
  const u = f.mul(f).mul(f.mul(-2.0).add(3.0));
  const a = mix(hash2(i), hash2(i.add(vec2(1.0, 0.0))), u.x);
  const b = mix(hash2(i.add(vec2(0.0, 1.0))), hash2(i.add(vec2(1.0, 1.0))), u.x);
  return mix(a, b, u.y).mul(2.0).sub(1.0);
});
// World coordinates wrapped to a 64 m tile before scaling, so fine noise keeps float precision kilometres from
// the origin. Frequencies passed to fine() must be integers per metre for the tile to be seamless.
const fine = (xz, freq, seed) => vnoise(fract(xz.div(64.0)).mul(64.0 * freq).add(seed));
const fineCell = (xz, freq, seed) => hash2(floor(fract(xz.div(64.0)).mul(64.0 * freq)).add(seed));

// Scattered round stones: one per lattice cell with a random centre, radius and tone; a share of the cells
// (`empty`, a third by default) stays bare. Returns vec2(coverage 0..1, tone 0..1).
const stones = (xz, freq, seed, empty = 0.33) => {
  const p = fract(xz.div(64.0)).mul(64.0 * freq), i = floor(p), f = fract(p);
  const h1 = hash2(i.add(seed)), h2 = hash2(i.add(seed + 17.3)), h3 = hash2(i.add(seed + 41.7));
  const r = h3.mul(0.22).add(0.1);
  const d = length(f.sub(vec2(h1, h2).mul(0.4).add(0.3)));
  return vec2(float(1.0).sub(smoothstep(r.mul(0.75), r, d)).mul(step(empty, h3)), h2);
};

// Dried, cracked clay: Voronoi plates. Returns vec4(distance to the plate's edge, plate id 0..1, unit direction
// toward that edge). `p` is in plates (wrap world coordinates to the 64 m tile first, integer plate frequency).
const cracks = Fn(([p, seed]) => {
  const i = floor(p), f = fract(p);
  const d1 = float(9.0).toVar(), d2 = float(9.0).toVar(), id = float(0.0).toVar();
  const r1 = vec2(0.0).toVar(), r2 = vec2(1.0, 0.0).toVar();
  for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
    const c = i.add(vec2(x, y)).add(seed);
    const r = vec2(x, y).add(vec2(hash2(c), hash2(c.add(17.3))).mul(0.8).add(0.1)).sub(f);
    const d = dot(r, r), first = step(d, d1);
    r2.assign(mix(mix(r2, r, step(d, d2)), r1, first));
    d2.assign(min(d2, max(d1, d)));
    id.assign(mix(id, hash2(c.add(41.7)), first));
    r1.assign(mix(r1, r, first));
    d1.assign(min(d1, d));
  }
  const n = normalize(r2.sub(r1).add(vec2(1e-5, 0.0)));
  return vec4(dot(r1.add(r2).mul(0.5), n), id, n);
});

// Loose sand lying over the bare floor in sheets.
const driftAt = (xz) => smoothstep(0.05, 0.45, vnoise(xz.mul(0.07).add(21.3)).add(vnoise(xz.mul(0.45).add(2.9)).mul(0.35)));

// A dried clay pan, shared by the colour and the normal so they agree. Metre-wide plates (A) split by cracks
// of uneven width, each plate broken again by hairline cracks (B); edges are ragged; drift sand lies in the
// wide cracks and in loose sheets over the pan. Everything fades with distance into its average.
const clayPan = (xz, fw) => {
  const pq = fract(xz.div(64.0)).mul(64.0);
  const warp = vec2(fine(xz, 2, 3.3), fine(xz, 2, 8.8)).mul(0.2).add(vec2(fine(xz, 11, 1.9), fine(xz, 11, 7.1)).mul(0.035));
  const A = cracks(pq.add(warp), 2.0), B = cracks(pq.mul(4.0).add(warp.mul(4.0)), 31.0);
  const kA = float(1.0).sub(smoothstep(0.12, 0.5, fw)), kB = float(1.0).sub(smoothstep(0.12, 0.5, fw.mul(4.0)));
  // Crack half-width in plates: from a hairline to a hand's width, varying along the pan.
  // Edges crumble: the width wobbles at the scale of a few centimetres as well.
  const wA = max(vnoise(xz.mul(0.31).add(4.4)).mul(0.5).add(0.5).mul(0.05).add(0.012).add(fine(xz, 9, 2.6).mul(0.012).mul(kA)).add(fine(xz, 29, 7.9).mul(0.006).mul(kB)), 0.004);
  const wB = fine(xz, 1, 12.7).mul(0.5).add(0.5).mul(0.035).add(0.03);
  // Sand lying over the pan in sheets, and always in the bottom of the wide cracks.
  const drift = driftAt(xz);
  // Not every plate is broken again: the hairline cracks come and go across the pan.
  const pB = smoothstep(-0.3, 0.15, vnoise(xz.mul(0.55).add(8.1)));
  return { A, B, kA, kB: kB.mul(pB), wA, wB, drift };
};

// Old footprints as relief, not paint: each occupied lattice cell holds one shallow pit, returned as the slope
// it adds to the surface (xy) and its coverage (z). Lit from the side a pit shows a bright far wall and a dark
// near wall, which is what makes a trampled dune read as trampled from a distance. Pits follow winding trails
// (people and animals walk in lines) plus a thin scatter.
const dimples = (xz, freq, seed) => {
  const p = fract(xz.div(64.0)).mul(64.0 * freq), i = floor(p), f = fract(p);
  const h1 = hash2(i.add(seed)), h2 = hash2(i.add(seed + 17.3)), h3 = hash2(i.add(seed + 41.7));
  const r = h3.mul(0.13).add(0.15);
  const d = f.sub(vec2(h1, h2).mul(0.4).add(0.3)).mul(vec2(h2.mul(0.6).add(0.8), h1.mul(0.6).add(0.8)));
  const t = clamp(length(d).div(r), 0.0, 1.0);
  const wall = t.mul(float(1.0).sub(t)).mul(float(1.0).sub(t)).mul(6.75); // 0 at centre and rim, 1 a third of the way out
  const trail = float(1.0).sub(smoothstep(0.035, 0.085, abs(vnoise(xz.mul(0.017).add(seed + 71.0)))));
  const here = max(trail.mul(step(0.3, h3)), step(0.955, h1));
  return vec3(normalize(d.add(vec2(1e-5, 0.0))).mul(wall).mul(here), here.mul(float(1.0).sub(t)));
};

// Grain that stays grain at every distance. Fixed-frequency noise is only sand-like in a narrow band of
// distances: nearer it is blobs, farther it averages to nothing and the surface goes airbrushed. This picks
// the noise octave from the pixel footprint (`fw`, metres per pixel), so there is always texture about
// `px` pixels across, cross-fading between neighbouring octaves as the footprint grows. Returns -1..1.
const pixelGrain = (xz, fw, px, seed) => {
  const l = log2(max(fw.mul(px), 1e-5)), f0 = floor(l), k = fract(l);
  const s0 = exp2(f0.negate());
  return mix(vnoise(xz.mul(s0).add(seed)), vnoise(xz.mul(s0.mul(0.5)).add(seed + 19.7)), k);
};

const GRID = 128; // default quads per ring side; options.grid overrides (power of two)
const LEVELS = 6; // default ring count; options.levels overrides (each level doubles the view distance)

// Build a GRID x GRID quad grid in integer units [-GRID/2, GRID/2].
function buildGridGeo(GRID) {
  const HALF = GRID >> 1, hollow = false;
  const verts = [];
  const idx = [];
  const rowStride = GRID + 1;
  const map = new Int32Array(rowStride * rowStride).fill(-1);
  const inner = HALF >> 1; // 32

  const vert = (ix, iz) => {
    const k = (iz + HALF) * rowStride + (ix + HALF);
    let id = map[k];
    if (id < 0) {
      id = verts.length / 3;
      map[k] = id;
      verts.push(ix, 0, iz);
    }
    return id;
  };

  for (let iz = -HALF; iz < HALF; iz++) {
    for (let ix = -HALF; ix < HALF; ix++) {
      if (hollow && ix >= -inner && ix < inner && iz >= -inner && iz < inner) continue;
      const a = vert(ix, iz);
      const b = vert(ix + 1, iz);
      const c = vert(ix, iz + 1);
      const d = vert(ix + 1, iz + 1);
      // Split along (a-d) diagonal so odd-vertex morph toward (-oddX, -oddZ) never folds triangles.
      idx.push(a, c, d, a, d, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

function makeHeightTex(field) {
  const t = new THREE.DataTexture(field.height, field.N, field.N, THREE.RedFormat, THREE.FloatType);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

function makeMaskTex(field) {
  const t = new THREE.DataTexture(field.masks, field.N, field.N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  const wrap = field.periodic === false ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.wrapS = wrap;
  t.wrapT = wrap;
  t.generateMipmaps = false;
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

// Height gradient (dh/dx, dh/dz) as an RG16F texture: half floats are always filterable and mipmappable in
// WebGPU, so shading normals keep float precision (8-bit normals band on gentle dune slopes) and far rings
// read a prefiltered mip instead of aliasing.
function fillGrad(field, out) {
  const { N, height: h, cellSize: c } = field, m = N - 1, k = 0.5 / c, wrap = field.periodic !== false;
  const ix = (i) => (wrap ? i & m : Math.max(0, Math.min(m, i)));
  for (let j = 0, p = 0; j < N; j++) for (let i = 0, r = j * N, ru = ix(j + 1) * N, rd = ix(j - 1) * N; i < N; i++) {
    out[p++] = THREE.DataUtils.toHalfFloat((h[r + ix(i + 1)] - h[r + ix(i - 1)]) * k);
    out[p++] = THREE.DataUtils.toHalfFloat((h[ru + i] - h[rd + i]) * k);
  }
  return out;
}

function makeGradTex(field) {
  const t = new THREE.DataTexture(fillGrad(field, new Uint16Array(field.N * field.N * 2)), field.N, field.N, THREE.RGFormat, THREE.HalfFloatType);
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 16; // slopes seen edge-on keep their small-dune shading instead of averaging flat
  t.wrapS = t.wrapT = field.periodic === false ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

// Manual 4-tap bilinear f32 textureLoad (zero float32-filterable dependency, zero sampler slot).
function bilinearLoadNode(tex, N, cellU, origU, channel = 'x', periodic = true) {
  return Fn(([xz]) => {
    const nF = float(N);
    const rawU = xz.x.sub(origU.x).div(cellU);
    const rawV = xz.y.sub(origU.y).div(cellU);
    const u = periodic ? mod(rawU, nF) : clamp(rawU, 0.0, nF.sub(1.0001));
    const v = periodic ? mod(rawV, nF) : clamp(rawV, 0.0, nF.sub(1.0001));
    const iu = floor(u);
    const iv = floor(v);
    const fx = u.sub(iu);
    const fz = v.sub(iv);
    const mI = int(N - 1);
    const i0 = periodic ? int(iu).bitAnd(mI) : clamp(int(iu), int(0), mI);
    const i1 = periodic ? i0.add(1).bitAnd(mI) : min(i0.add(1), mI);
    const j0 = periodic ? int(iv).bitAnd(mI) : clamp(int(iv), int(0), mI);
    const j1 = periodic ? j0.add(1).bitAnd(mI) : min(j0.add(1), mI);
    const a = mix(textureLoad(tex, ivec2(i0, j0))[channel], textureLoad(tex, ivec2(i1, j0))[channel], fx);
    const b = mix(textureLoad(tex, ivec2(i0, j1))[channel], textureLoad(tex, ivec2(i1, j1))[channel], fx);
    return mix(a, b, fz);
  });
}

// Where the detail dunes are allowed, 0..1 per macro cell: the macro ripple mask (windward sand) eroded by five
// cells and blurred over two, so small dunes die away well before a macro brink or slip face instead of riding
// the crest as a row of teeth. Both steps are separable (rows, then columns). Kept as a Float32Array so the CPU
// and the shader read it with the same bilinear rule.
function fillDetailGain(field, out, er = 5) {
  const { N, masks: M } = field, m = N - 1, wrap = field.periodic !== false, tmp = new Float32Array(N * N);
  const ix = (i) => (wrap ? i & m : Math.max(0, Math.min(m, i)));
  const pass = (src, dst, r, vertical, fn, init, scale) => {
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      let v = init;
      for (let d = -r; d <= r; d++) v = fn(v, vertical ? src[ix(j + d) * N + i] : src[j * N + ix(i + d)]);
      dst[j * N + i] = v * scale;
    }
  };
  for (let k = 0; k < N * N; k++) out[k] = M[k * 4 + 3] / 255;
  pass(out, tmp, er, false, Math.min, 1, 1); pass(tmp, out, er, true, Math.min, 1, 1);
  const add = (a, b) => a + b;
  pass(out, tmp, 2, false, add, 0, 0.2); pass(tmp, out, 2, true, add, 0, 0.2);
  return out;
}

// Sand thickness over the floor under the dunes, in metres, capped at 1. The floor only ever shows where this
// runs out; a dune's flank is sand all the way through.
function fillBare(field, out) {
  const { N, height: H, bedrock: B } = field;
  for (let k = 0; k < N * N; k++) out[k] = B && Number.isFinite(B[k]) ? Math.min(1, Math.max(0, H[k] - B[k])) : 1;
  return out;
}

// CPU bilinear sample of a per-cell Float32Array, matching bilinearLoadNode and DuneField.heightAt.
function sampleCpu(arr, field, x, z) {
  const N = field.N, m = N - 1, inv = 1 / field.cellSize, wrap = field.periodic !== false;
  const ox = field.origin ? field.origin[0] : 0, oz = field.origin ? field.origin[1] : 0;
  let u = (x - ox) * inv, v = (z - oz) * inv;
  if (wrap) { u %= N; if (u < 0) u += N; v %= N; if (v < 0) v += N; } else { u = Math.max(0, Math.min(N - 1.0001, u)); v = Math.max(0, Math.min(N - 1.0001, v)); }
  const iu = u | 0, iv = v | 0;
  const i0 = wrap ? iu & m : iu, i1 = wrap ? (i0 + 1) & m : Math.min(i0 + 1, m), j0 = wrap ? iv & m : iv, j1 = wrap ? (j0 + 1) & m : Math.min(j0 + 1, m);
  const fx = Math.fround(u - iu), fz = Math.fround(v - iv);
  const a = Math.fround(arr[j0 * N + i0] + fx * (arr[j0 * N + i1] - arr[j0 * N + i0]));
  const b = Math.fround(arr[j1 * N + i0] + fx * (arr[j1 * N + i1] - arr[j1 * N + i0]));
  return Math.fround(a + fz * (b - a));
}

export function createDuneTerrain({ renderer, macro, detail = null, options = {} }) {
  void renderer;
  let curMacro = macro;
  let curDetail = detail;
  let morphTarget = null;
  const macroPeriodic = macro.periodic !== false;
  const opts = {
    baseCell: Math.min(detail ? detail.cellSize : macro.cellSize, 1),
    detailGain: 1,
    morphable: false,
    levels: LEVELS,
    grid: GRID,
    farShadow: true,
    shadowSoften: 0.0015,  // shadow edges widen by this fraction per metre from the eye (5x at 1 km)
    shadowFarDepth: 0.8, // how dark the most distant shadows stay, relative to near ones
    clayRelief: true, // clay plates as real geometry on rings with cells under 7 cm (needs a small baseCell)
    bounce: 0.06, // sunlight bounced off neighbouring sand into shadows, as a fraction of the sun's light
    detailErode: 5, // macro cells the small-dune layer is kept back from big-dune crests and slip faces
    detailMaps: null,
    floorMaps: null, // optional host-supplied scans for the bare floor, see below // optional host-supplied photo detail, see below
    sparkle: 1.5,
    trample: 0.12, // slope of the old-footprint pits along trails (0 = pristine sand)
    windDir: options.windDir ?? ((macro.stats?.crestAngleDeg ?? 90) - 90),
    rippleWavelength: 0.09,
    rippleStrength: 1,
    // sRGB hex, matched by eye to midday Erg Chebbi photos (Screenshot 2026-12-01 114639/114709/114913)
    // under lighting/directed.js with its default clear-desert look at hour 12.5.
    sandColor: 0xc98b57,
    slipColor: null, // null: follows sandColor (see setColors)
    bedrockColor: 0xa06a3c, // interdune floor: coarser, darker, slightly browner than dune sand
    ...options,
  };

  const macroHTex = makeHeightTex(macro);
  const macroMTex = makeMaskTex(macro);
  const morphHTex = opts.morphable ? makeHeightTex({ ...macro, height: new Float32Array(macro.height) }) : null;
  const detailHTex = detail ? makeHeightTex(detail) : null;
  const detailMTex = detail ? makeMaskTex(detail) : null;
  const gainArr = detail ? fillDetailGain(macro, new Float32Array(macro.N * macro.N), opts.detailErode) : null;
  const gainTex = detail ? makeHeightTex({ N: macro.N, height: gainArr }) : null;
  const bareArr = fillBare(macro, new Float32Array(macro.N * macro.N));
  const bareTex = makeHeightTex({ N: macro.N, height: bareArr });
  const macroGTex = makeGradTex(macro);
  const morphGTex = opts.morphable ? makeGradTex(macro) : null;
  const detailGTex = detail ? makeGradTex(detail) : null;
  const levels = opts.levels, HALF = opts.grid >> 1;
  const uSun = uniform(new THREE.Vector3(0, 1, 0));
  const uSparkle = uniform(opts.sparkle), uGlint = uniform(1);
  const uSunCol = uniform(new THREE.Color(0, 0, 0)), uBounce = uniform(opts.bounce);
  const uTrample = uniform(opts.trample);
  const uShadowSoften = uniform(opts.shadowSoften), uShadowFarDepth = uniform(opts.shadowFarDepth);
  const uDetailWl = uniform(detail?.options?.wavelength ?? 40);

  const uMacroCell = uniform(macro.cellSize);
  const uMacroOrig = uniform(new THREE.Vector2(...(macro.origin || [0, 0])));
  const uDetailCell = uniform(detail ? detail.cellSize : 1);
  const uDetailOrig = uniform(new THREE.Vector2(...(detail?.origin || [0, 0])));
  const uDetailGain = uniform(detail ? opts.detailGain : 0);
  const uMorphAlpha = uniform(0);
  const uWind = uniform(new THREE.Vector2(Math.cos(opts.windDir * Math.PI / 180), Math.sin(opts.windDir * Math.PI / 180)));
  const uRipK = uniform((2 * Math.PI) / opts.rippleWavelength);
  const uRipGain = uniform(opts.rippleStrength * (Math.PI / 18)); // ripple index 18 -> slope amplitude pi/18
  // Live colours: uniforms in linear working space. Slip follows sand at fixed per-channel ratios until set explicitly.
  const SLIP_K = [0.91, 0.89, 0.87]; // freshly avalanched sand is a little darker and duller than wind-packed sand
  const colors = { sand: uniform(new THREE.Color()), slip: uniform(new THREE.Color()), bedrock: uniform(new THREE.Color()) };
  let slipSet = !!options.slipColor;
  const putColor = (c, v) => (Array.isArray(v) ? c.setRGB(v[0], v[1], v[2]) : c.set(v));
  function setColors(next = {}) {
    for (const k in colors) if (next[k] != null) putColor(colors[k].value, next[k]);
    if (next.slip != null) slipSet = true;
    else if (!slipSet && next.sand != null) {
      const s = colors.sand.value;
      colors.slip.value.setRGB(s.r * SLIP_K[0], s.g * SLIP_K[1], s.b * SLIP_K[2]);
    }
  }
  setColors({ bedrock: opts.bedrockColor, slip: opts.slipColor });
  slipSet = !!options.slipColor;
  setColors({ sand: opts.sandColor });
  const uMorphFade = uniform(opts.baseCell * 2 ** (levels - 1) * 0.99);

  const sampleMacroH = bilinearLoadNode(macroHTex, macro.N, uMacroCell, uMacroOrig, 'x', macroPeriodic);
  const sampleMorphH = morphHTex ? bilinearLoadNode(morphHTex, macro.N, uMacroCell, uMacroOrig, 'x', macroPeriodic) : null;
  const sampleBare = bilinearLoadNode(bareTex, macro.N, uMacroCell, uMacroOrig, 'x', macroPeriodic);
  // The edge of the sand is ragged, not the bake grid's: noise moves it, but only where the floor is near.
  // 1 on bare floor, 0 under sand. The bake's sand sheet ends along grid cells, in straight lines and
  // staircases; real sand feathers out in lobes. So the thickness is read at a position pushed around by
  // noise (metres of wander over tens of metres, a metre over a few), and a film under a few centimetres
  // counts as bare.
  const bareAt = (xz) => {
    const w = vec2(vnoise(xz.mul(0.07).add(5.3)), vnoise(xz.mul(0.07).add(9.7))).mul(3.5)
      .add(vec2(vnoise(xz.mul(0.47).add(1.7)), vnoise(xz.mul(0.47).add(4.1))).mul(1.1));
    return float(1.0).sub(smoothstep(0.03, 0.2, sampleBare(xz.add(w))));
  };
  // How much of the floor a given amount of sand hides, given the floor's height there (0..1): sand settles
  // in the low places first, so cracks fill and plate tops stay clear until the sheet is thick.
  const sandCover = (amount, h) => { const far = smoothstep(0.01, 0.08, max(fwidth(vWorldXZ.x), fwidth(vWorldXZ.y))); return smoothstep(float(0.3).sub(far.mul(0.12)), float(0.7).add(far.mul(0.12)), amount.add(float(0.6).sub(h).mul(1.1).mul(float(1.0).sub(far)).mul(float(1.0).sub(abs(amount.mul(2.0).sub(1.0)))))); };
  const sampleMacroA = detail ? bilinearLoadNode(gainTex, macro.N, uMacroCell, uMacroOrig, 'x', macroPeriodic) : null;
  const sampleDetailH = detail ? bilinearLoadNode(detailHTex, detail.N, uDetailCell, uDetailOrig, 'x', true) : null;

  // Optional photographic detail supplied by the host: options.detailMaps is a list of layers
  //   { albedo?: Texture, normal?: Texture, size: metres per tile, strength?, normalStrength?, patchy? }.
  // The library ships no textures; this is only a hook. An albedo map never sets the sand colour: it is divided
  // by its own average (its last mip), so it contributes grain, mottle and marks while setColors still decides
  // the hue. Each layer is laid at its own fixed rotation so two layers never line up, and a `patchy` layer
  // (tracks, footprints) appears only in wandering patches instead of tiling across the whole desert.
  const detailLayers = (opts.detailMaps || []).map((m, i) => {
    const rot = 0.6 + i * 1.9, seed = 37.7 + i * 11.3;
    return { ...m, c: Math.cos(rot), s: Math.sin(rot), seed, strength: m.strength ?? 0.6, normalStrength: m.normalStrength ?? 0.7 };
  });
  const layerUV = (xz, L) => vec2(xz.x.mul(L.c).sub(xz.y.mul(L.s)), xz.x.mul(L.s).add(xz.y.mul(L.c))).div(L.size);
  // A patchy layer also fades out with distance: far off, its tile repeat would show as a grid of blotches.
  const layerMask = (xz, L) => (L.patchy
    ? smoothstep(-0.05, 0.3, vnoise(xz.mul(0.012).add(L.seed))).mul(float(1.0).sub(smoothstep(L.size * 1.5, L.size * 5, length(cameraPosition.sub(positionWorld)))))
    : float(1.0));

  // Optional scanned materials for the bare floor: options.floorMaps is a list of layers
  //   { albedo, normal?, height?, size: metres per tile, cover?, normalStrength?, depth?, top? }.
  // The library ships none. Layer 0 is the base (cracked clay, say) and covers the whole floor; each later
  // layer takes over in wandering patches covering about `cover` of it (hardpan, gravel...). Every layer is
  // hex-tiled (floorHex below), so the repeat does not show. A base layer with a `height` map also becomes real geometry
  // near the eye (see clayRelief): `depth` metres between its black and white, plate tops at `top`.
  // With floorMaps the procedural clay is not used and the floor takes its colour from the scans.
  const floorLayers = (opts.floorMaps || []).map((m, i) => {
    const rot = 0.35 + i * 2.1, rot2 = rot + 1.3;
    return { ...m, c: Math.cos(rot), s: Math.sin(rot), c2: Math.cos(rot2), s2: Math.sin(rot2), big: m.size * 3.7, seed: 51.3 + i * 17.9,
      cover: m.cover ?? 0.35, normalStrength: m.normalStrength ?? 1, depth: m.depth ?? 0.07, top: m.top ?? 0.8 };
  });
  // All floor layers go into two array textures (albedo; normal xy + height), so the floor costs two samplers
  // however many layers it has. A WebGPU material binds 16 at most, and one sampler per map runs out fast.
  const floorSize = floorLayers.length ? Math.min(opts.floorSize || 2048, floorLayers[0].albedo.image.width) : 0;
  const packFloor = (pick, srgb) => {
    const n = floorLayers.length, px = floorSize * floorSize * 4, data = new Uint8Array(px * n);
    const cv = document.createElement('canvas'); cv.width = cv.height = floorSize;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    const read = (tex) => { cx.drawImage(tex.image, 0, 0, floorSize, floorSize); return cx.getImageData(0, 0, floorSize, floorSize).data; };
    floorLayers.forEach((L, i) => data.set(pick(L, read, px), px * i));
    const t = new THREE.DataArrayTexture(data, floorSize, floorSize, n);
    t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true; t.anisotropy = 16; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.needsUpdate = true;
    return t;
  };
  // Canvas rows run top-down while a loaded texture is flipped to bottom-up, so rows are reversed on the way in.
  const flip = (src, out, ch) => { const w = floorSize * 4; for (let y = 0; y < floorSize; y++) { const a = y * w, b = (floorSize - 1 - y) * w; for (let x = 0; x < w; x += 4) ch(src, a + x, out, b + x); } return out; };
  // Even out each scan's large-scale tone before it is tiled. A scan has lighter and darker regions a good
  // fraction of a tile across; hex tiling gives every cell a different piece of the scan, so those regions
  // turned the floor into a honeycomb of lighter and darker hexagons. Dividing each pixel by the local
  // average (a 32x32 grid of block means, wrapped and interpolated) and multiplying by the scan's overall
  // average keeps all the fine detail and removes the blotches. Done once, here, on the CPU.
  let baseTone = null;
  const evenTone = (d, i, add) => {
    const G = 32, bs = floorSize / G, mean = new Float32Array(G * G * 3), all = [0, 0, 0];
    for (let y = 0; y < floorSize; y++) for (let x = 0; x < floorSize; x++) {
      const k = (y * floorSize + x) * 4, m = (((y / bs) | 0) * G + ((x / bs) | 0)) * 3;
      mean[m] += d[k]; mean[m + 1] += d[k + 1]; mean[m + 2] += d[k + 2];
    }
    for (let m = 0; m < mean.length; m++) { mean[m] /= bs * bs; all[m % 3] += mean[m] / (G * G); }
    // Later layers are pulled most of the way to the base layer's overall tone: three scans from three places
    // differ far more than patches of one desert floor do, and from a distance the floor read as camouflage.
    if (!i) baseTone = all.slice(); else if (i > 0) for (let c = 0; c < 3; c++) all[c] += (baseTone[c] - all[c]) * 0.65;
    for (let y = 0; y < floorSize; y++) {
      const fy = y / bs - 0.5, y0 = Math.floor(fy), ty = fy - y0, ya = ((y0 % G) + G) % G, yb = (ya + 1) % G;
      for (let x = 0; x < floorSize; x++) {
        const fx = x / bs - 0.5, x0 = Math.floor(fx), tx = fx - x0, xa = ((x0 % G) + G) % G, xb = (xa + 1) % G, k = (y * floorSize + x) * 4;
        for (let c = 0; c < 3; c++) {
          const local = (mean[(ya * G + xa) * 3 + c] * (1 - tx) + mean[(ya * G + xb) * 3 + c] * tx) * (1 - ty) + (mean[(yb * G + xa) * 3 + c] * (1 - tx) + mean[(yb * G + xb) * 3 + c] * tx) * ty;
          d[k + c] = Math.max(0, Math.min(255, add ? d[k + c] - local + 128 : (d[k + c] * all[c]) / Math.max(1, local)));
        }
      }
    }
    return d;
  };
  const floorAlb = floorLayers.length ? packFloor((L, read, px) => flip(evenTone(read(L.albedo), floorLayers.indexOf(L)), new Uint8Array(px), (s, a, o, b) => { o[b] = s[a]; o[b + 1] = s[a + 1]; o[b + 2] = s[a + 2]; o[b + 3] = 255; }), true) : null;
  const floorNH = floorLayers.length ? packFloor((L, read, px) => {
    const out = new Uint8Array(px), top = Math.round(L.top * 255);
    for (let k = 0; k < px; k += 4) { out[k] = 128; out[k + 1] = 128; out[k + 2] = top; out[k + 3] = 255; } // flat, at plate-top height
    // Normals are levelled too (their local average is moved to straight up): a scan that leans a little one way
    // made every randomly turned hex cell lean a different way, and at a low sun the cells shaded as a honeycomb.
    if (L.normal) flip(evenTone(read(L.normal), -1, true), out, (s, a, o, b) => { o[b] = s[a]; o[b + 1] = s[a + 1]; });
    // The height map is evened out the same way (i = -1: no tone matching): a scan that is higher on one side
    // gave every hex cell its own level, and the height-led blends then drew the cells as a honeycomb.
    if (L.height) flip(evenTone(read(L.height), -1), out, (s, a, o, b) => { o[b + 2] = s[a]; });
    return out;
  }, false) : null;
  floorLayers.forEach((L, i) => { L.i = i; L.hasNormal = !!L.normal; L.hasHeight = !!L.height; });
  // Share of the floor a non-base layer takes at this point: patches tens of metres across with a ragged edge.
  // `h` is the incoming layer's own height there: where two materials meet, the higher bits of the new one show
  // first (stones stand proud of clay), so the boundary follows the material instead of a soft noise blob.
  // Far from the eye a pixel covers many plates and stones: the boundary stops following them and widens
  // (`farK` 0 near .. 1 far), otherwise thresholding half-resolved texture gives hard-edged blobs.
  const farK = () => smoothstep(0.01, 0.08, max(fwidth(vWorldXZ.x), fwidth(vWorldXZ.y)));
  const floorWeight = (xz, L, h) => {
    const n = vnoise(xz.mul(0.035).add(L.seed)).mul(0.5).add(0.5).add(vnoise(xz.mul(0.17).add(L.seed + 3.1)).mul(0.06));
    if (!h) return smoothstep(1 - L.cover - 0.06, 1 - L.cover + 0.06, n);
    const far = farK(), wide = far.mul(0.1).add(0.06);
    return smoothstep(float(1 - L.cover).sub(wide), float(1 - L.cover).add(wide), n.add(h.sub(0.5).mul(0.22).mul(float(1.0).sub(far))));
  };
  // No visible repeat: hex tiling. The floor is cut into a triangle grid about a tile across; each grid corner
  // owns its own copy of the scan, turned by a random angle and slid by a random offset, and every point blends
  // the copies of its three corners. No two patches line up, so there is no grid to see at any distance. The
  // blend favours whichever copy stands highest (plate tops win over cracks), which keeps crack edges crisp
  // instead of cross-fading them into mush. `lod` true samples mip 0 (for the vertex stage).
  const floorHex = (xz, L, lod) => {
    const p = xz.div(L.size * 0.9), st = vec2(p.x.sub(p.y.mul(0.57735)), p.y.mul(1.1547));
    const base = floor(st), f = fract(st), z = float(1.0).sub(f.x).sub(f.y), up = step(0.0, z);
    const wRaw = mix(vec3(z.negate(), float(1.0).sub(f.y), float(1.0).sub(f.x)), vec3(z, f.y, f.x), up);
    const corners = [mix(vec2(1.0, 1.0), vec2(0.0, 0.0), up), mix(vec2(1.0, 0.0), vec2(0.0, 1.0), up), mix(vec2(0.0, 1.0), vec2(1.0, 0.0), up)];
    const dx = lod ? null : dFdx(xz).div(L.size), dy = lod ? null : dFdy(xz).div(L.size);
    const taps = corners.map((cn, k) => {
      const id = base.add(cn).add(L.seed);
      const ang = hash2(id).mul(6.2832), c = cos(ang), sn = sin(ang);
      const rot = (v) => vec2(v.x.mul(c).sub(v.y.mul(sn)), v.x.mul(sn).add(v.y.mul(c)));
      const uv = rot(xz.div(L.size)).add(vec2(hash2(id.add(13.7)), hash2(id.add(71.3))));
      // Each copy has its own rotation, so the hardware's own mip choice would jump at triangle edges: pass the
      // rotated screen-space gradients instead.
      const at = (tex) => (lod ? texture(tex, uv).depth(L.i).level(0.0) : texture(tex, uv).depth(L.i).grad(rot(dx), rot(dy)));
      const nh = at(floorNH);
      return { at, nh, c, sn, w: pow(wRaw.element(k), 4.0).mul(pow(nh.z.add(0.25), 2.5)) };
    });
    const sum = taps[0].w.add(taps[1].w).add(taps[2].w).add(1e-6);
    taps.forEach((t) => { t.w = t.w.div(sum); });
    return taps;
  };
  const floorBlend = (taps, fn) => fn(taps[0]).mul(taps[0].w).add(fn(taps[1]).mul(taps[1].w)).add(fn(taps[2]).mul(taps[2].w));
  // Tangent-space normal of one copy, as the world-space slope it adds (undoing the copy's rotation).
  const tapSlope = (L, t) => {
    const n = t.nh.xy.mul(2.0).sub(1.0).mul(L.normalStrength);
    return vec2(n.x.mul(t.c).add(n.y.mul(t.sn)).negate(), n.x.mul(t.sn).sub(n.y.mul(t.c)));
  };
  // Colour (rgb) and height (a) of the whole layered floor.
  const floorColor = (xz) => {
    let out = null;
    floorLayers.forEach((L, i) => {
      const taps = floorHex(xz, L, false);
      const c = vec4(floorBlend(taps, (t) => t.at(floorAlb).rgb), floorBlend(taps, (t) => t.nh.z));
      out = i ? mix(out, c, floorWeight(xz, L, c.a)) : c;
    });
    return out;
  };
  const floorNormal = (xz) => {
    let g = vec3(0.0, 0.0, 0.8);
    floorLayers.forEach((L, i) => {
      const taps = floorHex(xz, L, false);
      const n = vec3(L.hasNormal ? floorBlend(taps, (t) => tapSlope(L, t)) : vec2(0.0), floorBlend(taps, (t) => t.nh.z));
      g = i ? mix(g, n, floorWeight(xz, L, n.z)) : n;
    });
    return g;
  };

  // Shared TSL height evaluator: identical formula used by positionNode AND Test 10 compute pass.
  const sampleHeightNode = Fn(([xz]) => {
    let hm = sampleMacroH(xz);
    if (sampleMorphH) hm = mix(hm, sampleMorphH(xz), uMorphAlpha);
    if (!sampleDetailH) return hm;
    const g = sampleMacroA(xz).mul(uDetailGain);
    return hm.add(g.mul(sampleDetailH(xz)));
  });

  // Vertex displacement with outer-quarter LOD morphing (zero cracks between clipmap rings).
  const vWorldXZ = varying(vec2(), 'vDuneXZ');
  const vHole = varying(vec2(), 'vDuneHole');
  const vH = varying(float(), 'vDuneH');
  const posNode = Fn(() => {
    const loc = positionLocal;
    const cellL = modelWorldMatrix[0].x; // per-ring uniform scale = baseCell * 2^L
    const snapXZ = vec2(modelWorldMatrix[3].x, modelWorldMatrix[3].z);
    const ringDist = max(abs(loc.x), abs(loc.z)).div(float(HALF));
    const doMorph = smoothstep(0.75, 1.0, ringDist).mul(smoothstep(uMorphFade, uMorphFade.mul(0.9), cellL));
    const odd = fract(abs(loc.xz).mul(0.5)).mul(2.0); // 0 on even parent verts, 1 on odd child verts
    const morphedLoc = loc.xz.sub(odd.mul(doMorph));
    const worldXZ = snapXZ.add(morphedLoc.mul(cellL));
    // Rings whose cells are too coarse to carry the detail dunes drop them from the geometry (a 40 m dune
    // sampled every 16 m is jagged noise); the gradient texture still shades them. Exact heights (heightAt,
    // sampleHeightNode) are unaffected: this only applies to distant rings.
    // The fade follows the morph (cell size grows from 1x to 2x across the outer quarter), so a ring's edge
    // carries exactly as much detail as the coarser ring it meets; a per-ring step would leave the two
    // surfaces at different heights along the seam.
    const dFade = float(1.0).sub(smoothstep(uDetailWl.mul(0.08), uDetailWl.mul(0.3), cellL.mul(doMorph.add(1.0))));
    // Rings coarser than the macro grid point-sample a sharp crest and turn it into a sawtooth of cell-sized
    // steps. There, average four taps across the vertex spacing instead (a box filter the size of the cell).
    // Like the detail fade it follows the morph, so both sides of a ring seam agree.
    const ce = cellL.mul(doMorph.add(1.0));
    const macroLod = Fn(([p]) => {
      const o = ce.mul(0.75);
      const avg = sampleMacroH(p.add(vec2(o, o))).add(sampleMacroH(p.add(vec2(o.negate(), o)))).add(sampleMacroH(p.add(vec2(o, o.negate())))).add(sampleMacroH(p.sub(vec2(o, o)))).mul(0.25);
      return mix(sampleMacroH(p), avg, smoothstep(uMacroCell, uMacroCell.mul(2.0), ce));
    });
    let h = macroLod(worldXZ);
    if (sampleMorphH) h = mix(h, sampleMorphH(worldXZ), uMorphAlpha);
    if (sampleDetailH) h = h.add(sampleMacroA(worldXZ).mul(uDetailGain).mul(dFade).mul(sampleDetailH(worldXZ)));
    vWorldXZ.assign(worldXZ);
    vH.assign(h);
    // Clay plates as real geometry: on rings fine enough to carry a crack (cells under 7 cm) the surface drops
    // into the cracks and the plate edges lift a little, so cracks have depth and plates have an edge when you
    // stand on the pan. It fades out a few metres from the eye, inside the finest ring, where the shaded
    // relief takes over. heightAt and sampleHeightNode stay on the plate tops (what you walk on).
    let hOut = h;
    if (opts.baseCell < 0.07 && opts.clayRelief) {
      const hv = float(h).toVar();
      const L0 = floorLayers[0];
      if (L0 && L0.hasHeight) If(cellL.lessThan(0.07), () => {
        // Scanned floor: the base layer's height map, pushed down from the plate tops.
        const d = floorBlend(floorHex(worldXZ, L0, true), (t) => t.nh.z);
        const near = float(1.0).sub(smoothstep(4.0, 5.6, length(worldXZ.sub(cameraPosition.xz))));
        let keep = bareAt(worldXZ).mul(float(1.0).sub(driftAt(worldXZ))).mul(near);
        for (let i = 1; i < floorLayers.length; i++) keep = keep.mul(float(1.0).sub(floorWeight(worldXZ, floorLayers[i])));
        hv.addAssign(d.sub(L0.top).mul(L0.depth).mul(keep));
      });
      else if (!L0) If(cellL.lessThan(0.07), () => {
        const cp = clayPan(worldXZ, cellL.mul(0.3));
        const inA = float(1.0).sub(smoothstep(cp.wA.mul(0.45), cp.wA, cp.A.x));
        const lipA = smoothstep(cp.wA, cp.wA.add(0.03), cp.A.x).mul(float(1.0).sub(smoothstep(cp.wA.add(0.03), cp.wA.add(0.2), cp.A.x)));
        const inB = float(1.0).sub(smoothstep(cp.wB.mul(0.4), cp.wB, cp.B.x)).mul(cp.kB);
        const depth = smoothstep(0.012, 0.05, cp.wA).mul(0.07).add(0.03);
        const near = float(1.0).sub(smoothstep(4.0, 5.6, length(worldXZ.sub(cameraPosition.xz))));
        hv.addAssign(lipA.mul(0.014).sub(inA.mul(depth)).sub(inB.mul(0.012)).mul(bareAt(worldXZ)).mul(float(1.0).sub(cp.drift)).mul(near));
      });
      hOut = hv;
    }
    // The ring's translation y carries a code for where the next finer ring sits inside it (see update()):
    // 0..8 = offset (-1..1, -1..1) cells, 9 = no finer ring. Fragments under the finer ring are masked out.
    const code = modelWorldMatrix[3].y;
    const ho = vec2(floor(code.div(3.0)).sub(1.0), mod(code, 3.0).sub(1.0));
    vHole.assign(morphedLoc.sub(ho).div(float(HALF >> 1)).add(step(8.5, code).mul(100.0)));
    return vec3(morphedLoc.x, hOut.sub(code), morphedLoc.y);
  })();

  // Fragment shading: analytical macro+detail normal + fragment-only wind ripples with fwidth AA.
  const uvOf = (xz, orig, cell, N) => xz.sub(orig).div(cell).add(0.5).div(float(N));

  // Grain flows: avalanches leave narrow tongues running straight down a slip face. Noise stretched along the
  // fall line gives the streaked look; returns roughly -1..1.
  const slipStreak = Fn(([xz, g]) => {
    // Slip faces face downwind, so the wind direction stands in for the fall line. (The local gradient direction
    // turns from place to place, and noise stretched in a turning frame shows up as fingerprint whorls.)
    const down = uWind;
    const u = dot(xz, vec2(down.y.negate(), down.x)), v = dot(xz, down);
    return vnoise(vec2(u.mul(4.0), v.mul(0.22)).add(6.6)).add(vnoise(vec2(u.mul(13.0), v.mul(0.5)).add(1.2)).mul(0.5));
  });

  const shadeNormal = Fn(() => {
    const xz = vWorldXZ;
    const mM = texture(macroMTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N));
    // Avalanching leaves cell-sized terraces on slip faces (the relaxation works on an 8-neighbour grid).
    // A real slip face is a plane, so read the gradient from a coarser mip there: same mean slope, no steps.
    let gM = texture(macroGTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N)).bias(mM.z.mul(2.0)).xy;
    if (morphGTex) gM = mix(gM, texture(morphGTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N)).xy, uMorphAlpha);
    let gx = gM.x;
    let gz = gM.y;
    let ripMask = mM.w;

    if (detailMTex) {
      const dM = texture(detailMTex, uvOf(xz, uDetailOrig, uDetailCell, detail.N));
      const gD = texture(detailGTex, uvOf(xz, uDetailOrig, uDetailCell, detail.N)).bias(dM.z.mul(2.0)).xy;
      const g = sampleMacroA(xz).mul(uDetailGain);
      gx = gx.add(gD.x.mul(g));
      gz = gz.add(gD.y.mul(g));
      ripMask = ripMask.mul(dM.w);
    }

    // Real sand is never a clean mathematical surface between the ripples and the dunes: wind scour, old
    // slumps and trampling leave soft undulations from half a metre to several metres across. Two octaves of
    // slope noise put that back (the finer one fades with distance).
    const uFade = float(1.0).sub(smoothstep(0.3, 0.9, fwidth(xz.x).mul(1.1)));
    gx = gx.add(vnoise(xz.mul(1.1).add(11.3)).mul(0.012).mul(uFade).add(vnoise(xz.mul(0.21).add(5.9)).mul(0.012)).mul(ripMask));
    gz = gz.add(vnoise(xz.mul(1.1).add(31.1)).mul(0.012).mul(uFade).add(vnoise(xz.mul(0.21).add(17.5)).mul(0.012)).mul(ripMask));
    // Footprint pits at two sizes, fading with distance into nothing (a trail becomes a faint dotted line first).
    const dA = dimples(xz, 1.4, 3.0), dB = dimples(xz, 2.3, 57.0);
    const dFadeA = float(1.0).sub(smoothstep(0.35, 1.2, fwidth(xz.x).mul(2.1))), dFadeB = float(1.0).sub(smoothstep(0.35, 1.2, fwidth(xz.x).mul(3.4)));
    // Only from a few metres out: at your feet a soft round pit is plainly not a footprint (real prints up close
    // are the job of dune-tracks.js), while from twenty metres it reads like one.
    const dNear = uTrample.mul(ripMask);
    gx = gx.add(dA.x.mul(dFadeA).add(dB.x.mul(dFadeB)).mul(dNear));
    gz = gz.add(dA.y.mul(dFadeA).add(dB.y.mul(dFadeB)).mul(dNear));
    // Pixel footprint as the geometric mean of its two axes: at grazing angles the footprint is long and thin,
    // and sizing the grain to one axis alone stretches it into smears.
    for (const L of detailLayers) {
      if (!L.normal) continue;
      const n = texture(L.normal, layerUV(xz, L)).xy.mul(2.0).sub(1.0).mul(L.normalStrength).mul(layerMask(xz, L)).mul(ripMask);
      // tangent-space tilt back into world x/z (undo the layer's rotation)
      gx = gx.sub(n.x.mul(L.c).add(n.y.mul(L.s)));
      gz = gz.sub(n.y.mul(L.c).sub(n.x.mul(L.s)));
    }
    // Clay pan relief: plates curl up toward their edges and drop steeply into the cracks, so the sun picks out
    // a lit lip on one side of every crack and a shadow on the other. Sand sheets bury it.
    if (floorLayers.length) {
      const fn = floorNormal(xz);
      const fl = fn.xy.mul(float(1.0).sub(sandCover(float(1.0).sub(bareAt(xz)), fn.z))).mul(float(1.0).sub(sandCover(driftAt(xz).mul(0.95), fn.z)));
      gx = gx.add(fl.x);
      gz = gz.add(fl.y);
      // The loose sheets are sand like any other: the wind ripples them too. (The bake marks the floor as
      // ripple-free because its own sand has run out there.)
      ripMask = max(ripMask, sandCover(driftAt(xz).mul(0.95), fn.z).mul(bareAt(xz)));
    } else {
      const fwC = fwidth(xz.x);
      const cp = clayPan(xz, fwC);
      const bareN = bareAt(xz).mul(float(1.0).sub(cp.drift));
      const relief = (c, w, k, wall, curl) => {
        const inWall = float(1.0).sub(smoothstep(w.mul(0.5), w, c.x)).mul(smoothstep(0.0, w.mul(0.5), c.x));
        const lip = smoothstep(w, w.add(0.02), c.x).mul(float(1.0).sub(smoothstep(w.add(0.02), w.add(0.16), c.x)));
        return c.zw.mul(lip.mul(curl).sub(inWall.mul(wall))).mul(k);
      };
      // Plate tops are not smooth: pitted and flaking at the centimetre scale.
      const kP = float(1.0).sub(smoothstep(0.2, 0.6, fwC.mul(13.0))), kQ = float(1.0).sub(smoothstep(0.2, 0.6, fwC.mul(41.0)));
      const pit = vec2(fine(xz, 13, 3.9), fine(xz, 13, 14.2)).mul(0.07).mul(kP).add(vec2(fine(xz, 41, 6.1), fine(xz, 41, 19.8)).mul(0.06).mul(kQ));
      const rc = relief(cp.A, cp.wA, cp.kA, 1.6, 0.22).add(relief(cp.B, cp.wB, cp.kB, 0.8, 0.1)).add(pit).mul(bareN);
      gx = gx.add(rc.x);
      gz = gz.add(rc.y);
    }
    const fwN = sqrt(fwidth(xz.x).mul(fwidth(xz.y)));
    gx = gx.add(pixelGrain(xz, fwN, 2.6, 5.1).mul(0.012));
    gz = gz.add(pixelGrain(xz, fwN, 2.6, 77.7).mul(0.012));
    // Ripples are strongest on gentle windward sand and die out as the slope steepens toward a brink.
    const rippleSlope = float(1.0).sub(smoothstep(0.18, 0.5, length(vec2(gx, gz))));
    const nSurf = normalize(vec3(gx.negate(), float(1.0), gz.negate()));
    // Project wind onto surface tangent plane so ripples run perpendicular to local slope wind.
    const w3 = vec3(uWind.x, float(0.0), uWind.y);
    const wTan = normalize(w3.sub(nSurf.mul(dot(w3, nSurf))));
    // Ripples at three scales: ordinary ripples (rippleWavelength), and the same pattern about 5x and 22x
    // larger for megaripples and low sand waves. Each octave fades out as it goes sub-pixel, so there is
    // always some wind-made texture in view: fine ripples at your feet, broader ones across the middle
    // distance. Without the larger octaves everything past a few metres is airbrushed.
    const windPerp = vec2(uWind.y.negate(), uWind.x);
    const rippleOctave = (scale, seed, gain) => {
      const q = xz.div(scale), across = dot(q, uWind), along = dot(q, windPerp);
      // Several radians of warp at metre scales make crests wander, pinch out and fork like real ripple fields.
      const warp = vnoise(q.mul(0.22).add(seed)).mul(7.0).add(vnoise(q.mul(0.9).add(seed + 7.3)).mul(2.6));
      // A second warp, stretched along the crests, shifts neighbouring crests against each other: where it
      // jumps by half a wave the crests fork and terminate.
      const fork = vnoise(vec2(across.mul(uRipK).mul(0.06), along.mul(uRipK).mul(0.008)).add(seed + 4.2)).mul(4.5);
      // A large, slow warp turns the crests by up to ~10 degrees and stretches their spacing by a fifth.
      const veer = vnoise(q.mul(0.12).add(seed + 21.7)).mul(120.0);
      const phase = across.mul(uRipK).add(warp).add(fork).add(veer);
      // A second, weaker train about 14 degrees off and 17% longer. Where the two fall in and out of step the
      // crests swell, thin, break and rejoin: the uneven look of real ripples that one clean wave never has.
      const across2 = dot(q, vec2(uWind.x.mul(0.97).sub(uWind.y.mul(0.242)), uWind.y.mul(0.97).add(uWind.x.mul(0.242))));
      const phase2 = across2.mul(uRipK).mul(0.855).add(warp.mul(0.8)).add(veer.mul(0.9)).add(seed + 1.9);
      // Fade before aliasing, gradually (from ~20 px per ripple down to ~4 px), so the ripples thin out with
      // distance instead of stopping at a line. Measured on the unwarped
      // phase (the warp can locally cancel the gradient and let distant ripples through as swirls).
      const aa = float(1.0).sub(smoothstep(0.3, 1.5, fwidth(across.mul(uRipK))));
      // Strength varies in patches (firmer and looser sand); the larger forms come and go entirely.
      const patch = scale > 1
        ? smoothstep(-0.25, 0.35, vnoise(xz.mul(0.045 / scale * 4.0).add(seed + 3.7)))
        : vnoise(xz.mul(0.08).add(3.7)).mul(0.3).add(0.8);
      // Skewed wave: a long gentle windward side and a short steep lee, as on real ripples. The steep side is
      // what draws the crisp dark line along each crest; a plain cosine shades as soft tubes.
      const skew = cos(phase.add(sin(phase).mul(0.85)));
      return skew.mul(1.25).add(cos(phase2).mul(0.45)).mul(gain).mul(aa).mul(patch);
    };
    const dRip = rippleOctave(1, 0.0, 1.0).add(rippleOctave(4.7, 13.1, 0.22)).add(rippleOctave(22.0, 29.4, 0.09)).mul(uRipGain).mul(ripMask).mul(rippleSlope);
    // Sand grain: two octaves of fine bumps, faded out before they go sub-pixel.
    const gA = float(1.0).sub(smoothstep(0.25, 0.8, fwidth(xz.x).mul(55.0)));
    const gB = float(1.0).sub(smoothstep(0.25, 0.8, fwidth(xz.x).mul(260.0)));
    const grainN = vec3(
      fine(xz, 55, 1.3).mul(gA).mul(0.05).add(fine(xz, 260, 8.1).mul(gB).mul(0.07)),
      float(0.0),
      fine(xz, 55, 6.9).mul(gA).mul(0.05).add(fine(xz, 260, 2.4).mul(gB).mul(0.07)),
    );
    // Streaks tilt the slip face slightly from side to side (visible within ~150 m).
    let slipM = mM.z;
    if (detailMTex) slipM = max(slipM, texture(detailMTex, uvOf(xz, uDetailOrig, uDetailCell, detail.N)).z.mul(mM.w));
    const sFade = float(1.0).sub(smoothstep(0.2, 0.7, fwidth(xz.x).mul(4.0)));
    const sG = vec2(gx, gz);
    const sAcross = normalize(vec2(gz.negate(), gx).add(vec2(1e-5, 0.0)));
    const sTilt = slipStreak(xz, sG).mul(0.03).mul(slipM).mul(sFade);
    const streakN = vec3(sAcross.x.mul(sTilt), float(0.0), sAcross.y.mul(sTilt));
    const nFinal = normalize(nSurf.sub(wTan.mul(dRip)).add(grainN).add(streakN));
    // nFinal is a world-space normal. Do NOT use transformNormalToView here: it applies the mesh's normal matrix,
    // and each ring is scaled by its cell size in x and z, so it multiplied every slope by 1/cell: twice too
    // steep on a 0.5 m ring, 32 times too flat on a 32 m ring. Distant dunes shaded flat and the relief changed
    // as rings passed under the camera.
    return normalize(cameraViewMatrix.mul(vec4(nFinal, 0.0)).xyz);
  })();

  const shadeColor = Fn(() => {
    const xz = vWorldXZ;
    const mM = texture(macroMTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N));
    let slip = mM.z;
    let rip = mM.w;
    if (detailMTex) {
      const dM = texture(detailMTex, uvOf(xz, uDetailOrig, uDetailCell, detail.N));
      slip = max(slip, dM.z.mul(mM.w));
      rip = rip.mul(dM.w);
    }
    const fw = fwidth(xz.x);
    // Sand thins out over the interdune floor in ragged tongues, not along the bake grid: break the edge with noise.
    const bare = bareAt(xz);
    // Tone drifts slowly across a dune field (grain size and iron staining vary), plus a fine mottle.
    const tone = vnoise(xz.mul(0.006).add(9.1)).mul(0.05)
      .add(vnoise(xz.mul(0.05).add(14.7)).mul(0.035))
      .add(vnoise(xz.mul(0.35).add(2.1)).mul(0.02))
      .add(vnoise(xz.mul(1.9).add(6.3)).mul(0.015).mul(float(1.0).sub(smoothstep(0.3, 0.9, fw.mul(1.9))))).add(1.0);
    // Individual grains differ in colour (quartz, iron-stained, dark heavy minerals): a speckle seen only up close.
    const sp = float(1.0).sub(smoothstep(0.25, 0.8, fwidth(xz.x).mul(320.0)));
    const speck = fine(xz, 320, 4.4).mul(0.16).mul(sp).add(1.0)
      .mul(pixelGrain(xz, sqrt(fw.mul(fwidth(xz.y))), 2.2, 61.3).mul(0.02).add(pixelGrain(xz, sqrt(fw.mul(fwidth(xz.y))), 7.0, 13.9).mul(0.012)).add(1.0));
    const gC = texture(macroGTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N)).xy;
    const streak = slipStreak(xz, gC).mul(0.1).mul(slip).mul(float(1.0).sub(smoothstep(0.2, 0.7, fwidth(xz.x).mul(4.0)))).add(1.0);
    // Interdune floor: a lag of pebbles and coarse grains left behind when the wind strips the fine sand.
    // Two sizes of stone (about 1 cm grit and 4 cm pebbles, outlines wobbled so they are not perfect discs) over a mottled coarse-sand matrix; each fades out with distance
    // into its average tone so the ground does not change brightness as it recedes.
    const wob = vec2(fine(xz, 23, 1.1), fine(xz, 23, 6.4)).mul(0.012);
    const sA = stones(xz.add(wob), 70, 0.5), sB = stones(xz.add(wob.mul(3.0)), 19, 9.5);
    const kA = float(1.0).sub(smoothstep(0.2, 0.6, fw.mul(70.0))), kB = float(1.0).sub(smoothstep(0.2, 0.6, fw.mul(19.0)));
    const stoneTone = (st, k) => mix(float(1.0), st.y.mul(0.45).add(0.7), st.x.mul(k));
    const pebble = stoneTone(sA, kA).mul(stoneTone(sB, kB))
      .mul(vnoise(xz.mul(1.3).add(3.1)).mul(0.1).add(vnoise(xz.mul(0.17).add(8.3)).mul(0.1)).add(1.0))
      .mul(fine(xz, 90, 2.2).mul(0.12).mul(float(1.0).sub(smoothstep(0.2, 0.6, fw.mul(90.0)))).add(1.0));
    // Hue drifts between yellower and redder sand over tens of metres (grain size and iron staining sort with
    // the wind), so the field is not one flat orange.
    const hueN = vnoise(xz.mul(0.013).add(3.3)).add(vnoise(xz.mul(0.08).add(9.9)).mul(0.5));
    const hue = vec3(hueN.mul(0.05).add(1.0), float(1.0), hueN.mul(-0.09).add(1.0));
    const sand = mix(vec3(colors.sand), vec3(colors.slip), slip).mul(hue).mul(streak).mul(speck);
    let sandOut = sand;
    for (const L of detailLayers) {
      if (!L.albedo) continue;
      const uvL = layerUV(xz, L);
      const ratio = texture(L.albedo, uvL).rgb.div(max(texture(L.albedo, uvL).level(20.0).rgb, vec3(0.02)));
      sandOut = sandOut.mul(mix(vec3(1.0), ratio, layerMask(xz, L).mul(L.strength)));
    }
    // Bare interdune floor is a dried clay pan (see clayPan). Plates are pale and chalky with a darker, damp
    // tone drifting through; cracks are dark at depth and hold drift sand where they are wide.
    if (floorLayers.length) {
      const L0 = floorLayers[0], drift = driftAt(xz);
      const fc = floorColor(xz);
      let ground = fc.rgb;
      const sandFill = vec3(colors.sand).mul(speck);
      // Drift sand settles in the deep cracks of the base layer, and lies over the floor in sheets.
      if (L0.hasHeight) {
        const inCrack = float(1.0).sub(smoothstep(L0.top - 0.45, L0.top - 0.2, fc.a));
        ground = mix(ground, sandFill.mul(0.8), inCrack.mul(0.4));
      }
      ground = mix(ground, sandFill, sandCover(drift.mul(0.95), fc.a));
      return mix(ground, sandOut, sandCover(float(1.0).sub(bare), fc.a)).mul(tone);
    }
    const cp = clayPan(xz, fw);
    const inA = float(1.0).sub(smoothstep(cp.wA.mul(0.6), cp.wA, cp.A.x)).mul(cp.kA);
    const inB = float(1.0).sub(smoothstep(cp.wB.mul(0.4), cp.wB, cp.B.x)).mul(cp.kB);
    const lum = dot(vec3(colors.bedrock), vec3(0.3, 0.55, 0.15));
    const chalk = fine(xz, 37, 5.5).mul(0.05).mul(float(1.0).sub(smoothstep(0.2, 0.6, fw.mul(37.0)))).add(fine(xz, 5, 9.2).mul(0.05).mul(cp.kB)).add(1.0);
    const damp = vnoise(xz.mul(0.19).add(13.1)).mul(0.09).add(vnoise(xz.mul(0.02).add(6.6)).mul(0.07));
    const plate = mix(vec3(colors.bedrock), vec3(lum).mul(vec3(1.0, 0.93, 0.8)), 0.8).mul(1.5)
      .mul(chalk).mul(damp.add(1.0))
      .mul(mix(float(1.0), cp.A.y.mul(0.14).add(0.93), cp.kA)).mul(mix(float(1.0), cp.B.y.mul(0.08).add(0.96), cp.kB))
      // plate rims weather darker and catch dust
      .mul(float(1.0).sub(float(1.0).sub(smoothstep(cp.wA, cp.wA.add(0.1), cp.A.x)).mul(0.1).mul(cp.kA)));
    const sandFill = vec3(colors.sand).mul(speck);
    // Depth of a crack: wide ones show their sand floor, narrow ones are just dark.
    const wide = smoothstep(0.025, 0.05, cp.wA);
    const crackA = mix(plate.mul(0.3), sandFill.mul(0.7), wide);
    let ground = mix(plate, plate.mul(0.5), inB.mul(0.7));
    ground = mix(ground, crackA, inA);
    ground = mix(ground, sandFill, cp.drift.mul(0.92));
    return mix(sandOut, ground, bare).mul(tone);
  })();

  // The same dune shadow for things standing on the terrain (rocks, plants, a player): the terrain is not in
  // the scene shadow map, so without this an object inside a dune's shadow stays sunlit. Takes a world-space
  // position, returns 0 (shadowed) .. 1 (lit). Cheap enough per vertex: wrap it in varying().
  const shadowNode = opts.farShadow ? Fn(([p]) => {
    const hl = max(length(uSun.xz), 1e-3), dir = uSun.xz.div(hl), rise = uSun.y.div(hl);
    const occ = float(0).toVar();
    Loop(14, ({ i }) => {
      const t = uMacroCell.mul(1.5).mul(pow(float(1.6), float(i)));
      occ.assign(max(occ, sampleMacroH(p.xz.add(dir.mul(t))).sub(p.y.add(uMacroCell.mul(0.35)).add(rise.mul(t))).div(t.mul(0.007).add(0.14))));
    });
    if (sampleDetailH) Loop(8, ({ i }) => {
      const t = float(0.75).mul(pow(float(1.6), float(i)));
      occ.assign(max(occ, sampleHeightNode(p.xz.add(dir.mul(t))).sub(p.y.add(0.25).add(rise.mul(t))).div(t.mul(0.07).add(0.35))));
    });
    return float(1.0).sub(clamp(occ, 0.0, 1.0));
  }) : null;
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0.0 });
  material.positionNode = posNode;
  material.normalNode = shadeNormal;
  material.colorNode = shadeColor;
  // Sparkle: a few grains per square metre happen to face halfway between the sun and the eye and flash.
  // Each 4 mm cell gets a random facet tilt; only near the camera, only where the sun reaches.
  material.emissiveNode = Fn(() => {
    const xz = vWorldXZ;
    // Cells of 4 mm: at eye height a pixel covers a millimetre or more, so anything finer never resolves.
    const near = float(1.0).sub(smoothstep(0.4, 1.2, fwidth(xz.x).mul(250.0)));
    const tilt = vec3(fineCell(xz, 250, 1.7).sub(0.5), float(0.0), fineCell(xz, 250, 5.3).sub(0.5)).mul(1.4);
    const gT = texture(macroGTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N)).xy;
    const n = normalize(vec3(gT.x.negate(), float(1.0), gT.y.negate()).add(tilt));
    const v = normalize(cameraPosition.sub(positionWorld));
    const hv = normalize(v.add(uSun));
    const glint = pow(clamp(dot(n, hv), 0.0, 1.0), float(700.0)).mul(step(0.0, uSun.y)).mul(clamp(dot(n, uSun), 0.0, 1.0));
    // One grain, not the whole cell: a soft dot about a millimetre across in the middle of it.
    const grainDot = float(1.0).sub(smoothstep(0.12, 0.28, length(fract(fract(xz.div(64.0)).mul(64.0 * 250)).sub(0.5))));
    // Glints are a close-range effect; past a few tens of metres stray ones show as white specks on far slopes.
    const close = float(1.0).sub(smoothstep(15.0, 40.0, length(cameraPosition.sub(positionWorld))));
    // Bounce light: a shadowed dune face is lit by the sunlit sand around it, which is why real dune shadows
    // are warm brown and not grey. Steeper faces see more ground. Needs the sun colour from setSun.
    const bounce = vec3(colors.sand).mul(vec3(colors.sand)).mul(uSunCol).mul(uBounce).mul(sqrt(max(uSun.y, 0.0))).mul(float(1.7).sub(n.y));
    // A glint is the light itself mirrored off a grain: it dims with the light (under the moon these used to
    // blaze like fallen stars) and there is none where a dune blocks the light. The shadow test runs only for
    // the few metres round the camera where glints show.
    const lit = float(1.0).toVar();
    if (shadowNode) If(close.greaterThan(0.0), () => { lit.assign(shadowNode(positionWorld)); });
    return vec3(1.0, 0.93, 0.8).mul(glint).mul(near).mul(grainDot).mul(close).mul(uSparkle).mul(uGlint).mul(lit).add(bounce);
  })();
  // 3% overlap with the finer ring. With a 0.4% overlap, sky showed through as a dotted line of pinholes along
  // ring seams on steep sand (the two surfaces agree at vertices but rasterise slightly apart between them).
  material.maskNode = max(abs(vHole.x), abs(vHole.y)).greaterThanEqual(0.97);

  // Dune shadows at every distance: march the heightfield toward the sun and darken whatever shadow the
  // scene's light already casts. A shadow map only reaches a few hundred metres and then stops dead; dunes
  // shadow each other over kilometres. Two marches:
  //  - a long one over the macro field (big dunes, out to ~3 km from the shaded point);
  //  - a short one over macro + detail (small dunes, 0.75..32 m), so their shadows do not vanish where the
  //    shadow map ends.
  // With distance from the eye the edges widen and the shadows thin out, the way haze and scattered light fill
  // them in: far shadows melt into the desert instead of ending at a line.
  if (opts.farShadow) {
    const farShadow = Fn(() => {
      const hl = max(length(uSun.xz), 1e-3);
      const dir = uSun.xz.div(hl);
      const rise = uSun.y.div(hl);
      const viewD = length(cameraPosition.sub(positionWorld));
      // Crisp close by (desert shadows are hard-edged), widening only past a few hundred metres.
      const soft = max(viewD.sub(250.0), 0.0).mul(uShadowSoften).add(1.0);
      const occ = float(0).toVar();
      // Interleaved gradient noise: shifts each pixel's sample distances so the sparse steps never line up in bands.
      const dither = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
      // Near the shaded point a brink crossing the grid at an angle is a staircase, and one ray per pixel turns each
      // step into a streak of shadow along the sun direction: the first steps take two taps half a cell either
      // side of the ray. Farther out one tap is enough.
      const side = vec2(dir.y.negate(), dir.x).mul(uMacroCell.mul(0.5));
      // Start from the height field itself, not the mesh: coarse clipmap rings sit a little off the true surface,
      // and starting there made shadows change where one ring hands over to the next as the camera moves.
      const hM = sampleMacroH(vWorldXZ);
      const stepOcc = (i, hs, t) => occ.assign(max(occ, hs.sub(hM.add(uMacroCell.mul(0.35)).add(rise.mul(t))).div(t.mul(0.007).add(0.14).mul(soft))));
      // The ray starts a third of a macro cell above the surface: slip faces carry cell-sized avalanche terraces
      // that would otherwise shadow themselves in stripes when the sun grazes them.
      Loop(10, ({ i }) => {
        const t = uMacroCell.mul(1.5).mul(pow(float(1.33), float(i).add(dither)));
        const q = vWorldXZ.add(dir.mul(t));
        stepOcc(i, sampleMacroH(q.add(side)).add(sampleMacroH(q.sub(side))).mul(0.5), t);
      });
      Loop(10, ({ i }) => {
        const t = uMacroCell.mul(1.5).mul(pow(float(1.33), float(i).mul(1.45).add(10.0).add(dither.mul(1.45))));
        stepOcc(i, sampleMacroH(vWorldXZ.add(dir.mul(t))), t);
      });
      if (sampleDetailH) {
        // Small dunes: exact height here (distant rings drop the detail from the geometry, not from the shadow).
        const h0 = sampleHeightNode(vWorldXZ);
        const near = float(0).toVar();
        Loop(10, ({ i }) => {
          const t = float(0.75).mul(pow(float(1.5), float(i).add(dither)));
          const hs = sampleHeightNode(vWorldXZ.add(dir.mul(t)));
          // A quarter-metre start bias and a wide edge: only real small dunes cast, not every ripple of the
          // 1 m grid (which, at a low sun, smears the ground with streaks along the sun direction).
          near.assign(max(near, hs.sub(h0.add(0.25).add(rise.mul(t))).div(t.mul(0.07).add(0.35).mul(soft))));
        });
        // Their shadows are metres long: let them dissolve between 0.6 and 2 km rather than alias.
        occ.assign(max(occ, near.mul(float(1.0).sub(smoothstep(5000.0, 12000.0, viewD)))));
      }
      // Far shadows keep their shape but lose depth to the air between.
      const depth = mix(float(1.0), uShadowFarDepth, smoothstep(2000.0, 14000.0, viewD));
      return float(1.0).sub(clamp(occ, 0.0, 1.0).mul(depth));
    });
    material.receivedShadowNode = Fn(([shadow]) => shadow.mul(farShadow()));
  }

  const solidGeo = buildGridGeo(opts.grid);
  const mesh = new THREE.Group();
  mesh.name = 'dune-clipmap';
  const rings = [];
  for (let L = 0; L < levels; L++) {
    const cellL = opts.baseCell * 2 ** L;
    const m = new THREE.Mesh(solidGeo, material);
    m.scale.set(cellL, 1, cellL);
    m.frustumCulled = false;
    m.receiveShadow = true;
    // The terrain shadows itself by marching the heightfield (below), the same way at every distance. Drawing it
    // into the scene's shadow map as well left a visible edge where the map ends, moving with the camera.
    m.castShadow = false;
    mesh.add(m);
    rings.push({ mesh: m, cell: cellL });
  }

  // Each ring snaps to its own 2-cell grid, so every level stays centred on the camera however many levels
  // there are. A ring therefore sits -1, 0 or +1 of its cells off the next coarser ring's centre; that offset
  // is passed to the shader as a code in the coarser ring's translation y (the shader subtracts it again).
  function update(camera) {
    let px = 0, pz = 0;
    for (let L = 0; L < levels; L++) {
      const c = rings[L].cell, sx = Math.round(camera.position.x / (2 * c)) * 2 * c, sz = Math.round(camera.position.z / (2 * c)) * 2 * c;
      rings[L].mesh.position.set(sx, L ? (Math.round((px - sx) / c) + 1) * 3 + Math.round((pz - sz) / c) + 1 : 9, sz);
      px = sx; pz = sz;
    }
  }

  function setSun(dir, color) { uSun.value.copy(dir).normalize(); if (color) { uSunCol.value.copy(color); uGlint.value = Math.min(1.3, (color.r + color.g + color.b) / 12); } }
  function setSparkle(v) { uSparkle.value = v; }
  function setTrample(v) { uTrample.value = v; }
  // Sand thickness over the floor at a point, in metres (capped at 1): 0 on bare floor. For scattering things
  // that belong on the floor (rocks) or in sand.
  function sandDepthAt(x, z) { return sampleCpu(bareArr, curMacro, x, z); }

  // In-place heightfield swap (for M6 event-driven dune evolution / region re-bake).
  function updateField(nextMacro, nextDetail = curDetail) {
    curMacro = nextMacro;
    morphTarget = null;
    uMorphAlpha.value = 0;
    macroHTex.image.data.set(nextMacro.height);
    macroHTex.needsUpdate = true;
    macroMTex.image.data.set(nextMacro.masks);
    macroMTex.needsUpdate = true;
    fillGrad(nextMacro, macroGTex.image.data);
    macroGTex.needsUpdate = true;
    if (gainTex) { fillDetailGain(nextMacro, gainArr, opts.detailErode); gainTex.needsUpdate = true; }
    fillBare(nextMacro, bareArr); bareTex.needsUpdate = true;
    uMacroCell.value = nextMacro.cellSize;
    uMacroOrig.value.set(...(nextMacro.origin || [0, 0]));
    if (nextDetail && detailHTex) {
      curDetail = nextDetail;
      detailHTex.image.data.set(nextDetail.height);
      detailHTex.needsUpdate = true;
      detailMTex.image.data.set(nextDetail.masks);
      detailMTex.needsUpdate = true;
      fillGrad(nextDetail, detailGTex.image.data);
      detailGTex.needsUpdate = true;
      uDetailCell.value = nextDetail.cellSize;
      uDetailOrig.value.set(...(nextDetail.origin || [0, 0]));
    }
  }

  function setMorphTarget(nextMacro) {
    if (!morphHTex) throw new Error('Enable options.morphable to morph between dune states');
    morphTarget = nextMacro;
    morphHTex.image.data.set(nextMacro.height);
    morphHTex.needsUpdate = true;
    fillGrad(nextMacro, morphGTex.image.data);
    morphGTex.needsUpdate = true;
  }

  function setMorphAlpha(alpha) {
    uMorphAlpha.value = Math.max(0, Math.min(1, alpha));
  }

  // Exact CPU height query matching sampleHeightNode (plugs directly into Perseus createWalker).
  function heightAt(x, z) {
    let hm = curMacro.heightAt(x, z);
    if (hm === null) return null;
    if (morphTarget && uMorphAlpha.value > 0) {
      const ht = morphTarget.heightAt(x, z);
      if (ht !== null) hm = Math.fround(hm + Math.fround(uMorphAlpha.value) * (ht - hm));
    }
    if (!curDetail) return hm;
    const hd = curDetail.heightAt(x, z);
    if (hd === null) return hm;
    const g = Math.fround(sampleCpu(gainArr, curMacro, x, z) * uDetailGain.value);
    return Math.fround(hm + Math.fround(g * hd));
  }

  function normalAt(x, z) {
    const e = curDetail ? curDetail.cellSize : curMacro.cellSize;
    const hl = heightAt(x - e, z), hr = heightAt(x + e, z);
    const hd = heightAt(x, z - e), hu = heightAt(x, z + e);
    if (hl === null || hr === null || hd === null || hu === null) return [0, 1, 0];
    const dx = (hr - hl) / (2 * e), dz = (hu - hd) / (2 * e);
    const inv = 1 / Math.hypot(dx, 1, dz);
    return [-dx * inv, inv, -dz * inv];
  }

  function maskAt(x, z) {
    const m = curMacro.maskAt(x, z);
    if (!m || !curDetail) return m;
    const d = curDetail.maskAt(x, z);
    if (!d) return m;
    return { nx: m.nx, ny: m.ny, nz: m.nz, slip: Math.max(m.slip, d.slip * m.ripple), ripple: m.ripple * d.ripple };
  }

  function sampleChunk(x0, z0, size, res) {
    const out = new Float32Array(res * res);
    const step = res > 1 ? size / (res - 1) : 0;
    for (let j = 0; j < res; j++) {
      const z = z0 + j * step, row = j * res;
      for (let i = 0; i < res; i++) out[row + i] = heightAt(x0 + i * step, z) ?? 0;
    }
    return out;
  }

  function dispose() {
    solidGeo.dispose();
    material.dispose();
    macroHTex.dispose();
    macroMTex.dispose();
    macroGTex.dispose();
    if (gainTex) gainTex.dispose();
    bareTex.dispose();
    if (floorAlb) { floorAlb.dispose(); floorNH.dispose(); }
    if (morphGTex) morphGTex.dispose();
    if (detailGTex) detailGTex.dispose();
    if (morphHTex) morphHTex.dispose();
    if (detailHTex) detailHTex.dispose();
    if (detailMTex) detailMTex.dispose();
  }


  // Wind-blown sand banked against an obstacle: a low mound, short and steep into the wind with a longer tail
  // behind. Without it everything standing on the desert meets the ground at a clean line, which reads as
  // placed, not weathered in. The rim thins out to nothing; the sand takes the terrain's own colour. Shared by
  // the scatter add-ons: sandMounds(max instances, height as a share of the radius) -> { mesh, wind, begin, add, end, dispose }.
  function sandMounds(cap, ratio) {
    const RINGS = 7, SEG = 22, pos = [0, ratio, 0], uvs = [0, 0], idx = [];
    for (let r = 1; r <= RINGS; r++) for (let k = 0; k < SEG; k++) {
      const t = r / RINGS, a = (k / SEG) * Math.PI * 2, c = Math.cos(a);
      pos.push(c * t * (c > 0 ? 1 + c * 1.3 : 1), (1 - t * t) ** 2 * ratio, Math.sin(a) * t); uvs.push(t, 0);
    }
    for (let k = 0; k < SEG; k++) {
      const kn = (k + 1) % SEG;
      idx.push(0, 1 + kn, 1 + k);
      for (let r = 0; r < RINGS - 1; r++) { const a = 1 + r * SEG + k, b = 1 + r * SEG + kn, c = a + SEG, d = b + SEG; idx.push(a, b, c, b, d, c); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(idx); g.computeVertexNormals();
    const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
    mat.colorNode = vec3(colors.sand);
    // The edge breaks up into scattered grains close by and fades smoothly farther off.
    mat.opacityNode = Fn(() => {
      const grain = fract(sin(dot(floor(fract(positionWorld.xz.div(8.0)).mul(3200.0)), vec2(12.9898, 78.233))).mul(43758.5453));
      const near = float(1.0).sub(smoothstep(2.0, 9.0, length(cameraPosition.sub(positionWorld))));
      const a = smoothstep(1.0, 0.55, uvNode().x);
      return a.add(grain.sub(0.5).mul(1.6).mul(near).mul(a).mul(float(1.0).sub(a))).clamp(0.0, 1.0);
    })();
    mat.alphaToCoverage = true;
    if (shadowNode) mat.receivedShadowNode = Fn(([shadow]) => shadow.mul(varying(shadowNode(positionWorld))));
    const mm = new THREE.InstancedMesh(g, mat, cap);
    mm.receiveShadow = true; mm.frustumCulled = false; mm.count = 0; mm.name = 'sand-mounds';
    const wd = opts.windDir * Math.PI / 180, up = new THREE.Vector3(0, 1, 0), nv = new THREE.Vector3();
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qt = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    let n = 0;
    return {
      mesh: mm, wind: [Math.cos(wd), Math.sin(wd)],
      begin() { n = 0; },
      // Centre x,z (the ground height is looked up here), radius, a small turn off the wind, optional ground normal.
      add(x, z, r, turn, nrm) {
        const y = heightAt(x, z);
        if (n >= cap || y === null) return;
        q.setFromAxisAngle(up, turn - wd);
        if (nrm) q.premultiply(qt.setFromUnitVectors(up, nv.set(nrm[0], nrm[1], nrm[2])));
        mm.setMatrixAt(n++, m4.compose(p.set(x, y + 0.004, z), q, s.setScalar(r)));
      },
      end() { mm.count = n; mm.instanceMatrix.needsUpdate = true; },
      dispose() { g.dispose(); mat.dispose(); mm.dispose(); },
    };
  }

  return { sandMounds, mesh, material, colors, setColors, setSun, setSparkle, setTrample, sandDepthAt, sampleHeightNode, shadowNode, windDir: opts.windDir, update, updateField, setMorphTarget, setMorphAlpha, heightAt, normalAt, maskAt, sampleChunk, dispose };
}
