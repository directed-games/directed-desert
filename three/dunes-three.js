// Three.js WebGPU/TSL dune terrain adapter: 6-level 128x128 geometry clipmap, R32F textureLoad
// displacement, RGBA8 masks, fragment-only anti-aliased wind ripples, and exact CPU height queries.
import * as THREE from 'three/webgpu';
import {
  Fn, If, uniform, texture, textureLoad, textureStore, ivec2, uvec2, int, uint, float, vec2, vec3, vec4,
  positionLocal, normalLocal, modelWorldMatrix, cameraViewMatrix, instanceIndex, struct,
  floor, mod, fract, abs, max, min, mix, clamp, smoothstep, dot, normalize, sqrt, cos,
  fwidth, dFdx, dFdy, varying, step, length, pow, Loop, screenCoordinate,
  positionWorld, cameraPosition, normalWorld, normalWorldGeometry, log2, exp2, exp, sin, uv as uvNode,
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
// Four numbers 0..1 from one lattice cell (Hoskins hash42, no sin). Keep the cell numbers small (wrap them).
const hash4 = Fn(([c]) => {
  const q = fract(vec4(c.x, c.y, c.x, c.y).mul(vec4(0.1031, 0.103, 0.0973, 0.1099))).toVar();
  q.addAssign(dot(q, q.wzxy.add(33.33)));
  return fract(q.xxyz.add(q.yzzw).mul(q.zywx));
});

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

// Build one quadrant [x0, x1) x [z0, z1) of a GRID x GRID clipmap ring. Outer rings (hollow = true) omit the
// guaranteed-covered inner core [-inner+2, inner-2) so rings draw front-to-back with hardware Early-Z and zero
// fragment discard. Each quadrant carries an expanded bounding sphere for per-quadrant frustum culling.
function buildQuadGeo(x0, x1, z0, z1, hollow, innerCore, flip) {
  const verts = [], idx = [], w = x1 - x0 + 1, h = z1 - z0 + 1;
  const map = new Int32Array(w * h).fill(-1);
  const vert = (ix, iz) => {
    const k = (iz - z0) * w + (ix - x0);
    let id = map[k];
    if (id < 0) { id = verts.length / 3; map[k] = id; verts.push(ix, 0, iz); }
    return id;
  };
  for (let iz = z0; iz < z1; iz++) {
    for (let ix = x0; ix < x1; ix++) {
      if (hollow && ix >= -innerCore && ix < innerCore && iz >= -innerCore && iz < innerCore) continue;
      const a = vert(ix, iz), b = vert(ix + 1, iz), c = vert(ix, iz + 1), d = vert(ix + 1, iz + 1);
      // Split along the a-d diagonal, or b-c when flipped (see splitFlip). The odd-vertex morph goes toward
      // (-oddX, -oddZ) for a-d and (-oddX, +oddZ) for b-c, so it never folds triangles.
      if (flip) idx.push(a, c, b, b, c, d); else idx.push(a, c, d, a, d, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(idx);
  geo.userData = { x0, x1, z0, z1 };
  return geo;
}

function setQuadBounds(geos, minH, maxH) {
  const box = new THREE.Box3();
  for (const g of geos) {
    const { x0, x1, z0, z1 } = g.userData;
    box.min.set(x0, minH - 25, z0);
    box.max.set(x1, maxH + 25, z1);
    g.boundingBox = box.clone();
    g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
  }
}

function fieldMinMax(field) {
  let mn = Infinity, mx = -Infinity;
  const h = field.height;
  for (let i = 0; i < h.length; i++) { const v = h[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
  return [Number.isFinite(mn) ? mn : 0, Number.isFinite(mx) ? mx : 0];
}

// Pack [bareDepth, detailGain, slip, ripple] into one RGBA8 hardware-bilinear texture (0 extra samplers).
function fillMacroPack(field, bareArr, gainArr, out) {
  const M = field.masks, n = field.N * field.N;
  for (let k = 0, p = 0; k < n; k++, p += 4) {
    out[p] = Math.round(bareArr[k] * 255);
    out[p + 1] = gainArr ? Math.round(gainArr[k] * 255) : 255;
    out[p + 2] = M[p + 2];
    out[p + 3] = M[p + 3];
  }
  return out;
}

// Pack [normDetailH, 0, slip, ripple] into one RGBA8 hardware-bilinear texture for fast detail shadow marching.
function fillDetailPack(field, out) {
  const M = field.masks, H = field.height, n = field.N * field.N;
  const [mn, mx] = fieldMinMax(field), rng = Math.max(1e-4, mx - mn), inv = 255 / rng;
  for (let k = 0, p = 0; k < n; k++, p += 4) {
    out[p] = Math.max(0, Math.min(255, Math.round((H[k] - mn) * inv)));
    out[p + 1] = 0;
    out[p + 2] = M[p + 2];
    out[p + 3] = M[p + 3];
  }
  return [mn, rng];
}

function makePackTex(data, N, periodic) {
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  const wrap = periodic === false ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.wrapS = wrap; t.wrapT = wrap;
  t.generateMipmaps = false; t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
  return t;
}

// Cache packed floor DataArrayTextures across dune re-bakes (the floor scans do not change on re-bake).
const floorPackCache = new WeakMap();
const FloorOut = struct({ col: 'vec3', nrm: 'vec3' }, 'FloorOut');

// Apply a dune-shadow factor ONCE per directional light inside the lighting model (never via
// material.receivedShadowNode, which Three.js r187 invokes once per CSM cascade and per shadowed spot light).
// glintNode, if given, is added as light reflected from that light: the light's colour reaches this function
// already cut by the shadow map, so whatever is added here lies in every shadow the light casts.
function applyDuneShadow(mat, factorNode, glintNode) {
  const baseSetup = mat.setupLightingModel.bind(mat);
  mat.setupLightingModel = (builder) => {
    const model = baseSetup(builder);
    const baseDirect = model.direct.bind(model);
    model.direct = (data, b) => {
      if (data.lightNode?.light?.isDirectionalLight) {
        const lightColor = factorNode ? data.lightColor.mul(factorNode) : data.lightColor;
        if (glintNode) data.reflectedLight.directSpecular.addAssign(lightColor.mul(glintNode));
        data = { ...data, lightColor };
      }
      baseDirect(data, b);
    };
    return model;
  };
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
  let curMacro = macro;
  let curDetail = detail;
  let morphTarget = null;
  const macroPeriodic = macro.periodic !== false;
  // Which diagonal the mesh's quads are split along. A brink that crosses the grid against the split is drawn
  // as a row of small pyramids, one a cell: the edge between sunlit sand and slip face then has teeth, clearest
  // at a low sun (the size of a mesh cell, so a few pixels at any distance). One that runs with the split is
  // drawn straight. Dunes under one wind have nearly all their brinks one way (83 to 97% in the erg demo), so
  // the split is chosen from the baked slopes: slip faces falling toward +x+z or -x-z want b-c.
  const lean = (f) => { let s = 0; const m = f.masks; for (let i = 0; i < m.length; i += 4) s += (m[i] - 127.5) * (m[i + 1] - 127.5) * m[i + 2]; return s / m.length; };
  const splitFlip = lean(macro) + (detail ? lean(detail) : 0) > 0;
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
    floorMaps: null, // optional host-supplied scans for the bare floor, see below
    sparkle: 0.9, sparkleNight: 1.5, // glints: strength by day and by night (setSun's third argument says which it is)
    trail: false, // keep the walker's footprints on a grid (walk(x, z)); see trailEval
    trailCell: 0.1, trailSize: 192, trailLife: [60, 120], // cell (m), cells a side, seconds a print lasts (starts to fade, gone)
    clumps: 0, // grains lying in clumps a few millimetres across: colour and slope close to the eye (0 off; see shadeColor)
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
  const morphHTex = opts.morphable ? makeHeightTex({ ...macro, height: new Float32Array(macro.height) }) : null;
  const detailHTex = detail ? makeHeightTex(detail) : null;
  const gainArr = detail ? fillDetailGain(macro, new Float32Array(macro.N * macro.N), opts.detailErode) : null;
  const gainTex = detail ? makeHeightTex({ N: macro.N, height: gainArr }) : null;
  const bareArr = fillBare(macro, new Float32Array(macro.N * macro.N));
  const bareTex = makeHeightTex({ N: macro.N, height: bareArr });
  // Pack [bareDepth, detailGain, slip, ripple] into macroMTex and [normDetailH, 0, slip, ripple] into detailMTex:
  // hardware-bilinear fragment reads with zero extra sampler slots. Exact R32F textures remain for posNode/Test 10.
  const macroMTex = makePackTex(fillMacroPack(macro, bareArr, gainArr, new Uint8Array(macro.N * macro.N * 4)), macro.N, macro.periodic);
  const detailPackData = detail ? new Uint8Array(detail.N * detail.N * 4) : null;
  const [dMin0, dRng0] = detail ? fillDetailPack(detail, detailPackData) : [0, 1];
  const detailMTex = detail ? makePackTex(detailPackData, detail.N, true) : null;
  const uDetailMin = uniform(dMin0), uDetailRng = uniform(dRng0);
  const macroGTex = makeGradTex(macro);
  const morphGTex = opts.morphable ? makeGradTex(macro) : null;
  const detailGTex = detail ? makeGradTex(detail) : null;
  const levels = opts.levels, HALF = opts.grid >> 1;
  const uSun = uniform(new THREE.Vector3(0, 1, 0));
  const uSparkle = uniform(opts.sparkle), uClump = uniform(opts.clumps);
  // Glints: how far facet tilts spread (slope, near the surface and at the steep end), the width of the flash
  // (a power: higher is narrower), how much of the sand's tint they take, and their strength against the light.
  const GLINT = { spread: 0.7, steep: 0.9, lobe: 120, tint: 0.55, gain: 0.09, ...opts.glint };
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

  // Sun-change-only jump-flood horizon heightfield (RG16F-equivalent stored in core-supported RGBA16F StorageTexture:
  // R = max upwind horizon height, G = blocker distance in macro cells, B = macro height). Replaces the 20-step
  // per-pixel macro march and 14-step per-vertex object march with 1 hardware-bilinear lookup. Zero compute dispatches
  // per steady-state frame; recomputed only when sun direction changes or terrain height updates.
  const canHoriz = !!(opts.farShadow && renderer?.backend?.isWebGPUBackend && renderer?.compute);
  let horizA = null, horizB = null, horizPasses = null, horizDirty = true, macroSpan = 40;
  const uHDir = uniform(new THREE.Vector2(1, 0)), uHRise = uniform(1.0);
  const lastHorizSun = new THREE.Vector3(NaN, NaN, NaN);
  if (canHoriz) {
    const N = macro.N, steps = Math.round(Math.log2(N)), wrap = macroPeriodic ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    const mkH = () => {
      const t = new THREE.StorageTexture(N, N);
      t.format = THREE.RGBAFormat; t.type = THREE.HalfFloatType;
      t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter;
      t.wrapS = wrap; t.wrapT = wrap; t.generateMipmaps = false;
      return t;
    };
    horizA = mkH(); horizB = mkH();
    const total = N * N, nU = uint(N), nF = float(N), mI = int(N - 1);
    const initDst = (steps & 1) ? horizB : horizA;
    const initPass = Fn(() => {
      const idx = instanceIndex;
      const y = idx.div(nU), x = idx.mod(nU), iv = ivec2(int(x), int(y));
      let h0 = textureLoad(macroHTex, iv).x;
      if (morphHTex) h0 = mix(h0, textureLoad(morphHTex, iv).x, uMorphAlpha);
      textureStore(initDst, uvec2(x, y), vec4(h0, float(0.0), h0, float(1.0)));
    })().compute(total);
    const makeStep = (src, dst, stride) => Fn(() => {
      const idx = instanceIndex;
      const y = idx.div(nU), x = idx.mod(nU), iv = ivec2(int(x), int(y));
      const cur = textureLoad(src, iv);
      const rawU = float(x).add(uHDir.x.mul(stride));
      const rawV = float(y).add(uHDir.y.mul(stride));
      const u = macroPeriodic ? mod(rawU, nF) : clamp(rawU, 0.0, nF.sub(1.0001));
      const v = macroPeriodic ? mod(rawV, nF) : clamp(rawV, 0.0, nF.sub(1.0001));
      const iu = floor(u), ivf = floor(v), fx = u.sub(iu), fz = v.sub(ivf);
      const i0 = macroPeriodic ? int(iu).bitAnd(mI) : clamp(int(iu), int(0), mI);
      const i1 = macroPeriodic ? i0.add(1).bitAnd(mI) : min(i0.add(1), mI);
      const j0 = macroPeriodic ? int(ivf).bitAnd(mI) : clamp(int(ivf), int(0), mI);
      const j1 = macroPeriodic ? j0.add(1).bitAnd(mI) : min(j0.add(1), mI);
      const s0 = mix(textureLoad(src, ivec2(i0, j0)).xy, textureLoad(src, ivec2(i1, j0)).xy, fx);
      const s1 = mix(textureLoad(src, ivec2(i0, j1)).xy, textureLoad(src, ivec2(i1, j1)).xy, fx);
      const sp = mix(s0, s1, fz);
      const candH = sp.x.sub(uHRise.mul(stride));
      const candD = sp.y.add(stride);
      const take = candH.greaterThan(cur.x);
      textureStore(dst, uvec2(x, y), vec4(take.select(candH, cur.x), take.select(candD, cur.y), cur.z, float(1.0)));
    })().compute(total);
    horizPasses = [initPass];
    let src = initDst, dst = initDst === horizA ? horizB : horizA;
    for (let k = 0; k < steps; k++) {
      horizPasses.push(makeStep(src, dst, float(1 << k)));
      const tmp = src; src = dst; dst = tmp;
    }
  }
  const bakeHorizon = () => {
    if (!canHoriz) return;
    const s = uSun.value;
    if (!horizDirty) {
      if (lastHorizSun.distanceToSquared(s) < 1e-12) return;
      // Pace rebuilds by ground shadow travel (tallest dune's shadow edge shift): high sun skips redundant frames,
      // while low sun (large cot(elev)) still rebuilds every frame so shadow edges never step.
      const sy = Math.max(s.y, 0.01), py = Math.max(lastHorizSun.y, 0.01);
      const dx = s.x / sy - lastHorizSun.x / py, dz = s.z / sy - lastHorizSun.z / py;
      if ((dx * dx + dz * dz) * macroSpan * macroSpan < 0.16) return;
    }
    lastHorizSun.copy(s);
    horizDirty = false;
    const hl = Math.max(Math.hypot(s.x, s.z), 1e-3);
    uHDir.value.set(s.x / hl, s.z / hl);
    uHRise.value = (Math.max(s.y, 0.002) / hl) * curMacro.cellSize;
    for (let i = 0; i < horizPasses.length; i++) renderer.compute(horizPasses[i]);
  };

  const sampleMacroH = bilinearLoadNode(macroHTex, macro.N, uMacroCell, uMacroOrig, 'x', macroPeriodic);
  const sampleMorphH = morphHTex ? bilinearLoadNode(morphHTex, macro.N, uMacroCell, uMacroOrig, 'x', macroPeriodic) : null;
  const sampleBare = bilinearLoadNode(bareTex, macro.N, uMacroCell, uMacroOrig, 'x', macroPeriodic);
  // The edge of the sand is ragged, not the bake grid's: noise moves it, but only where the floor is near.
  // 1 on bare floor, 0 under sand. Vertex stage uses exact textureLoad (`bareAtVert`); fragment stage uses the
  // hardware-bilinear packed macroMTex.x (`bareAtFrag`) to avoid 4 manual textureLoads per call.
  const bareWarp = (xz) => vec2(vnoise(xz.mul(0.07).add(5.3)), vnoise(xz.mul(0.07).add(9.7))).mul(3.5)
    .add(vec2(vnoise(xz.mul(0.47).add(1.7)), vnoise(xz.mul(0.47).add(4.1))).mul(1.1));
  const bareAtVert = (xz) => float(1.0).sub(smoothstep(0.03, 0.2, sampleBare(xz.add(bareWarp(xz)))));
  const uvOf = (xz, orig, cell, N) => xz.sub(orig).div(cell).add(0.5).div(float(N));
  const bareAtFrag = (xz) => float(1.0).sub(smoothstep(0.03, 0.2, texture(macroMTex, uvOf(xz.add(bareWarp(xz)), uMacroOrig, uMacroCell, macro.N)).x));
  // How much of the floor a given amount of sand hides, given the floor's height there (0..1): sand settles
  // in the low places first, so cracks fill and plate tops stay clear until the sheet is thick.
  const sandCover = (amount, h) => { const far = smoothstep(0.01, 0.08, max(fwidth(vWorldXZ.x), fwidth(vWorldXZ.y))); return smoothstep(float(0.3).sub(far.mul(0.12)), float(0.7).add(far.mul(0.12)), amount.add(float(0.6).sub(h).mul(1.1).mul(float(1.0).sub(far)).mul(float(1.0).sub(abs(amount.mul(2.0).sub(1.0)))))); };
  const sampleMacroA = detail ? bilinearLoadNode(gainTex, macro.N, uMacroCell, uMacroOrig, 'x', macroPeriodic) : null;
  const sampleDetailH = detail ? bilinearLoadNode(detailHTex, detail.N, uDetailCell, uDetailOrig, 'x', true) : null;

  const detailLayers = (opts.detailMaps || []).map((m, i) => {
    const rot = 0.6 + i * 1.9, seed = 37.7 + i * 11.3;
    return { ...m, c: Math.cos(rot), s: Math.sin(rot), seed, strength: m.strength ?? 0.6, normalStrength: m.normalStrength ?? 0.7 };
  });
  const layerUV = (xz, L) => vec2(xz.x.mul(L.c).sub(xz.y.mul(L.s)), xz.x.mul(L.s).add(xz.y.mul(L.c))).div(L.size);
  const layerMask = (xz, L) => (L.patchy
    ? smoothstep(-0.05, 0.3, vnoise(xz.mul(0.012).add(L.seed))).mul(float(1.0).sub(smoothstep(L.size * 1.5, L.size * 5, length(cameraPosition.sub(positionWorld)))))
    : float(1.0));

  const floorLayers = (opts.floorMaps || []).map((m, i) => {
    const rot = 0.35 + i * 2.1, rot2 = rot + 1.3;
    return { ...m, c: Math.cos(rot), s: Math.sin(rot), c2: Math.cos(rot2), s2: Math.sin(rot2), big: m.size * 3.7, seed: 51.3 + i * 17.9,
      cover: m.cover ?? 0.35, normalStrength: m.normalStrength ?? 1, depth: m.depth ?? 0.07, top: m.top ?? 0.8 };
  });
  const floorSize = floorLayers.length ? Math.min(opts.floorSize || 2048, floorLayers[0].albedo.image.width) : 0;
  let floorAlb = null, floorNH = null, ownsFloorTex = false;
  if (floorLayers.length) {
    const cacheKey = floorLayers[0].albedo;
    const cached = floorPackCache.get(cacheKey);
    if (cached && cached.size === floorSize && cached.count === floorLayers.length) {
      floorAlb = cached.alb; floorNH = cached.nh;
    } else {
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
      const flip = (src, out, ch) => { const w = floorSize * 4; for (let y = 0; y < floorSize; y++) { const a = y * w, b = (floorSize - 1 - y) * w; for (let x = 0; x < w; x += 4) ch(src, a + x, out, b + x); } return out; };
      let baseTone = null;
      const evenTone = (d, i, add) => {
        const G = 32, bs = floorSize / G, mean = new Float32Array(G * G * 3), all = [0, 0, 0];
        for (let y = 0; y < floorSize; y++) for (let x = 0; x < floorSize; x++) {
          const k = (y * floorSize + x) * 4, m = (((y / bs) | 0) * G + ((x / bs) | 0)) * 3;
          mean[m] += d[k]; mean[m + 1] += d[k + 1]; mean[m + 2] += d[k + 2];
        }
        for (let m = 0; m < mean.length; m++) { mean[m] /= bs * bs; all[m % 3] += mean[m] / (G * G); }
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
      floorAlb = packFloor((L, read, px) => flip(evenTone(read(L.albedo), floorLayers.indexOf(L)), new Uint8Array(px), (s, a, o, b) => { o[b] = s[a]; o[b + 1] = s[a + 1]; o[b + 2] = s[a + 2]; o[b + 3] = 255; }), true);
      floorNH = packFloor((L, read, px) => {
        const out = new Uint8Array(px), top = Math.round(L.top * 255);
        for (let k = 0; k < px; k += 4) { out[k] = 128; out[k + 1] = 128; out[k + 2] = top; out[k + 3] = 255; }
        if (L.normal) flip(evenTone(read(L.normal), -1, true), out, (s, a, o, b) => { o[b] = s[a]; o[b + 1] = s[a + 1]; });
        if (L.height) flip(evenTone(read(L.height), -1), out, (s, a, o, b) => { o[b + 2] = s[a]; });
        return out;
      }, false);
      floorPackCache.set(cacheKey, { size: floorSize, count: floorLayers.length, alb: floorAlb, nh: floorNH });
    }
  }
  floorLayers.forEach((L, i) => { L.i = i; L.hasNormal = !!L.normal; L.hasHeight = !!L.height; });
  const farK = () => smoothstep(0.01, 0.08, max(fwidth(vWorldXZ.x), fwidth(vWorldXZ.y)));
  const floorWeight = (xz, L, h) => {
    const n = vnoise(xz.mul(0.035).add(L.seed)).mul(0.5).add(0.5).add(vnoise(xz.mul(0.17).add(L.seed + 3.1)).mul(0.06));
    if (!h) return smoothstep(1 - L.cover - 0.06, 1 - L.cover + 0.06, n);
    const far = farK(), wide = far.mul(0.1).add(0.06);
    return smoothstep(float(1 - L.cover).sub(wide), float(1 - L.cover).add(wide), n.add(h.sub(0.5).mul(0.22).mul(float(1.0).sub(far))));
  };
  const floorHex = (xz, L, lod, dxIn = null, dyIn = null) => {
    const p = xz.div(L.size * 0.9), st = vec2(p.x.sub(p.y.mul(0.57735)), p.y.mul(1.1547));
    const base = floor(st), f = fract(st), z = float(1.0).sub(f.x).sub(f.y), up = step(0.0, z);
    const wRaw = mix(vec3(z.negate(), float(1.0).sub(f.y), float(1.0).sub(f.x)), vec3(z, f.y, f.x), up);
    const corners = [mix(vec2(1.0, 1.0), vec2(0.0, 0.0), up), mix(vec2(1.0, 0.0), vec2(0.0, 1.0), up), mix(vec2(0.0, 1.0), vec2(1.0, 0.0), up)];
    const dx = lod ? null : (dxIn ?? dFdx(xz)).div(L.size), dy = lod ? null : (dyIn ?? dFdy(xz)).div(L.size);
    const taps = corners.map((cn, k) => {
      const id = base.add(cn).add(L.seed);
      const ang = hash2(id).mul(6.2832), c = cos(ang), sn = sin(ang);
      const rot = (v) => vec2(v.x.mul(c).sub(v.y.mul(sn)), v.x.mul(sn).add(v.y.mul(c)));
      const uv = rot(xz.div(L.size)).add(vec2(hash2(id.add(13.7)), hash2(id.add(71.3))));
      const at = (tex) => (lod ? texture(tex, uv).depth(L.i).level(0.0) : texture(tex, uv).depth(L.i).grad(rot(dx), rot(dy)));
      const nh = at(floorNH);
      return { at, nh, c, sn, w: pow(wRaw.element(k), 4.0).mul(pow(nh.z.add(0.25), 2.5)) };
    });
    const sum = taps[0].w.add(taps[1].w).add(taps[2].w).add(1e-6);
    taps.forEach((t) => { t.w = t.w.div(sum); });
    return taps;
  };
  const floorBlend = (taps, fn) => fn(taps[0]).mul(taps[0].w).add(fn(taps[1]).mul(taps[1].w)).add(fn(taps[2]).mul(taps[2].w));
  const tapSlope = (L, t) => {
    const n = t.nh.xy.mul(2.0).sub(1.0).mul(L.normalStrength);
    return vec2(n.x.mul(t.c).add(n.y.mul(t.sn)).negate(), n.x.mul(t.sn).sub(n.y.mul(t.c)));
  };

  // Shared TSL height evaluator: identical formula used by positionNode AND Test 10 compute pass.
  // The surface's slope at a world position (dh/dx, dh/dz), big dunes plus small, from the filtered gradient maps:
  // smooth across a brink, where the mesh's own facets turn in steps. For add-ons (the wind's shelter).
  const slopeNode = Fn(([xz]) => {
    const uvM = uvOf(xz, uMacroOrig, uMacroCell, macro.N);
    let g = texture(macroGTex, uvM).level(0.0).xy;
    if (detailGTex) g = g.add(texture(detailGTex, uvOf(xz, uDetailOrig, uDetailCell, detail.N)).level(1.0).xy.mul(texture(macroMTex, uvM).level(0.0).y.mul(uDetailGain)));
    return g;
  });
  const sampleHeightNode = Fn(([xz]) => {
    let hm = sampleMacroH(xz);
    if (sampleMorphH) hm = mix(hm, sampleMorphH(xz), uMorphAlpha);
    if (!sampleDetailH) return hm;
    const g = sampleMacroA(xz).mul(uDetailGain);
    return hm.add(g.mul(sampleDetailH(xz)));
  });

  // Vertex displacement with outer-quarter LOD morphing and Early-Z-friendly hollow outer rings (zero discard).
  const vWorldXZ = varying(vec2(), 'vDuneXZ');
  const vH = varying(float(), 'vDuneH');
  const posNode = Fn(() => {
    const loc = positionLocal;
    const cellL = modelWorldMatrix[0].x; // per-ring uniform scale = baseCell * 2^L
    const snapXZ = vec2(modelWorldMatrix[3].x, modelWorldMatrix[3].z);
    const ringDist = max(abs(loc.x), abs(loc.z)).div(float(HALF));
    const doMorph = smoothstep(0.75, 1.0, ringDist).mul(smoothstep(uMorphFade, uMorphFade.mul(0.9), cellL));
    const odd = fract(abs(loc.xz).mul(0.5)).mul(2.0); // 0 on even parent verts, 1 on odd child verts
    const morphedLoc = loc.xz.sub(odd.mul(doMorph).mul(vec2(1.0, splitFlip ? -1.0 : 1.0)));
    const worldXZ = snapXZ.add(morphedLoc.mul(cellL));
    const dFade = float(1.0).sub(smoothstep(uDetailWl.mul(0.08), uDetailWl.mul(0.3), cellL.mul(doMorph.add(1.0))));
    const ce = cellL.mul(doMorph.add(1.0));
    // Guard 4-tap macroLod box filter and detail height fetch so near/far rings skip unused textureLoads.
    const h = sampleMacroH(worldXZ).toVar();
    If(ce.greaterThan(uMacroCell), () => {
      const o = ce.mul(0.75);
      const avg = sampleMacroH(worldXZ.add(vec2(o, o))).add(sampleMacroH(worldXZ.add(vec2(o.negate(), o)))).add(sampleMacroH(worldXZ.add(vec2(o, o.negate())))).add(sampleMacroH(worldXZ.sub(vec2(o, o)))).mul(0.25);
      h.assign(mix(h, avg, smoothstep(uMacroCell, uMacroCell.mul(2.0), ce)));
    });
    if (sampleMorphH) h.assign(mix(h, sampleMorphH(worldXZ), uMorphAlpha));
    if (sampleDetailH) {
      If(dFade.greaterThan(0.001), () => {
        h.addAssign(sampleMacroA(worldXZ).mul(uDetailGain).mul(dFade).mul(sampleDetailH(worldXZ)));
      });
    }
    vWorldXZ.assign(worldXZ);
    vH.assign(h);
    const hOut = h.toVar();
    if (opts.baseCell < 0.07 && opts.clayRelief) {
      const L0 = floorLayers[0];
      if (L0 && L0.hasHeight) If(cellL.lessThan(0.07), () => {
        const near = float(1.0).sub(smoothstep(4.0, 5.6, length(worldXZ.sub(cameraPosition.xz))));
        If(near.greaterThan(0.001), () => {
          const b = bareAtVert(worldXZ);
          If(b.greaterThan(0.001), () => {
            const d = floorBlend(floorHex(worldXZ, L0, true), (t) => t.nh.z);
            let keep = b.mul(float(1.0).sub(driftAt(worldXZ))).mul(near);
            for (let i = 1; i < floorLayers.length; i++) keep = keep.mul(float(1.0).sub(floorWeight(worldXZ, floorLayers[i])));
            hOut.addAssign(d.sub(L0.top).mul(L0.depth).mul(keep));
          });
        });
      });
      else if (!L0) If(cellL.lessThan(0.07), () => {
        const near = float(1.0).sub(smoothstep(4.0, 5.6, length(worldXZ.sub(cameraPosition.xz))));
        If(near.greaterThan(0.001), () => {
          const b = bareAtVert(worldXZ);
          If(b.greaterThan(0.001), () => {
            const cp = clayPan(worldXZ, cellL.mul(0.3));
            const inA = float(1.0).sub(smoothstep(cp.wA.mul(0.45), cp.wA, cp.A.x));
            const lipA = smoothstep(cp.wA, cp.wA.add(0.03), cp.A.x).mul(float(1.0).sub(smoothstep(cp.wA.add(0.03), cp.wA.add(0.2), cp.A.x)));
            const inB = float(1.0).sub(smoothstep(cp.wB.mul(0.4), cp.wB, cp.B.x)).mul(cp.kB);
            const depth = smoothstep(0.012, 0.05, cp.wA).mul(0.07).add(0.03);
            hOut.addAssign(lipA.mul(0.014).sub(inA.mul(depth)).sub(inB.mul(0.012)).mul(b).mul(float(1.0).sub(cp.drift)).mul(near));
          });
        });
      });
    }
    // Outer rings carry a 0..8 snap offset code in translation.y (9 = finest ring). Vertices strictly inside the
    // finer ring's footprint dip slightly below it so the front-to-back hardware Early-Z test cleanly rejects the
    // tiny 1-2 cell overlap margin with zero fragment discard and zero Z-fighting.
    const code = modelWorldMatrix[3].y;
    const ho = vec2(floor(code.div(3.0)).sub(1.0), mod(code, 3.0).sub(1.0));
    const holeDist = max(abs(morphedLoc.x.sub(ho.x)), abs(morphedLoc.y.sub(ho.y)));
    const underInner = step(holeDist, float((HALF >> 1) - 0.5)).mul(step(code, 8.5));
    hOut.subAssign(underInner.mul(cellL.mul(0.06)));
    return vec3(morphedLoc.x, hOut.sub(code), morphedLoc.y);
  })();

  // Grain flows: avalanches leave narrow tongues running straight down a slip face. Noise stretched along the
  // fall line gives the streaked look; returns roughly -1..1.
  const slipStreak = Fn(([xz]) => {
    const down = uWind;
    const u = dot(xz, vec2(down.y.negate(), down.x)), v = dot(xz, down);
    return vnoise(vec2(u.mul(4.0), v.mul(0.22)).add(6.6)).add(vnoise(vec2(u.mul(13.0), v.mul(0.5)).add(1.2)).mul(0.5));
  });

  const uNow = uniform(0), uOdo = uniform(0), uTrailOn = uniform(1), uLife = uniform(new THREE.Vector2(...opts.trailLife)), uWalker = uniform(new THREE.Vector4(0, -1e4, 0, 0.35)), t0 = performance.now() / 1000;
  // The shade a walker's body throws on the ground at its feet, in closed form: the share of the sky over a point
  // that a ball takes up (setWalker; after the ball in the same day 19). The lighting kit's contact shadows do
  // nothing on this terrain, and flat blob decals float or sink on a slope; this follows any ground.
  const walkerShade = Fn(() => {
    const d = uWalker.xyz.sub(positionWorld), l = max(length(d), 1e-3);
    return clamp(float(1.0).sub(max(d.y.div(l).mul(0.55).add(0.45), 0.0).div(pow(max(l.div(uWalker.w), 1.0), float(1.6))).mul(0.8)), 0.12, 1.0);
  });

  // Shared fragment pre-fetches: evaluated once in uniform control flow and reused across normal, color, emissive.
  const fragBase = Fn(() => {
    const xz = vWorldXZ;
    const mM = texture(macroMTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N));
    let slip = mM.z, rip = mM.w;
    if (detailMTex) {
      const dM = texture(detailMTex, uvOf(xz, uDetailOrig, uDetailCell, detail.N));
      slip = max(slip, dM.z.mul(mM.w));
      rip = rip.mul(dM.w);
    }
    const bare = bareAtFrag(xz);
    const drift = driftAt(xz);
    return vec4(bare, drift, slip, rip);
  })();
  // The walker's trail: footprints pressed into the sand, each with a low rim of sand pushed out, and a faint scuff
  // between them, kept where they were made and fading with age. (The idea, a trail kept on a grid and read back as
  // a height, is from the rolling ball in mrdoob's Codevember 2026, day 19, MIT; this one holds a walker's prints.)
  // A square grid of cells, wrapped (cell number modulo the grid's size), so it follows the walker anywhere with no
  // path laid in advance. Each cell remembers one pass of the walker: how far to the side of it the cell's middle
  // lies (m, signed), how far the walker had walked by then (m), when (s), and, packed into one number, which tile
  // of the wrap the cell belongs to (so it is never read a tile's width from where it was written) and which way
  // the walker was heading. walk() fills it on the CPU, a few hundred cells a step, with no compute pass.
  // The shader reads the four cells round a pixel, carries each one's pass to the pixel itself (a pass is a straight
  // line near the cell, so its side offset and distance are exact anywhere close by), and keeps the nearest. Two
  // trails that cross or run side by side therefore meet along the line half-way between them. (The first version
  // blended the four cells' numbers; where they belonged to different passes the blend was nonsense, and seams of
  // dots and scribbles appeared wherever the walker crossed their own trail.)
  const trailTex = opts.trail ? (() => {
    const N = opts.trailSize, d = new Float32Array(N * N * 4).fill(-1);
    const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true;
    return t;
  })() : null;
  // The prints at a world position, where `sand` says how much loose sand there is to take them: for the terrain,
  // and for the sand banked round rocks and plants (sandMounds), which the walker crosses as well.
  const trailAt = (xz, sand) => Fn(() => {
    const TN = opts.trailSize, STRIDE = 1.4, DEEP = 0.02;
    const out = vec3(0.0).toVar(), far = length(xz.sub(cameraPosition.xz));
    If(uTrailOn.mul(step(far, 16.0)).mul(sand).greaterThan(0.01), () => {
      const g = xz.div(opts.trailCell).sub(0.5), b = floor(g), w = g.sub(b);
      const best = vec3(10.0, 0.0, -1e5).toVar(), head = vec2(1.0, 0.0).toVar(); // (side offset, distance walked, time) and heading
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const c = b.add(vec2(i, j)), tile = floor(c.div(TN)), t = textureLoad(trailTex, ivec2(c.sub(tile.mul(TN))));
        const id = floor(t.w.div(4096.0)), ang = t.w.sub(id.mul(4096.0)).mul(Math.PI / 2048), hd = vec2(cos(ang), sin(ang));
        const r = w.sub(vec2(i, j)).mul(opts.trailCell), side = t.x.add(r.y.mul(hd.x)).sub(r.x.mul(hd.y));
        const ok = step(abs(id.sub(mod(tile.x, 64.0).mul(64.0).add(mod(tile.y, 64.0)))), 0.5).mul(step(abs(side), abs(best.x)));
        best.assign(mix(best, vec3(side, t.y.add(dot(r, hd)), t.z), ok));
        head.assign(mix(head, hd, ok));
      }
      // Edges a little ragged, each print its own: all alike they looked stamped.
      const n1 = fine(xz, 7, 2.7).mul(0.012), n2 = fine(xz, 11, 9.3).mul(0.01), n3 = fine(xz, 3, 5.9).mul(0.1).add(1.0);
      // The sand's height (x, in units of DEEP) at a side offset and a distance along the trail, and how far
      // inside a print that is (y). One foot: a dish 34 cm long and 17 wide, a little narrower at the arch, its
      // sides slumped (loose sand does not hold an edge), with a low rim just outside it. Left and right
      // alternate. (At 12 cm wide and 2.8 cm deep, as at first, they looked like knife cuts from a few metres off.)
      const H = (d, sd) => {
        const print = (foot, phase) => {
          const along = fract(sd.div(STRIDE).add(phase)).sub(0.5).mul(STRIDE).add(n1), across = d.sub(foot * 0.11).add(n2);
          const arch = along.div(0.06), waist = float(1.0).sub(exp(arch.mul(arch).negate()).mul(0.16));
          const r = length(vec2(along.div(0.17), across.div(waist.mul(0.085)))).mul(n3);
          const dish = float(1.0).sub(smoothstep(0.0, 1.15, r));
          return vec2(smoothstep(0.75, 1.1, r).mul(float(1.0).sub(smoothstep(1.1, 1.6, r))).mul(0.2).sub(dish), dish);
        };
        const a = print(1, 0.0), c = print(-1, 0.5), scuff = exp(d.mul(d).div(-0.02)).mul(0.1);
        return vec2(a.x.add(c.x).sub(scuff), max(max(a.y, c.y), scuff));
      };
      // Not yet reached by the walker (a cell knows its pass a little beyond where the walker has got to), too
      // old, too far from the eye, or not on sand: nothing.
      const there = float(1.0).sub(smoothstep(uLife.x, uLife.y, uNow.sub(best.z))).mul(step(best.y, uOdo)).mul(float(1.0).sub(smoothstep(11.0, 16.0, far))).mul(sand);
      // The slope: how the height changes across and along the trail, turned to world x and z by the heading.
      // (No screen derivatives: they may not be taken inside a branch.)
      const e = 0.015, h0 = H(best.x, best.y), da = H(best.x.add(e), best.y).x.sub(h0.x), db = H(best.x, best.y.add(e)).x.sub(h0.x);
      out.assign(vec3(db.mul(head.x).sub(da.mul(head.y)).mul(DEEP / e), da.mul(head.x).add(db.mul(head.y)).mul(DEEP / e), h0.y).mul(there));
    });
    return out; // (slope along x, slope along z, how far inside a print)
  })();
  // Sand takes prints; the hard floor does not, except where a sheet of loose sand lies over it.
  const trailEval = trailTex ? trailAt(vWorldXZ, float(1.0).sub(fragBase.x.mul(float(1.0).sub(smoothstep(0.35, 0.65, fragBase.y))))) : null;
  // Single-pass bare-gated hex-tiled floor evaluation: computes both albedo and slope+height in one floorHex pass,
  // skipped completely on pure sand dunes (bare <= 0.001). Explicit dFdx/dFdy are computed before the branch so
  // textureSampleGrad remains valid in non-uniform control flow.
  const floorEval = floorLayers.length ? Fn(() => {
    const xz = vWorldXZ, bare = fragBase.x;
    const dxXZ = dFdx(xz), dyXZ = dFdy(xz);
    const far = smoothstep(0.01, 0.08, max(abs(dxXZ.x).add(abs(dyXZ.x)), abs(dxXZ.y).add(abs(dyXZ.y))));
    const outCol = vec3(0.0).toVar(), outNrm = vec3(0.0, 0.0, 0.8).toVar();
    If(bare.greaterThan(0.001), () => {
      const wide = far.mul(0.1).add(0.06);
      floorLayers.forEach((L, i) => {
        const taps = floorHex(xz, L, false, dxXZ, dyXZ);
        const h = floorBlend(taps, (t) => t.nh.z);
        const col = floorBlend(taps, (t) => t.at(floorAlb).rgb);
        const slp = L.hasNormal ? floorBlend(taps, (t) => tapSlope(L, t)) : vec2(0.0);
        if (!i) {
          outCol.assign(col);
          outNrm.assign(vec3(slp, h));
        } else {
          const n = vnoise(xz.mul(0.035).add(L.seed)).mul(0.5).add(0.5).add(vnoise(xz.mul(0.17).add(L.seed + 3.1)).mul(0.06));
          const w = smoothstep(float(1 - L.cover).sub(wide), float(1 - L.cover).add(wide), n.add(h.sub(0.5).mul(0.22).mul(float(1.0).sub(far))));
          outCol.assign(mix(outCol, col, w));
          outNrm.assign(mix(outNrm, vec3(slp, h), w));
        }
      });
    });
    return FloorOut({ col: outCol, nrm: outNrm });
  })() : null;

  const shadeNormal = Fn(() => {
    const xz = vWorldXZ;
    const fwX = fwidth(xz.x), fwY = fwidth(xz.y), fwN = sqrt(fwX.mul(fwY));
    const mM = texture(macroMTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N));
    let gM = texture(macroGTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N)).bias(mM.z.mul(2.0)).xy;
    if (morphGTex) gM = mix(gM, texture(morphGTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N)).xy, uMorphAlpha);
    const gx = gM.x.toVar(), gz = gM.y.toVar();
    const ripMask = fragBase.w.toVar(), slipM = fragBase.z;

    if (detailMTex) {
      const dM = texture(detailMTex, uvOf(xz, uDetailOrig, uDetailCell, detail.N));
      const gD = texture(detailGTex, uvOf(xz, uDetailOrig, uDetailCell, detail.N)).bias(dM.z.mul(2.0)).xy;
      const g = mM.y.mul(uDetailGain);
      gx.addAssign(gD.x.mul(g));
      gz.addAssign(gD.y.mul(g));
    }

    // Two octaves of wind-scour undulations (fine octave gated by distance).
    const uFade = float(1.0).sub(smoothstep(0.3, 0.9, fwX.mul(1.1)));
    If(ripMask.greaterThan(0.001), () => {
      const loX = vnoise(xz.mul(0.21).add(5.9)).mul(0.012).toVar();
      const loZ = vnoise(xz.mul(0.21).add(17.5)).mul(0.012).toVar();
      If(uFade.greaterThan(0.001), () => {
        loX.addAssign(vnoise(xz.mul(1.1).add(11.3)).mul(0.012).mul(uFade));
        loZ.addAssign(vnoise(xz.mul(1.1).add(31.1)).mul(0.012).mul(uFade));
      });
      gx.addAssign(loX.mul(ripMask));
      gz.addAssign(loZ.mul(ripMask));
    });
    // Footprint pits along winding trails, gated when trample is 0 or too far to resolve.
    const dFadeA = float(1.0).sub(smoothstep(0.35, 1.2, fwX.mul(2.1))), dFadeB = float(1.0).sub(smoothstep(0.35, 1.2, fwX.mul(3.4)));
    const dNear = uTrample.mul(ripMask);
    If(dNear.mul(dFadeA).greaterThan(0.001), () => {
      const dA = dimples(xz, 1.4, 3.0);
      const dx = dA.x.mul(dFadeA).toVar(), dz = dA.y.mul(dFadeA).toVar();
      If(dFadeB.greaterThan(0.001), () => {
        const dB = dimples(xz, 2.3, 57.0);
        dx.addAssign(dB.x.mul(dFadeB)); dz.addAssign(dB.y.mul(dFadeB));
      });
      gx.addAssign(dx.mul(dNear)); gz.addAssign(dz.mul(dNear));
    });
    if (trailEval) { gx.addAssign(trailEval.x); gz.addAssign(trailEval.y); ripMask.mulAssign(float(1.0).sub(trailEval.z.mul(0.85))); }
    for (const L of detailLayers) {
      if (!L.normal) continue;
      const n = texture(L.normal, layerUV(xz, L)).xy.mul(2.0).sub(1.0).mul(L.normalStrength).mul(layerMask(xz, L)).mul(ripMask);
      gx.subAssign(n.x.mul(L.c).add(n.y.mul(L.s)));
      gz.subAssign(n.y.mul(L.c).sub(n.x.mul(L.s)));
    }
    const bare = fragBase.x, drift = fragBase.y;
    if (floorEval) {
      const fn = floorEval.get('nrm');
      const driftCov = sandCover(drift.mul(0.95), fn.z);
      const fl = fn.xy.mul(float(1.0).sub(sandCover(float(1.0).sub(bare), fn.z))).mul(float(1.0).sub(driftCov));
      gx.addAssign(fl.x); gz.addAssign(fl.y);
      ripMask.assign(max(ripMask, driftCov.mul(bare)));
    } else {
      If(bare.greaterThan(0.001), () => {
        const cp = clayPan(xz, fwX);
        const bareN = bare.mul(float(1.0).sub(cp.drift));
        const relief = (c, w, k, wall, curl) => {
          const inWall = float(1.0).sub(smoothstep(w.mul(0.5), w, c.x)).mul(smoothstep(0.0, w.mul(0.5), c.x));
          const lip = smoothstep(w, w.add(0.02), c.x).mul(float(1.0).sub(smoothstep(w.add(0.02), w.add(0.16), c.x)));
          return c.zw.mul(lip.mul(curl).sub(inWall.mul(wall))).mul(k);
        };
        const kP = float(1.0).sub(smoothstep(0.2, 0.6, fwX.mul(13.0))), kQ = float(1.0).sub(smoothstep(0.2, 0.6, fwX.mul(41.0)));
        const pit = vec2(fine(xz, 13, 3.9), fine(xz, 13, 14.2)).mul(0.07).mul(kP).add(vec2(fine(xz, 41, 6.1), fine(xz, 41, 19.8)).mul(0.06).mul(kQ));
        const rc = relief(cp.A, cp.wA, cp.kA, 1.6, 0.22).add(relief(cp.B, cp.wB, cp.kB, 0.8, 0.1)).add(pit).mul(bareN);
        gx.addAssign(rc.x); gz.addAssign(rc.y);
      });
    }
    gx.addAssign(pixelGrain(xz, fwN, 2.6, 5.1).mul(0.012));
    gz.addAssign(pixelGrain(xz, fwN, 2.6, 77.7).mul(0.012));
    const rippleSlope = float(1.0).sub(smoothstep(0.18, 0.5, length(vec2(gx, gz))));
    const nSurf = normalize(vec3(gx.negate(), float(1.0), gz.negate()));
    const w3 = vec3(uWind.x, float(0.0), uWind.y);
    const wTan = normalize(w3.sub(nSurf.mul(dot(w3, nSurf))));
    const windPerp = vec2(uWind.y.negate(), uWind.x);
    // Compute fwidth of the unwarped phase in uniform control flow, then skip all 5 vnoise + trig ops when aa == 0.
    const acrossBase = dot(xz, uWind).mul(uRipK);
    const fwRip = fwidth(acrossBase);
    const ripWeight = uRipGain.mul(ripMask).mul(rippleSlope);
    const dRip = float(0.0).toVar();
    const addRippleOctave = (scale, seed, gain) => {
      const aa = float(1.0).sub(smoothstep(0.3, 1.5, fwRip.div(scale)));
      If(aa.mul(ripWeight).greaterThan(0.001), () => {
        const q = xz.div(scale), across = dot(q, uWind), along = dot(q, windPerp);
        const warp = vnoise(q.mul(0.22).add(seed)).mul(7.0).add(vnoise(q.mul(0.9).add(seed + 7.3)).mul(2.6));
        const fork = vnoise(vec2(across.mul(uRipK).mul(0.06), along.mul(uRipK).mul(0.008)).add(seed + 4.2)).mul(4.5);
        const veer = vnoise(q.mul(0.12).add(seed + 21.7)).mul(120.0);
        const phase = across.mul(uRipK).add(warp).add(fork).add(veer);
        const across2 = dot(q, vec2(uWind.x.mul(0.97).sub(uWind.y.mul(0.242)), uWind.y.mul(0.97).add(uWind.x.mul(0.242))));
        const phase2 = across2.mul(uRipK).mul(0.855).add(warp.mul(0.8)).add(veer.mul(0.9)).add(seed + 1.9);
        const patch = scale > 1
          ? smoothstep(-0.25, 0.35, vnoise(xz.mul(0.045 / scale * 4.0).add(seed + 3.7)))
          : vnoise(xz.mul(0.08).add(3.7)).mul(0.3).add(0.8);
        const skew = cos(phase.add(sin(phase).mul(0.85)));
        dRip.addAssign(skew.mul(1.25).add(cos(phase2).mul(0.45)).mul(gain).mul(aa).mul(patch));
      });
    };
    addRippleOctave(1, 0.0, 1.0);
    addRippleOctave(4.7, 13.1, 0.22);
    addRippleOctave(22.0, 29.4, 0.09);
    dRip.mulAssign(ripWeight);
    // Fine grain bumps: gated so distant pixels skip all 4 fine() evaluations.
    const gA = float(1.0).sub(smoothstep(0.25, 0.8, fwX.mul(55.0)));
    const gB = float(1.0).sub(smoothstep(0.25, 0.8, fwX.mul(260.0)));
    const grainN = vec3(0.0).toVar();
    If(gA.greaterThan(0.001), () => {
      grainN.x.addAssign(fine(xz, 55, 1.3).mul(gA).mul(0.05));
      grainN.z.addAssign(fine(xz, 55, 6.9).mul(gA).mul(0.05));
    });
    If(gB.greaterThan(0.001), () => {
      grainN.x.addAssign(fine(xz, 260, 8.1).mul(gB).mul(0.07));
      grainN.z.addAssign(fine(xz, 260, 2.4).mul(gB).mul(0.07));
    });
    // Clumps: sand grains of a kind lie together and pack unevenly, a patchiness of slope and colour 3 mm and
    // 9 mm across. It is what reads as sand from a step away, where single grains are too small to see and
    // the ripples too big to matter. Smooth noise, so there are no cells to look pixelated, and each size
    // fades out once a pixel is wider than a clump and a half, so it cannot shimmer. (After mrdoob's
    // Codevember 2026, day 19, MIT; options.clumps, 0 = off.)
    const cl9 = float(1.0).sub(smoothstep(0.5, 1.5, fwN.div(0.009))), cl3 = float(1.0).sub(smoothstep(0.5, 1.5, fwN.div(0.003)));
    If(uClump.mul(cl9).greaterThan(0.001), () => {
      grainN.x.addAssign(fine(xz, 111, 21.3).mul(cl9).mul(uClump).mul(0.12));
      grainN.z.addAssign(fine(xz, 111, 47.9).mul(cl9).mul(uClump).mul(0.12));
      If(cl3.greaterThan(0.001), () => {
        grainN.x.addAssign(fine(xz, 333, 9.4).mul(cl3).mul(uClump).mul(0.12));
        grainN.z.addAssign(fine(xz, 333, 61.8).mul(cl3).mul(uClump).mul(0.12));
      });
    });
    // Slip-face streaks: gated so ~85% of non-slip pixels skip slipStreak completely.
    const sFade = float(1.0).sub(smoothstep(0.2, 0.7, fwX.mul(4.0)));
    const streakN = vec3(0.0).toVar();
    If(slipM.mul(sFade).greaterThan(0.001), () => {
      const sAcross = normalize(vec2(gz.negate(), gx).add(vec2(1e-5, 0.0)));
      const sTilt = slipStreak(xz).mul(0.03).mul(slipM).mul(sFade);
      streakN.assign(vec3(sAcross.x.mul(sTilt), float(0.0), sAcross.y.mul(sTilt)));
    });
    const nFinal = normalize(nSurf.sub(wTan.mul(dRip)).add(grainN).add(streakN));
    return normalize(cameraViewMatrix.mul(vec4(nFinal, 0.0)).xyz);
  })();

  const shadeColor = Fn(() => {
    const xz = vWorldXZ;
    const fw = fwidth(xz.x), fwN = sqrt(fw.mul(fwidth(xz.y)));
    const bare = fragBase.x, drift = fragBase.y, slip = fragBase.z;
    const fFine = float(1.0).sub(smoothstep(0.3, 0.9, fw.mul(1.9)));
    const tone = vnoise(xz.mul(0.006).add(9.1)).mul(0.05)
      .add(vnoise(xz.mul(0.05).add(14.7)).mul(0.035))
      .add(vnoise(xz.mul(0.35).add(2.1)).mul(0.02)).add(1.0).toVar();
    If(fFine.greaterThan(0.001), () => { tone.addAssign(vnoise(xz.mul(1.9).add(6.3)).mul(0.015).mul(fFine)); });
    const sp = float(1.0).sub(smoothstep(0.25, 0.8, fw.mul(320.0)));
    const speckBase = float(1.0).toVar();
    If(sp.greaterThan(0.001), () => { speckBase.addAssign(fine(xz, 320, 4.4).mul(0.16).mul(sp)); });
    // The clumps' colour (their slope is in shadeNormal): a clump of darker or paler grains.
    const clC = float(0.0).toVar();
    const cl9 = float(1.0).sub(smoothstep(0.5, 1.5, fwN.div(0.009))), cl3 = float(1.0).sub(smoothstep(0.5, 1.5, fwN.div(0.003)));
    If(uClump.mul(cl9).greaterThan(0.001), () => {
      clC.addAssign(fine(xz, 111, 73.1).mul(cl9));
      If(cl3.greaterThan(0.001), () => { clC.addAssign(fine(xz, 333, 15.7).mul(cl3)); });
    });
    const speck = speckBase.mul(pixelGrain(xz, fwN, 2.2, 61.3).mul(0.02).add(pixelGrain(xz, fwN, 7.0, 13.9).mul(0.012)).add(1.0)).mul(clC.mul(uClump).mul(0.16).add(1.0));
    const sFade = float(1.0).sub(smoothstep(0.2, 0.7, fw.mul(4.0)));
    const streak = float(1.0).toVar();
    If(slip.mul(sFade).greaterThan(0.001), () => { streak.addAssign(slipStreak(xz).mul(0.1).mul(slip).mul(sFade)); });
    const hueN = vnoise(xz.mul(0.013).add(3.3)).add(vnoise(xz.mul(0.08).add(9.9)).mul(0.5));
    const hue = vec3(hueN.mul(0.05).add(1.0), float(1.0), hueN.mul(-0.09).add(1.0));
    let sandOut = mix(vec3(colors.sand), vec3(colors.slip), slip).mul(hue).mul(streak).mul(speck);
    if (trailEval) sandOut = sandOut.mul(float(1.0).sub(trailEval.z.mul(0.06))); // freshly turned sand is a little darker
    for (const L of detailLayers) {
      if (!L.albedo) continue;
      const uvL = layerUV(xz, L);
      const ratio = texture(L.albedo, uvL).rgb.div(max(texture(L.albedo, uvL).level(20.0).rgb, vec3(0.02)));
      sandOut = sandOut.mul(mix(vec3(1.0), ratio, layerMask(xz, L).mul(L.strength)));
    }
    if (floorEval) {
      const out = sandOut.toVar();
      const L0 = floorLayers[0];
      const fcCol = floorEval.get('col'), fcH = floorEval.get('nrm').z;
      const covDrift = sandCover(drift.mul(0.95), fcH);
      const covBare = sandCover(float(1.0).sub(bare), fcH);
      If(bare.greaterThan(0.001), () => {
        let ground = fcCol;
        const sandFill = vec3(colors.sand).mul(speck);
        if (L0.hasHeight) {
          const inCrack = float(1.0).sub(smoothstep(L0.top - 0.45, L0.top - 0.2, fcH));
          ground = mix(ground, sandFill.mul(0.8), inCrack.mul(0.4));
        }
        ground = mix(ground, sandFill, covDrift);
        out.assign(mix(ground, sandOut, covBare));
      });
      return out.mul(tone).mul(walkerShade());
    }
    const out = sandOut.toVar();
    If(bare.greaterThan(0.001), () => {
      const cp = clayPan(xz, fw);
      const inA = float(1.0).sub(smoothstep(cp.wA.mul(0.6), cp.wA, cp.A.x)).mul(cp.kA);
      const inB = float(1.0).sub(smoothstep(cp.wB.mul(0.4), cp.wB, cp.B.x)).mul(cp.kB);
      const lum = dot(vec3(colors.bedrock), vec3(0.3, 0.55, 0.15));
      const chalk = fine(xz, 37, 5.5).mul(0.05).mul(float(1.0).sub(smoothstep(0.2, 0.6, fw.mul(37.0)))).add(fine(xz, 5, 9.2).mul(0.05).mul(cp.kB)).add(1.0);
      const damp = vnoise(xz.mul(0.19).add(13.1)).mul(0.09).add(vnoise(xz.mul(0.02).add(6.6)).mul(0.07));
      const plate = mix(vec3(colors.bedrock), vec3(lum).mul(vec3(1.0, 0.93, 0.8)), 0.8).mul(1.5)
        .mul(chalk).mul(damp.add(1.0))
        .mul(mix(float(1.0), cp.A.y.mul(0.14).add(0.93), cp.kA)).mul(mix(float(1.0), cp.B.y.mul(0.08).add(0.96), cp.kB))
        .mul(float(1.0).sub(float(1.0).sub(smoothstep(cp.wA, cp.wA.add(0.1), cp.A.x)).mul(0.1).mul(cp.kA)));
      const sandFill = vec3(colors.sand).mul(speck);
      const wide = smoothstep(0.025, 0.05, cp.wA);
      const crackA = mix(plate.mul(0.3), sandFill.mul(0.7), wide);
      let ground = mix(plate, plate.mul(0.5), inB.mul(0.7));
      ground = mix(ground, crackA, inA);
      ground = mix(ground, sandFill, cp.drift.mul(0.92));
      out.assign(mix(sandOut, ground, bare));
    });
    return out.mul(tone).mul(walkerShade());
  })();

  // Dune shadow for objects standing on the terrain (rocks, bushes, trees, grass, mounds): 1 hardware-bilinear
  // lookup on the precomputed macro horizon map (0 loops, 0 pow) when WebGPU horizon compute is available, with
  // a compact multiplicative fallback when created without a WebGPU renderer.
  const shadowNode = opts.farShadow ? (canHoriz ? Fn(([p]) => {
    const tap = texture(horizA, uvOf(p.xz, uMacroOrig, uMacroCell, macro.N)).level(0.0);
    const distM = tap.y.mul(uMacroCell);
    // Reference against max(macroH, p.y) so objects/mounds sitting in detail-dune troughs (where detailH < 0
    // puts p.y below macroH) match the sunlit terrain instead of false-shadowing pitch black.
    const refY = max(tap.z, p.y);
    const occ = tap.x.sub(refY.add(uMacroCell.mul(0.35))).div(distM.mul(0.007).add(0.14));
    return float(1.0).sub(clamp(occ, 0.0, 1.0));
  }) : Fn(([p]) => {
    const hl = max(length(uSun.xz), 1e-3), dir = uSun.xz.div(hl), rise = uSun.y.div(hl);
    const refY = max(sampleMacroH(p.xz), p.y);
    const occ = float(0).toVar(), t = uMacroCell.mul(1.5).toVar();
    Loop(14, () => {
      occ.assign(max(occ, sampleMacroH(p.xz.add(dir.mul(t))).sub(refY.add(uMacroCell.mul(0.35)).add(rise.mul(t))).div(t.mul(0.007).add(0.14))));
      t.mulAssign(1.6);
    });
    return float(1.0).sub(clamp(occ, 0.0, 1.0));
  })) : null;

  // Terrain dune shadow evaluated ONCE per fragment via applyDuneShadow (never duplicated across CSM cascades)
  // and shared with the glints: one filtered tap of the horizon map for the big dunes (kilometre reach) and a
  // short march over the small ones, eight steps at fixed distances from 1 to 66 m, fading out 5 to 12 km from
  // the eye. (The distances were dithered per pixel until 2026-12-02: with no temporal filter to average it,
  // the dither drew a fine hatching along the far edge of every small dune's shadow at a low sun.)
  const terrainLit = opts.farShadow ? Fn(() => {
    const xz = vWorldXZ;
    const viewD = length(cameraPosition.sub(positionWorld));
    const soft = max(viewD.sub(250.0), 0.0).mul(uShadowSoften).add(1.0);
    const occ = float(0).toVar();
    if (canHoriz) {
      // Two taps half a macro cell perpendicular to the sun direction smooth the grid staircase along
      // diagonal dune brinks at low sun (matching the baseline's cross-ray dual taps without a loop).
      const perp = vec2(uHDir.y.negate(), uHDir.x).mul(uMacroCell.mul(0.5));
      const tapA = texture(horizA, uvOf(xz.add(perp), uMacroOrig, uMacroCell, macro.N)).level(0.0);
      const tapB = texture(horizA, uvOf(xz.sub(perp), uMacroOrig, uMacroCell, macro.N)).level(0.0);
      const occAt = (tp) => clamp(tp.x.sub(tp.z.add(uMacroCell.mul(0.35))).div(tp.y.mul(uMacroCell).mul(0.007).add(0.14).mul(soft)), 0.0, 1.0);
      occ.assign(occAt(tapA).add(occAt(tapB)).mul(0.5));
      if (detailMTex) {
        const gainHere = texture(macroMTex, uvOf(xz, uMacroOrig, uMacroCell, macro.N)).level(0.0).y.mul(uDetailGain);
        If(viewD.lessThan(12000.0).and(gainHere.greaterThan(0.01)), () => {
          const hl = max(length(uSun.xz), 1e-3), dir = uSun.xz.div(hl), rise = uSun.y.div(hl);
          const m0 = texture(horizA, uvOf(xz, uMacroOrig, uMacroCell, macro.N)).level(0.0).z;
          const d0 = texture(detailMTex, uvOf(xz, uDetailOrig, uDetailCell, detail.N)).level(0.0).x.mul(uDetailRng).add(uDetailMin);
          const h0 = m0.add(gainHere.mul(d0));
          const near = float(0).toVar(), t = float(1.0).toVar();
          Loop(8, () => {
            const q = xz.add(dir.mul(t));
            const mQ = texture(horizA, uvOf(q, uMacroOrig, uMacroCell, macro.N)).level(0.0).z;
            const gQ = texture(macroMTex, uvOf(q, uMacroOrig, uMacroCell, macro.N)).level(0.0).y.mul(uDetailGain);
            const dQ = texture(detailMTex, uvOf(q, uDetailOrig, uDetailCell, detail.N)).level(0.0).x.mul(uDetailRng).add(uDetailMin);
            const hs = mQ.add(gQ.mul(dQ));
            near.assign(max(near, hs.sub(h0.add(0.25).add(rise.mul(t))).div(t.mul(0.07).add(0.35).mul(soft))));
            t.mulAssign(1.82);
          });
          occ.assign(max(occ, near.mul(float(1.0).sub(smoothstep(5000.0, 12000.0, viewD)))));
        });
      }
    } else {
      const hl = max(length(uSun.xz), 1e-3), dir = uSun.xz.div(hl), rise = uSun.y.div(hl);
      const dither = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
      const hM = sampleMacroH(xz), t = uMacroCell.mul(1.5).mul(pow(float(1.42), dither)).toVar();
      Loop(16, () => {
        occ.assign(max(occ, sampleMacroH(xz.add(dir.mul(t))).sub(hM.add(uMacroCell.mul(0.35)).add(rise.mul(t))).div(t.mul(0.007).add(0.14).mul(soft))));
        t.mulAssign(1.42);
      });
    }
    const depth = mix(float(1.0), uShadowFarDepth, smoothstep(2000.0, 14000.0, viewD));
    return float(1.0).sub(clamp(occ, 0.0, 1.0).mul(depth));
  })() : null;

  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0.0 });
  material.positionNode = posNode;
  material.normalNode = shadeNormal;
  material.colorNode = shadeColor;
  // Glints. A few grains have broken, mirror-like faces, far smaller than a pixel, and flash when one happens to
  // turn the light toward the eye. The sand is cut into cells about the size of a pixel's footprint on the ground
  // (two sizes, cross-faded as the footprint grows), one facet at a random place in each, tilted at random. A
  // pixel adds up the facets round it: 3 x 3 cells of the finer size and 2 x 2 of the coarser. Counted like this
  // the glints stay put on the sand and twinkle only as the view moves; sampled at a point, as they were until
  // 2026-12-02, they flickered and had to be kept within a few metres. (After John Edwards, "Sand Rendering in
  // Journey", GDC 2013, and mrdoob's Codevember 2026, day 19, MIT.)
  // The owner's three corrections to the first version (2026-12-02), each still in force:
  // 1. It was emitted light, cut only by the dune shadow, so glints shone inside the shadows of the walker and of
  //    plants. It is now light reflected from the sun (applyDuneShadow's third argument): every shadow cuts it,
  //    and it takes the light's own colour and strength, by day and by moon.
  // 2. Each glint was one hard white pixel. A facet now counts by how near it lies to the pixel's middle (a tent
  //    two pixels wide), so a glint is a soft dot shared between neighbours; it has the sand's tint, a wider lobe
  //    and less strength.
  // 3. Tilts were spread evenly up to a limit, so the field of glints stopped at a line on the ground. Most facets
  //    now lie near the surface with fewer and fewer steeper ones, a facet met at a flat angle mirrors more, and
  //    the search fades to nothing before it is skipped. It follows the shaded surface (ripples and small dunes
  //    included), not the big dunes alone, and leaves the bare floor out.
  const glint = Fn(() => {
    const xz = vWorldXZ, toEye = cameraPosition.sub(positionWorld), far = length(toEye), vd = toEye.div(far);
    // The pixel's footprint on the ground: the parallelogram of its two derivatives. (Taken out here: derivatives
    // may not be taken inside a branch.)
    const ex = dFdx(xz), ey = dFdy(xz), area = ex.x.mul(ey.y).sub(ex.y.mul(ey.x));
    const hv = normalize(vd.add(uSun)), nW = normalWorld, flat = float(1.0).sub(dot(vd, hv));
    const k = float(1.0).sub(smoothstep(20.0, 45.0, far)).mul(uSparkle).mul(smoothstep(0.4, 0.6, dot(nW, hv))).mul(float(1.0).sub(fragBase.x)).mul(terrainLit ? step(0.01, terrainLit) : 1.0);
    const out = float(0.0).toVar();
    If(k.greaterThan(0.001), () => {
      const foot = abs(area).max(1e-10), lod = log2(max(sqrt(foot), 0.0015)), level = floor(lod), between = fract(lod);
      const glitter = (off, n) => {
        const l = level.add(off), size = exp2(l), at = xz.div(size), base = floor(at.sub(n === 3 ? 0.0 : 0.5)).sub(n === 3 ? 1.0 : 0.0), fc = at.sub(base), salt = vec2(l.mul(17.3), l.mul(7.9));
        let sum = float(0.0);
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
          // (Cell numbers wrapped before hashing, and the facet's place kept relative to the pixel: kilometres
          // from the origin the cells count in millions, past what a float holds to a fraction.)
          const h = hash4(mod(base.add(vec2(i, j)), 4096.0).add(salt));
          const d = vec2(i, j).sub(fc).add(h.xy).mul(size);
          const u = ey.y.mul(d.x).sub(ey.x.mul(d.y)).div(area), w = ex.x.mul(d.y).sub(ex.y.mul(d.x)).div(area);
          const v = h.zw.mul(2.0).sub(1.0), q = dot(v, v), tilt = v.mul(q.mul(q).mul(GLINT.steep).add(GLINT.spread));
          const facet = normalize(nW.add(vec3(tilt.x, float(0.0), tilt.y)));
          sum = sum.add(max(float(1.0).sub(abs(u)), 0.0).mul(max(float(1.0).sub(abs(w)), 0.0)).mul(pow(max(dot(facet, hv), 0.0), float(GLINT.lobe))));
        }
        return sum.mul(size.mul(size)).div(foot);
      };
      out.assign(mix(glitter(1, 3), glitter(2, 2), between).mul(k).mul(flat.mul(flat).mul(0.75).add(0.25)));
    });
    const sc = vec3(colors.sand);
    return mix(vec3(1.0), sc.div(max(sc.x, max(sc.y, sc.z))), GLINT.tint).mul(out).mul(GLINT.gain);
  })();
  applyDuneShadow(material, terrainLit, glint);

  // Warm light bounced off the sand.
  material.emissiveNode = Fn(() => {
    const gT = texture(macroGTex, uvOf(vWorldXZ, uMacroOrig, uMacroCell, macro.N)).xy;
    const nBase = normalize(vec3(gT.x.negate(), float(1.0), gT.y.negate()));
    return vec3(colors.sand).mul(vec3(colors.sand)).mul(uSunCol).mul(uBounce).mul(sqrt(max(uSun.y, 0.0))).mul(float(1.7).sub(nBase.y));
  })();

  // Build 4 frustum-cullable quadrant geometries for L=0 (solid) and L>=1 (hollow core -> Early-Z, zero discard).
  const innerCore = Math.max(0, (HALF >> 1) - 2);
  const quadDefs = [[-HALF, 0, -HALF, 0], [0, HALF, -HALF, 0], [-HALF, 0, 0, HALF], [0, HALF, 0, HALF]];
  const solidQuads = quadDefs.map(([a, b, c, d]) => buildQuadGeo(a, b, c, d, false, 0, splitFlip));
  const hollowQuads = quadDefs.map(([a, b, c, d]) => buildQuadGeo(a, b, c, d, true, innerCore, splitFlip));
  const allQuads = [...solidQuads, ...hollowQuads];
  const updateQuadBounds = () => {
    const [mn, mx] = fieldMinMax(curMacro);
    macroSpan = Math.max(10, mx - mn);
    const dPad = curDetail ? Math.abs(opts.detailGain) * 15 : 0;
    setQuadBounds(allQuads, mn - dPad, mx + dPad);
  };
  updateQuadBounds();

  const mesh = new THREE.Group();
  mesh.name = 'dune-clipmap';
  const rings = [];
  for (let L = 0; L < levels; L++) {
    const cellL = opts.baseCell * 2 ** L;
    const rg = new THREE.Group();
    rg.scale.set(cellL, 1, cellL);
    const qs = L === 0 ? solidQuads : hollowQuads;
    for (let q = 0; q < 4; q++) {
      const m = new THREE.Mesh(qs[q], material);
      m.frustumCulled = true;
      m.receiveShadow = true;
      m.castShadow = false;
      m.renderOrder = L; // front-to-back order maximizes hardware Early-Z rejection
      rg.add(m);
    }
    mesh.add(rg);
    rings.push({ mesh: rg, cell: cellL });
  }

  function update(camera) {
    uNow.value = performance.now() / 1000 - t0;
    if (horizDirty) bakeHorizon();
    let px = 0, pz = 0;
    for (let L = 0; L < levels; L++) {
      const c = rings[L].cell, sx = Math.round(camera.position.x / (2 * c)) * 2 * c, sz = Math.round(camera.position.z / (2 * c)) * 2 * c;
      rings[L].mesh.position.set(sx, L ? (Math.round((px - sx) / c) + 1) * 3 + Math.round((pz - sz) / c) + 1 : 9, sz);
      px = sx; pz = sz;
    }
  }

  // dark: how far into the night it is, 0 (day) to 1 (night); the glints move from their day strength to their
  // night strength with it.
  let sparkDay = opts.sparkle, sparkNight = opts.sparkleNight, dark = 0;
  const setSpark = () => { uSparkle.value = sparkDay + (sparkNight - sparkDay) * dark; };
  function setSun(dir, color, night = dark) {
    uSun.value.copy(dir).normalize();
    if (color) uSunCol.value.copy(color);
    dark = Math.min(1, Math.max(0, +night || 0)); setSpark();
    bakeHorizon();
  }
  function setSparkle(day, night = sparkNight) { sparkDay = day; sparkNight = night; setSpark(); }
  // Call with the walker's position every frame: presses prints into the trail as they go. A jump of more than
  // 3 m starts a new trail. (Whether there is sand to take a print is the shader's business: it knows the sand
  // sheets on the hard floor, which sandDepthAt does not.)
  let tLast = null, tOdo = 0;
  function walk(x, z) {
    if (!trailTex) return;
    if (!tLast) { tLast = [x, z]; return; }
    const dx = x - tLast[0], dz = z - tLast[1], len = Math.hypot(dx, dz);
    if (len < 0.05) return;
    const from = tLast, s0 = tOdo;
    tLast = [x, z]; uOdo.value = tOdo += len;
    if (len > 3) return;
    const N = opts.trailSize, c = opts.trailCell, R = 0.45, hx = dx / len, hz = dz / len, d = trailTex.image.data, now = performance.now() / 1000 - t0;
    const ang = Math.round(Math.atan2(hz, hx) * 2048 / Math.PI) & 4095, m64 = (v) => ((v % 64) + 64) % 64;
    const x0 = Math.floor((Math.min(x, from[0]) - R) / c), x1 = Math.floor((Math.max(x, from[0]) + R) / c), z0 = Math.floor((Math.min(z, from[1]) - R) / c), z1 = Math.floor((Math.max(z, from[1]) + R) / c);
    for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) {
      // (Only the cells beside this step, not those beyond its ends.)
      const px = (cx + 0.5) * c - from[0], pz = (cz + 0.5) * c - from[1], h = (px * hx + pz * hz) / len, side = pz * hx - px * hz;
      if (h < -0.5 * c / len || h > 1 + 0.5 * c / len || Math.abs(side) > R) continue;
      const tx = Math.floor(cx / N), tz = Math.floor(cz / N), id = m64(tx) * 64 + m64(tz), k = ((cz - tz * N) * N + cx - tx * N) * 4;
      // The nearer pass stays, unless the one there is another tile's or more than a few seconds old.
      if (Math.floor(d[k + 3] / 4096) === id && now - d[k + 2] < 4 && Math.abs(d[k]) + 0.02 < Math.abs(side)) continue;
      d[k] = side; d[k + 1] = s0 + len * h; d[k + 2] = now; d[k + 3] = id * 4096 + ang;
    }
    const dev = renderer?.backend?.device, td = dev && renderer.backend.get?.(trailTex);
    const gpuTex = td && !td.isDefaultTexture && td.texture?.height === N ? td.texture : null;
    if (gpuTex) {
      const rb = N * 16, r0 = ((z0 % N) + N) % N, h = Math.min(N, z1 - z0 + 1);
      const put = (y, rows) => dev.queue.writeTexture({ texture: gpuTex, origin: { x: 0, y, z: 0 } }, d, { offset: y * rb, bytesPerRow: rb }, { width: N, height: rows, depthOrArrayLayers: 1 });
      if (r0 + h <= N) put(r0, h); else { put(r0, N - r0); put(0, h - (N - r0)); }
    } else {
      trailTex.needsUpdate = true;
    }
  }
  /** Where the walker stands (the middle of a ball of radius r at its feet), for the shade it throws on the ground. Park it far below to remove it. */
  function setWalker(x, y, z, r = 0.35) { uWalker.value.set(x, y, z, r); }
  function setTrail(on) { uTrailOn.value = on ? 1 : 0; }
  /** Seconds after which a print starts to fade, and is gone (wind fills prints in: shorten it as the wind rises). */
  function setTrailLife(a, b) { uLife.value.set(a, b); }
  function setClumps(v) { uClump.value = v; }
  function setTrample(v) { uTrample.value = v; }
  function sandDepthAt(x, z) { return sampleCpu(bareArr, curMacro, x, z); }

  function updateField(nextMacro, nextDetail = curDetail) {
    curMacro = nextMacro;
    morphTarget = null;
    uMorphAlpha.value = 0;
    macroHTex.image.data.set(nextMacro.height);
    macroHTex.needsUpdate = true;
    fillGrad(nextMacro, macroGTex.image.data);
    macroGTex.needsUpdate = true;
    if (gainTex) { fillDetailGain(nextMacro, gainArr, opts.detailErode); gainTex.needsUpdate = true; }
    fillBare(nextMacro, bareArr); bareTex.needsUpdate = true;
    fillMacroPack(nextMacro, bareArr, gainArr, macroMTex.image.data);
    macroMTex.needsUpdate = true;
    uMacroCell.value = nextMacro.cellSize;
    uMacroOrig.value.set(...(nextMacro.origin || [0, 0]));
    if (nextDetail && detailHTex) {
      curDetail = nextDetail;
      detailHTex.image.data.set(nextDetail.height);
      detailHTex.needsUpdate = true;
      const [mn, rng] = fillDetailPack(nextDetail, detailMTex.image.data);
      uDetailMin.value = mn; uDetailRng.value = rng;
      detailMTex.needsUpdate = true;
      fillGrad(nextDetail, detailGTex.image.data);
      detailGTex.needsUpdate = true;
      uDetailCell.value = nextDetail.cellSize;
      uDetailOrig.value.set(...(nextDetail.origin || [0, 0]));
    }
    updateQuadBounds();
    horizDirty = true;
  }

  function setMorphTarget(nextMacro) {
    if (!morphHTex) throw new Error('Enable options.morphable to morph between dune states');
    morphTarget = nextMacro;
    morphHTex.image.data.set(nextMacro.height);
    morphHTex.needsUpdate = true;
    fillGrad(nextMacro, morphGTex.image.data);
    morphGTex.needsUpdate = true;
    horizDirty = true;
  }

  function setMorphAlpha(alpha) {
    const next = Math.max(0, Math.min(1, alpha));
    if (next !== uMorphAlpha.value) { uMorphAlpha.value = next; horizDirty = true; }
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

  function normalAt(x, z, out = null) {
    const e = curDetail ? curDetail.cellSize : curMacro.cellSize;
    const hl = heightAt(x - e, z), hr = heightAt(x + e, z);
    const hd = heightAt(x, z - e), hu = heightAt(x, z + e);
    if (hl === null || hr === null || hd === null || hu === null) {
      if (out) { out[0] = 0; out[1] = 1; out[2] = 0; return out; }
      return [0, 1, 0];
    }
    const dx = (hr - hl) / (2 * e), dz = (hu - hd) / (2 * e);
    const inv = 1 / Math.hypot(dx, 1, dz);
    if (out) { out[0] = -dx * inv; out[1] = inv; out[2] = -dz * inv; return out; }
    return [-dx * inv, inv, -dz * inv];
  }

  function maskAt(x, z, out = null) {
    const m = curMacro.maskAt(x, z);
    if (!m) return null;
    let slip = m.slip, ripple = m.ripple;
    if (curDetail) {
      const d = curDetail.maskAt(x, z);
      if (d) { slip = Math.max(slip, d.slip * ripple); ripple *= d.ripple; }
    }
    if (out) { out.nx = m.nx; out.ny = m.ny; out.nz = m.nz; out.slip = slip; out.ripple = ripple; return out; }
    return { nx: m.nx, ny: m.ny, nz: m.nz, slip, ripple };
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
    allQuads.forEach((g) => g.dispose());
    material.dispose();
    macroHTex.dispose();
    macroMTex.dispose();
    macroGTex.dispose();
    if (gainTex) gainTex.dispose();
    bareTex.dispose();
    if (ownsFloorTex && floorAlb) { floorAlb.dispose(); floorNH.dispose(); }
    if (horizA) { horizA.dispose(); horizB.dispose(); }
    if (morphGTex) morphGTex.dispose();
    if (detailGTex) detailGTex.dispose();
    if (morphHTex) morphHTex.dispose();
    if (trailTex) trailTex.dispose();
    if (detailHTex) detailHTex.dispose();
    if (detailMTex) detailMTex.dispose();
  }

  // Wind-blown sand banked against an obstacle: 3 rings x 12 segs FrontSide (60 tris vs old 286 DoubleSide),
  // using 1-tap dune shadow via applyDuneShadow instead of 5x receivedShadowNode.
  function sandMounds(cap, ratio) {
    const RINGS = 3, SEG = 12, pos = [0, ratio, 0], uvs = [0, 0], idx = [];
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
    const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0, side: THREE.FrontSide });
    // The walker's prints carry on over the bank: it is sand like the rest. Same slope and darkening as the terrain's.
    const tr = trailTex && trailAt(positionWorld.xz, float(1.0));
    mat.colorNode = tr ? vec3(colors.sand).mul(float(1.0).sub(tr.z.mul(0.06))) : vec3(colors.sand);
    if (tr) mat.normalNode = normalize(cameraViewMatrix.mul(vec4(normalWorldGeometry.sub(vec3(tr.x, 0.0, tr.y)), 0.0)).xyz);
    mat.opacityNode = Fn(() => {
      const a = smoothstep(1.0, 0.55, uvNode().x);
      const near = float(1.0).sub(smoothstep(2.0, 9.0, length(cameraPosition.sub(positionWorld))));
      const out = a.toVar();
      If(near.greaterThan(0.001), () => {
        const grain = fract(sin(dot(floor(fract(positionWorld.xz.div(8.0)).mul(3200.0)), vec2(12.9898, 78.233))).mul(43758.5453));
        out.assign(a.add(grain.sub(0.5).mul(1.6).mul(near).mul(a).mul(float(1.0).sub(a))).clamp(0.0, 1.0));
      });
      return out;
    })();
    mat.alphaToCoverage = true;
    // Every vertex stands on the ground under it, plus the bank's own height there. Laid as a stiff dish on the
    // slope at its middle, a bank on curved ground went under the sand on one side and was cut off along a
    // straight line. (positionLocal and normalLocal are through the instance transform here; the normal's
    // length is then 1 / the bank's radius.)
    mat.positionNode = Fn(() => {
      const p = positionLocal, t = uvNode().x, b = float(1.0).sub(t.mul(t));
      return vec3(p.x, sampleHeightNode(p.xz).add(b.mul(b).mul(ratio).div(length(normalLocal))).add(0.004), p.z);
    })();
    if (shadowNode) applyDuneShadow(mat, varying(shadowNode(positionWorld)));
    const mm = new THREE.InstancedMesh(g, mat, cap);
    mm.receiveShadow = true; mm.frustumCulled = false; mm.count = 0; mm.visible = false; mm.name = 'sand-mounds';
    const wd = opts.windDir * Math.PI / 180, up = new THREE.Vector3(0, 1, 0), nv = new THREE.Vector3();
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qt = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    let n = 0;
    return {
      mesh: mm, wind: [Math.cos(wd), Math.sin(wd)],
      begin() { n = 0; },
      add(x, z, r, turn, nrm) {
        const y = heightAt(x, z);
        if (n >= cap || y === null) return;
        q.setFromAxisAngle(up, turn - wd);
        if (nrm) q.premultiply(qt.setFromUnitVectors(up, nv.set(nrm[0], nrm[1], nrm[2])));
        mm.setMatrixAt(n++, m4.compose(p.set(x, y + 0.004, z), q, s.setScalar(r)));
      },
      end() {
        mm.count = n; mm.visible = n > 0;
        if (n > 0) { mm.instanceMatrix.clearUpdateRanges(); mm.instanceMatrix.addUpdateRange(0, n * 16); mm.instanceMatrix.needsUpdate = true; }
      },
      dispose() { g.dispose(); mat.dispose(); mm.dispose(); },
    };
  }

  return { sandMounds, applyDuneShadow, mesh, material, colors, setColors, setSun, setSparkle, setClumps, walk, setWalker, setTrail, setTrailLife, setTrample, sandDepthAt, sampleHeightNode, slopeNode, shadowNode, windDir: opts.windDir, update, updateField, setMorphTarget, setMorphAlpha, heightAt, normalAt, maskAt, sampleChunk, dispose };
}
