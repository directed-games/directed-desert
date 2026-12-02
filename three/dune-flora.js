// Woody desert plants for a dune terrain: twiggy shrubs and the odd dead tree, as instanced meshes scattered
// around the camera with 3-tier geometric LOD, cached spatial tiles, frustum culling, separate FrontSide bark /
// DoubleSide leaf materials, and single-pass dune shadow modulation. Placement is a pure function of world
// position and seed. No assets: every plant is grown in code as a tree of tapering, slightly crooked branches.
import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, float, mix, dot, attribute, uv, texture, normalMap, positionLocal, normalLocal, transformNormalToView,
  smoothstep, uniform, sin, time, instanceIndex, positionWorld, cameraPosition, length, varying, max, abs, step,
  cameraProjectionMatrix, screenSize, ceil,
} from 'three/tsl';

function hash(x, z, s) {
  let h = (Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(s, 2147483647)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function patch(x, z, s) {
  const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(xi, zi, s), b = hash(xi + 1, zi, s), c = hash(xi, zi + 1, s), d = hash(xi + 1, zi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// Cache packed bark DataArrayTextures across bushes and trees (avoids duplicate canvas reads & VRAM copies).
const barkCache = new WeakMap();
function getBarkArrays(barks) {
  if (!barks || !barks.length) return { alb: null, nrm: null };
  const key = barks[0]?.albedo;
  if (key && barkCache.has(key)) return barkCache.get(key);
  const packBark = (prop, srgb) => {
    if (!barks.every((m) => m[prop] && m[prop].image)) return null;
    const size = Math.min(1024, barks[0][prop].image.width), px = size * size * 4, data = new Uint8Array(px * barks.length);
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    barks.forEach((m, i) => {
      cx.drawImage(m[prop].image, 0, 0, size, size);
      const src = cx.getImageData(0, 0, size, size).data, w = size * 4;
      for (let y = 0; y < size; y++) data.set(src.subarray(y * w, y * w + w), px * i + (size - 1 - y) * w);
    });
    const t = new THREE.DataArrayTexture(data, size, size, barks.length);
    t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType; t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.needsUpdate = true;
    return t;
  };
  const res = { alb: packBark('albedo', true), nrm: packBark('normal', false) };
  if (key) barkCache.set(key, res);
  return res;
}

// Grows one plant at LOD 0 (hero), 1 (mid), or 2 (far silhouette), returning separate bark (FrontSide) and
// leaf (DoubleSide) BufferGeometries.
// All three levels are the same plant. Every random number comes from one running sequence, so a level that
// made fewer draws (fewer segments, a fork less, fewer leaves) would grow a different plant from the first
// branch on, and a shrub or tree would change shape as the walker crossed its switch distance (it did, until
// 2026-12-02). So every level makes the draws of level 0 in the order of level 0, and a coarser level only
// leaves parts out, or puts fewer rings on the same path. Keep it so: no draw may depend on lod.
function growPlant(seed, p, lod = 0) {
  let n = 0;
  const rnd = () => hash(++n, 77, seed);
  const mkBuf = () => ({ pos: [], nor: [], tone: [], col: [], uvs: [], idx: [] });
  const B = mkBuf(), L = mkBuf();
  const cBark = new THREE.Color(p.bark ?? 0x6e5a48), cLeaf = new THREE.Color(p.leaf ?? 0x7d8458);
  const side = new THREE.Vector3(rnd() - 0.5, 0, rnd() - 0.5).normalize();
  const SIDES = lod === 0 ? (p.sides || 5) : 3;
  const maxDepth = lod === 2 ? Math.min(p.depth, 1) : (lod === 1 && p.depth >= 3 ? p.depth - 1 : p.depth);
  const rBoost = lod === 2 ? 1.35 : (lod === 1 ? 1.15 : 1);
  const up = new THREE.Vector3(0, 1, 0), tmp = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();

  const ring = (c, dir, r, t, v = 0, rep = 1, ref = null) => {
    if (ref) a.copy(ref).addScaledVector(dir, -ref.dot(dir)).normalize();
    else a.crossVectors(dir, Math.abs(dir.y) > 0.9 ? tmp.set(1, 0, 0) : up).normalize();
    b.crossVectors(dir, a).normalize();
    const first = B.pos.length / 3;
    for (let k = 0; k <= SIDES; k++) {
      const ang = (k / SIDES) * Math.PI * 2, cx = Math.cos(ang), sx = Math.sin(ang);
      const nx = a.x * cx + b.x * sx, ny = a.y * cx + b.y * sx, nz = a.z * cx + b.z * sx;
      B.pos.push(c.x + nx * r, c.y + ny * r, c.z + nz * r); B.nor.push(nx, ny, nz);
      B.tone.push(r, t); B.col.push(cBark.r, cBark.g, cBark.b); B.uvs.push((k / SIDES) * rep, v);
    }
    return first;
  };
  const tube = (r0, r1) => { for (let k = 0; k < SIDES; k++) { const k1 = k + 1; B.idx.push(r0 + k, r0 + k1, r1 + k, r0 + k1, r1 + k1, r1 + k); } };
  // Seal branch ends with a small rounded cap so FrontSide culling never reveals hollow forks or tube tips.
  const cap = (rEnd, c, dir, r, t, v) => {
    const tip = B.pos.length / 3;
    B.pos.push(c.x + dir.x * r * 0.45, c.y + dir.y * r * 0.45, c.z + dir.z * r * 0.45);
    B.nor.push(dir.x, dir.y, dir.z);
    B.tone.push(r, t); B.col.push(cBark.r, cBark.g, cBark.b); B.uvs.push(0.5, v);
    for (let k = 0; k < SIDES; k++) B.idx.push(rEnd + k, rEnd + k + 1, tip);
  };
  const TILE = 0.7;
  const wraps = (r) => Math.max(1, Math.round((2 * Math.PI * r) / TILE));

  const leaf = (c, dir, size, emit) => {
    a.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).cross(dir).normalize();
    b.crossVectors(a, dir).normalize().multiplyScalar(0.5).addScaledVector(dir, 0.9).normalize();
    const f = L.pos.length / 3, w = size * (0.16 + rnd() * 0.08), nrm = tmp.crossVectors(a, b).normalize();
    const k = 0.75 + rnd() * 0.5, fold = w * (0.35 + rnd() * 0.4), curl = size * (rnd() - 0.3) * 0.25;
    if (!emit) return;
    if (lod === 0) {
      // Hero: 5-vertex pointed folded leaf blade (4 triangles).
      for (const [u, v, d, sh] of [[0, 0, 0, 0.78], [-1, 0.42, 0, 1], [1, 0.42, 0, 1], [0, 0.45, -fold, 0.86], [0, 1, curl, 1.12]]) {
        L.pos.push(c.x + a.x * u * w + b.x * v * size + nrm.x * d, c.y + a.y * u * w + b.y * v * size + nrm.y * d, c.z + a.z * u * w + b.z * v * size + nrm.z * d);
        L.nor.push(nrm.x * 0.4, 0.9, nrm.z * 0.4); L.tone.push(1, 1);
        L.col.push(cLeaf.r * k * sh, cLeaf.g * k * sh, cLeaf.b * k * sh); L.uvs.push(0, 0);
      }
      L.idx.push(f, f + 1, f + 3, f + 1, f + 4, f + 3, f, f + 3, f + 2, f + 3, f + 4, f + 2);
    } else {
      // LOD1/LOD2: 4-vertex pointed diamond cluster card (2 triangles), widened to preserve exact optical density.
      const ws = w * (lod === 2 ? 2.6 : 1.75), ls = size * (lod === 2 ? 2.3 : 1.55);
      for (const [u, v, sh] of [[0, 0, 0.8], [-1, 0.45, 1], [1, 0.45, 1], [0, 1, 1.1]]) {
        L.pos.push(c.x + a.x * u * ws + b.x * v * ls, c.y + a.y * u * ws + b.y * v * ls, c.z + a.z * u * ws + b.z * v * ls);
        L.nor.push(0, 1, 0); L.tone.push(1, 1);
        L.col.push(cLeaf.r * k * sh, cLeaf.g * k * sh, cLeaf.b * k * sh); L.uvs.push(0, 0);
      }
      L.idx.push(f, f + 1, f + 3, f, f + 3, f + 2);
    }
  };

  // depth: the levels of forks still to come on the full plant; every draw goes by it. lv: the levels still
  // to draw at this level of detail; under 0 the branch is left out and only its draws are made. chain: the
  // branch starts no tube of its own but carries on the tube of the last drawn branch, which so follows its
  // first twig at every fork down to the tip: a coarser plant reaches exactly as far as the full one.
  const grow = (start, dir, len, r, depth, hTop, lv, chain = null) => {
    const segs = depth > 0 ? 3 : 2, draw = lv >= 0;
    const stand = draw && lv === 0 && depth > 0; // the last branch a coarser level draws: its first twig carries it on
    const c = start.clone(), d = dir.clone(), wr = wraps(r), vStep = (len / segs) / ((2 * Math.PI * r) / wr);
    let prev = chain ? chain.prev : (draw ? ring(c, d, r * rBoost, Math.min(1, c.y / hTop), 0, wr) : 0), endR = r * rBoost;
    const fr = chain ? chain.fr : a.clone();
    for (let s = 1; s <= segs; s++) {
      d.x += (rnd() - 0.5) * p.crook; d.y += (rnd() - 0.5) * p.crook - p.droop * 0.12; d.z += (rnd() - 0.5) * p.crook;
      if (p.sweep && depth < p.depth) { d.x += p.sweep[0] * 0.3; d.z += p.sweep[1] * 0.3; }
      if (c.y < p.height * 0.25 && d.y < 0.05) d.y = 0.05 + Math.abs(d.y) * 0.5;
      d.normalize();
      c.addScaledVector(d, len / segs);
      endR = r * rBoost * (1 - (s / segs) * (depth > 0 ? 0.3 : 0.75));
      // Rings: level 0 at every step; level 1 also at the first step of a branch whose forks it draws; else the end only.
      if (!draw || (lod && s < segs && (lod === 2 || chain || stand || s > 1 || segs < 3))) continue;
      const cur = ring(c, d, endR, Math.min(1, c.y / hTop), s * vStep, wr, fr);
      fr.copy(a);
      tube(prev, cur); prev = cur;
    }
    if (draw && !stand) cap(prev, c, d, endR, Math.min(1, c.y / hTop), segs * vStep);
    if (depth <= 0) {
      const keep = !p.leafSide || tmp.copy(c).setY(0).normalize().dot(side) > 1 - 2 * p.leafSide;
      const leafCnt = lod === 0 ? p.leaves : (lod === 1 ? Math.ceil(p.leaves * 0.35) : Math.min(3, Math.ceil(p.leaves * 0.18)));
      for (let l = 0; keep && l < p.leaves; l++) {
        const at = tmp.copy(c).addScaledVector(d, -rnd() * len * 0.6).clone();
        if (p.clump) {
          const cm = lod === 2 ? p.clump * 1.9 : (lod === 1 ? p.clump * 1.35 : p.clump);
          at.x += (rnd() - 0.5) * cm; at.y += (rnd() - 0.5) * cm * 0.8; at.z += (rnd() - 0.5) * cm;
        }
        leaf(at, p.clump ? new THREE.Vector3(rnd() - 0.5, rnd() - 0.2, rnd() - 0.5).normalize() : d, p.leafSize * (0.7 + rnd() * 0.6), draw && l < leafCnt);
      }
      return;
    }
    const forks = Array.isArray(p.forks) ? p.forks[0] + Math.floor(rnd() * (p.forks[1] - p.forks[0] + 1)) : p.forks;
    const fUse = lod === 2 ? Math.min(forks, 2) : forks;
    const roll0 = rnd() * Math.PI * 2;
    for (let f = 0; f < forks; f++) {
      a.crossVectors(d, Math.abs(d.y) > 0.9 ? tmp.set(1, 0, 0) : up).normalize();
      b.crossVectors(d, a).normalize();
      const roll = roll0 + (f / forks) * Math.PI * 2 + (rnd() - 0.5) * 1.2, tilt = p.spread * (0.6 + rnd() * 0.8);
      const nd = d.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(a, Math.sin(tilt) * Math.cos(roll)).addScaledVector(b, Math.sin(tilt) * Math.sin(roll)).normalize();
      const childR = r * 0.63 * (0.85 + rnd() * 0.3);
      // Tuck child branch base inside the capped parent fork so no seam or gap can ever show through.
      const joint = c.clone().addScaledVector(nd, -childR * rBoost * 0.75).addScaledVector(d, -endR * 0.25);
      const on = stand ? f === 0 : draw && f < fUse;
      grow(joint, nd, len * (0.62 + rnd() * 0.2), childR, depth - 1, hTop, on ? Math.max(lv - 1, 0) : -1, stand && on ? { prev, fr } : null);
    }
  };

  if (p.twine) {
    const tw = p.twine, N = lod === 0 ? 14 : (lod === 1 ? 8 : 5), top = p.height * tw.top, ph0 = rnd() * 6.28;
    for (let st = 0; st < p.stems; st++) {
      const ph = ph0 + (st / p.stems) * Math.PI * 2, at = (t) => {
        const rr = tw.radius * (1 - t * 0.55), a2 = ph + t * tw.turns * Math.PI * 2;
        return new THREE.Vector3(Math.cos(a2) * rr + t * t * (p.sweep ? p.sweep[0] : 0) * 0.3, t * top - 0.05 * p.height, Math.sin(a2) * rr + t * t * (p.sweep ? p.sweep[1] : 0) * 0.3);
      };
      let prev = null, c = at(0), dir = at(1 / N).sub(c).normalize(), fr = null;
      const wr = wraps(p.radius), vStep = (top / N) * 1.15 / ((2 * Math.PI * p.radius) / wr);
      for (let k = 0; k <= N; k++) {
        const t = k / N; c = at(t); if (k < N) dir = at((k + 1) / N).sub(c).normalize();
        const cur = ring(c, dir, p.radius * rBoost * (1 - t * 0.45) * (1 + (k === 0 ? 0.5 : 0)), Math.min(1, c.y / p.height), k * vStep, wr, fr);
        fr = a.clone();
        if (prev !== null) tube(prev, cur);
        prev = cur;
      }
      const topR = p.radius * rBoost * 0.55;
      cap(prev, c, dir, topR, Math.min(1, c.y / p.height), N * vStep);
      if (lod) dir = at(1).sub(at(13 / 14)).normalize(); // the full plant's direction at the top, whatever N is: the forks hang on it
      const forks = Array.isArray(p.forks) ? p.forks[1] : p.forks;
      const fUse = lod === 2 ? Math.min(forks, 2) : forks;
      for (let f = 0; f < forks; f++) {
        const roll = rnd() * Math.PI * 2, tilt = p.spread * (0.6 + rnd() * 0.8);
        a.crossVectors(dir, up).normalize(); b.crossVectors(dir, a).normalize();
        const nd = dir.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(a, Math.sin(tilt) * Math.cos(roll)).addScaledVector(b, Math.sin(tilt) * Math.sin(roll)).normalize();
        const childR = p.radius * 0.5;
        const joint = c.clone().addScaledVector(nd, -childR * rBoost * 0.75).addScaledVector(dir, -topR * 0.25);
        grow(joint, nd, p.height * (1 - tw.top) * (tw.reach ?? 1) * (0.8 + rnd() * 0.4), childR, Math.max(0, p.depth - 1), p.height, f < fUse ? Math.max(0, maxDepth - 1) : -1);
      }
    }
  } else {
    for (let s = 0; s < p.stems; s++) {
      const ang = (s / p.stems) * Math.PI * 2 + rnd() * 1.5, lean = p.stems > 1 ? p.lean * (0.5 + rnd()) : p.lean * rnd();
      const dir = new THREE.Vector3(Math.cos(ang) * Math.sin(lean), Math.cos(lean), Math.sin(ang) * Math.sin(lean));
      const off = p.stems > 1 ? p.radius * 2.5 : 0;
      // At level 2 a shrub of more than six stems shows every other one.
      grow(new THREE.Vector3(Math.cos(ang) * off, -0.05 * p.height, Math.sin(ang) * off), dir, p.height * (0.45 + rnd() * 0.2), p.radius * (0.8 + rnd() * 0.4), p.depth, p.height, lod === 2 && p.stems > 6 && s % 2 ? -1 : maxDepth);
    }
  }

  const toGeo = (D) => {
    if (!D.idx.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(D.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(D.nor, 3));
    g.setAttribute('tone', new THREE.Float32BufferAttribute(D.tone, 2));
    g.setAttribute('col', new THREE.Float32BufferAttribute(D.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(D.uvs, 2));
    g.setAttribute('blayer', new THREE.Float32BufferAttribute(new Float32Array(D.pos.length / 3).fill(p.barkLayer ?? 0), 1));
    g.setIndex(D.idx);
    return g;
  };
  return { bark: toGeo(B), leaf: toGeo(L) };
}

// Shared scatter: 3-tier geometric LOD, cached world-space tiles (eliminates CPU scatter freezes),
// frustum-culled tile packing, dedicated shadow-proxy distance cutoff, and single-pass dune shadow hook.
function scatter({ terrain, o, habits, accept, size, sink, mound, moundRatio = 0.12, farShadow, lodDist, shadowDist, tileSize }) {
  const uBark = uniform(new THREE.Color(o.barkTint)), uLeaf = uniform(new THREE.Color(o.leafTint)), uWind = uniform(o.wind);
  const { alb: barkAlb, nrm: barkNrm } = getBarkArrays(o.barkMaps);

  const windPos = Fn(() => {
    const t = attribute('tone', 'vec2').y, ph = float(instanceIndex).mul(2.3);
    const sway = sin(time.mul(1.6).add(ph).add(positionLocal.y.mul(3.0))).mul(0.02).add(sin(time.mul(3.7).add(ph.mul(1.7))).mul(0.008)).mul(smoothstep(0.35, 1.0, t)).mul(uWind);
    return positionLocal.add(vec3(sway, float(0.0), sway.mul(0.6)));
  });

  // Bark material: FrontSide (hardware backface culling halves branch rasterization) + FrontSide shadowSide
  // (prevents curved underside BackSide shadow-pass light-leak bands at trunk/branch bases).
  const barkMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0, side: THREE.FrontSide, shadowSide: THREE.FrontSide });
  barkMat.colorNode = Fn(() => {
    const t = attribute('tone', 'vec2');
    const shade = float(instanceIndex).mul(0.618).fract().mul(0.3).add(0.85);
    const c = attribute('col', 'vec3').mul(shade);
    if (barkAlb) {
      const scan = texture(barkAlb, uv()).depth(attribute('blayer', 'float')).rgb;
      const lum = dot(c, vec3(0.3333)), hue = c.div(lum.add(0.02));
      const depth = mix(float(1.0), lum.div(0.11).clamp(0.3, 1.7), 0.8);
      return scan.mul(mix(vec3(1.0), hue, 0.55)).mul(depth).mul(vec3(uBark)).mul(o.barkGain).mul(mix(float(0.85), float(1.2), t.y));
    }
    const q = positionLocal, wood = float(1.0).sub(smoothstep(0.5, 1.0, t.y));
    const streak = sin(q.x.mul(140.0).add(q.z.mul(113.0)).add(sin(q.y.mul(11.0)).mul(2.2))).mul(sin(q.x.mul(57.0).sub(q.z.mul(71.0)).add(q.y.mul(3.0))));
    const blotch = sin(q.y.mul(6.3).add(q.x.mul(9.1))).mul(sin(q.z.mul(8.4).sub(q.y.mul(4.7))));
    return c.mul(vec3(uBark)).mul(mix(float(0.75), float(1.25), t.y)).mul(streak.mul(0.2).add(blotch.mul(0.12)).mul(wood).add(1.0));
  })();
  if (barkNrm) barkMat.normalNode = normalMap(texture(barkNrm, uv()).depth(attribute('blayer', 'float')), vec2(o.barkRelief));
  // Branches thinner than a pixel. A shrub's twigs are 1 to 20 mm wide and a pixel 50 m off is 6 cm, so one of
  // a pixel's four samples caught a twig now and then: far shrubs were dotted lines that shimmered whenever
  // the camera moved. A branch under three quarters of a pixel wide is now drawn wider and covers fewer of
  // the samples (alpha to coverage) to match, so it holds still. Four samples give coverage in quarters,
  // rounded to the nearest (measured: an alpha under 1/8 draws nothing), so the coverage is an exact quarter,
  // the next above the branch's width in pixels, and the width follows from it: 0.75 to 1 pixel, times THIN.
  // THIN: widened branches cover the same samples of a pixel, so where they cross they hide one another more
  // than thin ones did; 1.3 keeps a shrub as dark as it was (summed over a view: 101% of before; 90% at 1).
  // The radius rides in tone.x; positionLocal and normalLocal are already through the instance transform
  // here, and the normal's length is 1 / the instance's scale. The shadow map keeps the true width.
  // Where it is on (o.thinBranches, checked when the shader is built): by default only in a multisampled pass
  // into a render target, as the directed kit's. Without multisampling coverage is all or nothing and thin
  // branches would vanish. Drawn straight to the canvas (the basic kit) it stays off, because coverage is
  // written as alpha and three's output pass takes that alpha for transparency: shrubs came out 16 to 27%
  // darker (and on a see-through canvas the page showed through them). true forces it on wherever there is
  // multisampling, false turns it off.
  const THIN = 1.3, msaa = (b) => {
    const t = o.thinBranches ?? 'auto', rt = b.renderer.getRenderTarget();
    return !!t && (t === true ? ((rt || b.renderer).samples || 0) > 1 : !!rt && rt.samples > 1);
  };
  const twigCover = (p) => {
    const w = attribute('tone', 'vec2').x.div(max(length(normalLocal), 1e-4)).mul(cameraProjectionMatrix.element(1).y.mul(screenSize.y)).div(max(length(p.sub(cameraPosition)), 1e-3));
    return ceil(w.mul(4.0)).mul(0.25).clamp(0.25, 1.0);
  };
  barkMat.positionNode = Fn((b) => {
    if (!msaa(b)) return windPos();
    const p = windPos(), il = max(length(normalLocal), 1e-4), a = twigCover(p);
    return p.add(normalLocal.div(il.mul(il)).mul(attribute('tone', 'vec2').x).mul(a.lessThan(0.99).select(float(THIN).div(a).sub(1.0), float(0.0))));
  })();
  barkMat.castShadowPositionNode = windPos();
  barkMat.opacityNode = Fn((b) => (msaa(b) ? varying(twigCover(positionLocal)) : float(1.0)))();
  barkMat.alphaToCoverage = true;

  // Leaf material: DoubleSide, NO bark textures or normalMap (eliminates TBN derivatives & texture fetches on leaves).
  const leafMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0, side: THREE.DoubleSide });
  leafMat.colorNode = Fn(() => {
    const shade = float(instanceIndex).mul(0.618).fract().mul(0.3).add(0.85);
    return attribute('col', 'vec3').mul(shade).mul(vec3(uLeaf));
  })();
  leafMat.normalNode = transformNormalToView(vec3(0.0, 1.0, 0.0));
  leafMat.positionNode = windPos();

  // Single-pass dune shadow via applyDuneShadow (never receivedShadowNode, so CSM cascades never multiply it).
  // receiveShadow stays false on flora: twigs are thinner than shadow-map texels and intentionally ignore the map.
  if (terrain.shadowNode && terrain.applyDuneShadow) {
    terrain.applyDuneShadow(barkMat, varying(terrain.shadowNode(positionWorld)));
    terrain.applyDuneShadow(leafMat, varying(terrain.shadowNode(positionWorld)));
  }

  const group = new THREE.Group();
  const V = habits.length, LODS = 3;
  // Build 3 LODs per habit. Separate shadow-casting (near) and non-shadow-casting (far) LOD2 meshes so
  // distant flora (> shadowDist) never enters any CSM shadow pass, and near LOD0 uses LOD1 as shadow proxy.
  const geos = [], allMeshes = [];
  const barkM = Array.from({ length: LODS }, () => new Array(V).fill(null));
  const leafM = Array.from({ length: LODS }, () => new Array(V).fill(null));
  const barkFarM = new Array(V).fill(null), leafFarM = new Array(V).fill(null);

  const mkInst = (g, mat, cap, cast) => {
    if (!g) return null;
    const m = new THREE.InstancedMesh(g, mat, cap);
    m.castShadow = cast; m.receiveShadow = false; m.frustumCulled = false; m.count = 0; m.visible = false;
    group.add(m); allMeshes.push(m);
    return m;
  };
  for (let v = 0; v < V; v++) {
    const g0 = growPlant(o.seed * 97 + v * 613, habits[v], 0);
    const g1 = growPlant(o.seed * 97 + v * 613, habits[v], 1);
    const g2 = growPlant(o.seed * 97 + v * 613, habits[v], 2);
    for (const g of [g0.bark, g0.leaf, g1.bark, g1.leaf, g2.bark, g2.leaf]) if (g) geos.push(g);
    const cap0 = Math.min(o.max, 250), cap1 = Math.min(o.max, 1200);
    // LOD0 bark + leaves cast crisp close-up shadows by default (adjustable live via setShadowQuality).
    barkM[0][v] = mkInst(g0.bark, barkMat, cap0, true);
    leafM[0][v] = mkInst(g0.leaf, leafMat, cap0, true);
    barkM[1][v] = mkInst(g1.bark, barkMat, cap1, true);
    leafM[1][v] = mkInst(g1.leaf, leafMat, cap1, true);
    barkM[2][v] = mkInst(g2.bark, barkMat, o.max, true);
    leafM[2][v] = mkInst(g2.leaf, leafMat, o.max, true);
    barkFarM[v] = mkInst(g2.bark, barkMat, o.max, false);
    leafFarM[v] = mkInst(g2.leaf, leafMat, o.max, false);
  }

  let shEnabled = true, curShadowDist = shadowDist;

  const mounds = mound && o.mounds && terrain.sandMounds ? terrain.sandMounds(3000, moundRatio) : null;
  if (mounds) group.add(mounds.mesh);
  let skirtScale = Math.max(0, o.sandSkirts ?? 1);
  if (mounds) mounds.mesh.visible = skirtScale > 0.01;

  const uSun = uniform(new THREE.Vector3(0.4, 0.8, 0.4).normalize()), uFrom = uniform(o.farShadowFrom || 0);
  let far = null;
  if (farShadow && o.farShadowFrom > 0) {
    const fg = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1, 1, 6).rotateX(-Math.PI / 2));
    const inst = new THREE.InstancedBufferAttribute(new Float32Array(o.max * 4), 4);
    fg.setAttribute('inst', inst); fg.instanceCount = 0;
    const fm = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    fm.positionNode = Fn(() => {
      const flat = max(length(uSun.xz), 1e-3), away = uSun.xz.negate().div(flat);
      const I = attribute('inst', 'vec4');
      const v = positionLocal.z.add(0.5), along = v.mul(flat.div(max(uSun.y, 0.07)).min(14.0).mul(1.15)), across = positionLocal.x.mul(0.9);
      return vec3(away.x.mul(along).sub(away.y.mul(across)), float(0.0), away.y.mul(along).add(away.x.mul(across))).mul(I.w).add(I.xyz);
    })();
    fm.colorNode = vec3(0.12, 0.06, 0.04);
    fm.opacityNode = Fn(() => {
      const p = uv(), v = float(1.0).sub(p.y), x = abs(p.x.sub(0.5));
      const trunk = float(1.0).sub(smoothstep(0.02, 0.05, x)).mul(float(1.0).sub(smoothstep(0.45, 0.6, v)));
      const gaps = sin(p.x.mul(41.0).add(float(instanceIndex).mul(1.7))).mul(sin(v.mul(29.0).add(p.x.mul(13.0)))).mul(0.5).add(0.5);
      const crown = float(1.0).sub(smoothstep(0.25, 0.5, x)).mul(smoothstep(0.35, 0.55, v)).mul(float(1.0).sub(smoothstep(0.85, 1.0, v))).mul(gaps.mul(0.3).add(0.55));
      const d = length(cameraPosition.sub(positionWorld));
      const lit = terrain.shadowNode ? varying(terrain.shadowNode(positionWorld)) : float(1.0);
      return max(trunk, crown).mul(0.8).mul(smoothstep(uFrom.mul(0.8), uFrom, d)).mul(step(0.02, uSun.y)).mul(lit);
    })();
    far = new THREE.Mesh(fg, fm);
    far.frustumCulled = false; far.renderOrder = 1; far.name = 'far-shadows';
    group.add(far);
  }

  // World-space cached tile scatter: each square tile of `tileCells x tileCells` lattice cells is generated once
  // and cached in an LRU Map. Eliminates full-circle CPU scatter freezes when walking and enables fast frustum
  // + LOD culling per tile.
  const tileCells = Math.max(4, Math.round(tileSize / o.spacing));
  const tileWorld = tileCells * o.spacing;
  const tileCache = new Map();
  const MAX_TILES = 420;
  // Stride 12 floats per placed plant: x, y, z, rx, ry, rz, sc, sy, v, mr, mt, nx/ny/nz -> store 14 floats.
  const STRIDE = 14, tmpN = [0, 1, 0], tmpM = { nx: 0, ny: 1, nz: 0, slip: 0, ripple: 0 };

  function buildTile(tx, tz) {
    const arr = [];
    const cover = Math.min(0.95, o.cover * Math.max(0.5, Math.min(2, o.amount)));
    const gx0 = tx * tileCells, gz0 = tz * tileCells;
    let minY = Infinity, maxY = -Infinity;
    for (let pass = 0; pass < Math.ceil(o.amount); pass++) {
      const share = Math.min(1, o.amount - pass), ps = o.seed + pass * 1009;
      for (let dj = 0; dj < tileCells; dj++) for (let di = 0; di < tileCells; di++) {
        const gx = gx0 + di, gz = gz0 + dj;
        const pv = patch((gx * o.spacing) / o.patchSize, (gz * o.spacing) / o.patchSize, o.seed + 23);
        if (pv > cover) continue;
        if (hash(gx, gz, ps) > o.density * share * Math.min(1, (cover - pv) / 0.12 + 0.2)) continue;
        const x = (gx + hash(gx, gz, ps + 1) - 0.5) * o.spacing, z = (gz + hash(gx, gz, ps + 2) - 0.5) * o.spacing;
        const y = terrain.heightAt(x, z);
        const v = Math.min(V - 1, (hash(gx, gz, ps + 6) * V) | 0);
        if (y === null || !accept(x, z, habits[v], tmpN, tmpM)) continue;
        const sc = size(hash(gx, gz, ps + 3));
        const rx = (hash(gx, gz, ps + 8) - 0.5) * 0.16, ry = hash(gx, gz, ps + 4) * Math.PI * 2, rz = (hash(gx, gz, ps + 9) - 0.5) * 0.16;
        const sy = 0.85 + hash(gx, gz, ps + 5) * 0.3;
        const mr = mound ? mound(habits[v], sc) * (0.85 + hash(gx, gz, ps + 12) * 0.4) : 0;
        const mt = (hash(gx, gz, ps + 13) - 0.5) * 0.5;
        if (mound) terrain.normalAt(x, z, tmpN);
        arr.push(x, y, z, rx, ry, rz, sc, sy, v, mr, mt, tmpN[0], tmpN[1], tmpN[2]);
        if (y < minY) minY = y;
        if (y + habits[v].height * sc > maxY) maxY = y + habits[v].height * sc;
      }
    }
    const cx = (tx + 0.5) * tileWorld, cz = (tz + 0.5) * tileWorld;
    const cy = Number.isFinite(minY) ? (minY + maxY) * 0.5 : 0;
    const rad = Math.hypot(tileWorld * 0.72, Number.isFinite(minY) ? (maxY - minY) * 0.5 + 4 : 4);
    const tile = { data: new Float32Array(arr), sphere: new THREE.Sphere(new THREE.Vector3(cx, cy, cz), rad) };
    tileCache.set(tx + ',' + tz, tile);
    if (tileCache.size > MAX_TILES) tileCache.delete(tileCache.keys().next().value);
    return tile;
  }

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), e = new THREE.Euler();
  const frustum = new THREE.Frustum(), pvMat = new THREE.Matrix4(), camDir = new THREE.Vector3(), lastDir = new THREE.Vector3(0, 0, 0);
  const testSphere = new THREE.Sphere();
  let lastX = NaN, lastZ = NaN, lastFov = NaN, total = 0, pendingTiles = false;
  const REF_TAN = Math.tan(THREE.MathUtils.degToRad(32.5)); // reference 65 deg vertical FOV

  function update(camera) {
    camera.getWorldDirection(camDir);
    const fovScale = Math.max(0.12, Math.min(1.5, Math.tan(THREE.MathUtils.degToRad((camera.fov || 65) * 0.5)) / REF_TAN));
    const moved = Math.hypot(camera.position.x - lastX, camera.position.z - lastZ);
    const turned = camDir.dot(lastDir) < 0.992 || Math.abs(fovScale - lastFov) > 0.02;
    if (!pendingTiles && moved < Math.max(2.5, o.spacing * 0.75) && !turned) return;
    const cold = tileCache.size === 0 || Number.isNaN(lastX) || moved > o.radius * 0.6;
    lastX = camera.position.x; lastZ = camera.position.z; lastDir.copy(camDir); lastFov = fovScale;

    pvMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pvMat);

    const tx0 = Math.floor((camera.position.x - o.radius) / tileWorld), tx1 = Math.floor((camera.position.x + o.radius) / tileWorld);
    const tz0 = Math.floor((camera.position.z - o.radius) / tileWorld), tz1 = Math.floor((camera.position.z + o.radius) / tileWorld);

    const cB = Array.from({ length: LODS }, () => new Array(V).fill(0));
    const cL = Array.from({ length: LODS }, () => new Array(V).fill(0));
    const cBF = new Array(V).fill(0), cLF = new Array(V).fill(0);
    let nf = 0, built = 0;
    const maxBuild = cold ? 1e9 : 6;
    pendingTiles = false;
    mounds?.begin();
    const rMax = o.radius, rFade0 = rMax * 0.7, rFadeInv = 1 / (rMax * 0.28);
    const camX = camera.position.x, camZ = camera.position.z;

    for (let tz = tz0; tz <= tz1; tz++) for (let tx = tx0; tx <= tx1; tx++) {
      const tcx = (tx + 0.5) * tileWorld, tcz = (tz + 0.5) * tileWorld;
      const tileDist = Math.hypot(tcx - camX, tcz - camZ);
      if (tileDist - tileWorld * 0.75 > rMax) continue;
      const key = tx + ',' + tz;
      let tile = tileCache.get(key);
      if (!tile) {
        if (built >= maxBuild) { pendingTiles = true; continue; }
        tile = buildTile(tx, tz);
        built++;
      }
      const d = tile.data;
      if (!d.length) continue;
      // Keep tiles close to the camera unconditionally (for shadows & fast spins); frustum-cull farther tiles
      // with a generous shadow margin so off-screen casters still project shadows into the view.
      if (tileDist > 42) {
        testSphere.copy(tile.sphere);
        testSphere.radius += 18;
        if (!frustum.intersectsSphere(testSphere)) continue;
      }
      for (let k = 0; k < d.length; k += STRIDE) {
        const x = d[k], y = d[k + 1], z = d[k + 2];
        const dist = Math.hypot(x - camX, z - camZ);
        if (dist > rMax) continue;
        const fade = 1 - Math.min(1, Math.max(0, (dist - rFade0) * rFadeInv));
        if (fade < 0.1) continue;
        const sc = d[k + 6] * fade, sy = sc * d[k + 7], v = d[k + 8];
        q.setFromEuler(e.set(d[k + 3], d[k + 4], d[k + 5]));
        m4.compose(p.set(x, y - sink * sc, z), q, s.set(sc, sy, sc));
        const effDist = dist * fovScale;
        if (effDist < lodDist[0]) {
          if (barkM[0][v] && cB[0][v] < barkM[0][v].instanceMatrix.count) barkM[0][v].setMatrixAt(cB[0][v]++, m4);
          if (leafM[0][v] && cL[0][v] < leafM[0][v].instanceMatrix.count) leafM[0][v].setMatrixAt(cL[0][v]++, m4);
        } else if (effDist < lodDist[1]) {
          if (barkM[1][v] && cB[1][v] < barkM[1][v].instanceMatrix.count) barkM[1][v].setMatrixAt(cB[1][v]++, m4);
          if (leafM[1][v] && cL[1][v] < leafM[1][v].instanceMatrix.count) leafM[1][v].setMatrixAt(cL[1][v]++, m4);
        } else if (dist < curShadowDist) {
          if (barkM[2][v] && cB[2][v] < barkM[2][v].instanceMatrix.count) barkM[2][v].setMatrixAt(cB[2][v]++, m4);
          if (leafM[2][v] && cL[2][v] < leafM[2][v].instanceMatrix.count) leafM[2][v].setMatrixAt(cL[2][v]++, m4);
        } else {
          if (barkFarM[v] && cBF[v] < barkFarM[v].instanceMatrix.count) barkFarM[v].setMatrixAt(cBF[v]++, m4);
          if (leafFarM[v] && cLF[v] < leafFarM[v].instanceMatrix.count) leafFarM[v].setMatrixAt(cLF[v]++, m4);
        }
        if (far && o.farShadowFrom > 0 && nf < o.max && dist > o.farShadowFrom * 0.7) far.geometry.attributes.inst.setXYZW(nf++, x, y + 0.03 + dist * 0.0004, z, habits[v].height * sc);
        if (mounds && skirtScale > 0.01 && dist < 110) { const mr = d[k + 9] * fade * skirtScale; tmpN[0] = d[k + 11]; tmpN[1] = d[k + 12]; tmpN[2] = d[k + 13]; mounds.add(x + mounds.wind[0] * mr * 0.3, z + mounds.wind[1] * mr * 0.3, mr, d[k + 10], tmpN); }
      }
    }

    const commit = (m, n) => {
      if (!m) return;
      m.count = n; m.visible = n > 0;
      if (n > 0) { m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, n * 16); m.instanceMatrix.needsUpdate = true; }
    };
    total = 0;
    for (let v = 0; v < V; v++) {
      for (let l = 0; l < LODS; l++) {
        commit(barkM[l][v], cB[l][v]); total += cB[l][v];
        commit(leafM[l][v], cL[l][v]);
      }
      commit(barkFarM[v], cBF[v]); total += cBF[v];
      commit(leafFarM[v], cLF[v]);
    }
    mounds?.end();
    if (far) {
      far.geometry.instanceCount = nf;
      far.visible = nf > 0 && o.farShadowFrom > 0;
      if (nf > 0) { const ia = far.geometry.attributes.inst; ia.clearUpdateRanges(); ia.addUpdateRange(0, nf * 4); ia.needsUpdate = true; }
    }
  }

  function setShadowQuality({ enabled = true, maxDist = shadowDist, lod0Leaves = true, farShadowFrom = null } = {}) {
    shEnabled = !!enabled;
    curShadowDist = Math.max(0, maxDist);
    for (let l = 0; l < LODS; l++) for (let v = 0; v < V; v++) {
      if (barkM[l][v]) barkM[l][v].castShadow = shEnabled;
      if (leafM[l][v]) leafM[l][v].castShadow = shEnabled && (l > 0 || lod0Leaves);
    }
    if (far && farShadowFrom !== null) {
      o.farShadowFrom = Math.max(0, farShadowFrom);
      uFrom.value = o.farShadowFrom;
      far.visible = o.farShadowFrom > 0;
    }
    lastX = NaN;
  }

  function setSandSkirts(v) {
    skirtScale = Math.max(0, v);
    if (mounds) mounds.mesh.visible = skirtScale > 0.01;
    lastX = NaN;
  }

  return {
    mesh: group, update, setShadowQuality, setSandSkirts,
    get count() { return total; },
    setAmount(a) { o.amount = Math.max(0, a); tileCache.clear(); lastX = NaN; },
    setWind(v) { uWind.value = v; },
    setSun(dir) { uSun.value.copy(dir).normalize(); },
    setColors({ bark, leaf } = {}) { if (bark !== undefined) uBark.value.set(bark); if (leaf !== undefined) uLeaf.value.set(leaf); },
    refresh() { tileCache.clear(); lastX = NaN; },
    dispose() {
      geos.forEach((g) => g.dispose());
      allMeshes.forEach((m) => m.dispose());
      barkMat.dispose(); leafMat.dispose();
      mounds?.dispose();
      if (far) { far.geometry.dispose(); far.material.dispose(); }
    },
  };
}

export function createDuneBushes({ terrain, options = {} }) {
  const o = { amount: 1, radius: 200, spacing: 4, density: 0.5, cover: 0.4, patchSize: 70, maxSand: 0.9, maxSlope: 16, seed: 1, max: 6000,
    barkTint: 0xffffff, leafTint: 0xffffff, wind: 1, barkMaps: null, barkGain: 1.5, barkRelief: 1.2, mounds: true, ...options };
  const minUp = Math.cos(o.maxSlope * Math.PI / 180);
  const habits = [
    { stems: 9, height: 1, radius: 0.012, depth: 2, forks: [2, 3], spread: 0.38, crook: 0.16, droop: -0.3, lean: 0.5, leaves: 3, leafSize: 0.05 },
    { stems: 6, height: 0.8, radius: 0.016, depth: 3, forks: 2, spread: 0.62, crook: 0.3, droop: 0.4, lean: 0.75, leaves: 3, leafSize: 0.04 },
    { stems: 7, height: 0.6, radius: 0.014, depth: 2, forks: [2, 3], spread: 0.75, crook: 0.36, droop: 1.0, lean: 1.0, leaves: 1, leafSize: 0.035 },
    { stems: 4, height: 1.1, radius: 0.02, depth: 3, forks: [2, 3], spread: 0.55, crook: 0.4, droop: 0.2, lean: 0.55, leaves: 0, leafSize: 0, bark: 0x5a4a3c },
    { sides: 4, stems: 13, height: 0.36, radius: 0.008, depth: 2, forks: [3, 4], spread: 0.7, crook: 0.3, droop: 0.4, lean: 1.15, leaves: 12, leafSize: 0.034, clump: 0.07, bark: 0x6a5c4a, leaf: 0x73805a },
    { stems: 7, height: 1.5, radius: 0.013, depth: 3, forks: 2, spread: 0.34, crook: 0.2, droop: -0.2, lean: 0.45, leaves: 9, leafSize: 0.03, clump: 0.1, bark: 0x4f4238, leaf: 0x5f6e3c },
    { sides: 4, stems: 9, height: 0.5, radius: 0.007, depth: 3, forks: [2, 3], spread: 0.9, crook: 0.5, droop: 0.6, lean: 1.2, leaves: 0, leafSize: 0, bark: 0xa8926c },
    { sides: 4, stems: 12, height: 0.7, radius: 0.009, depth: 2, forks: [3, 4], spread: 0.5, crook: 0.3, droop: 0.15, lean: 0.85, leaves: 18, leafSize: 0.036, clump: 0.085, bark: 0x8c867c, leaf: 0x8b8c7c },
  ];
  const api = scatter({
    terrain, o, habits, sink: 0.03,
    lodDist: [38, 90], shadowDist: 130, tileSize: 48,
    mound: (h, sc) => Math.max(0.3, h.height * sc * (0.42 + h.spread * 0.4)),
    size: (r) => 0.6 + r * r * 1.3,
    accept: (x, z, _h, tmpN, tmpM) => {
      const sand = terrain.sandDepthAt ? terrain.sandDepthAt(x, z) : 0;
      if (sand > o.maxSand) return false;
      const nrm = terrain.normalAt(x, z, tmpN), mk = terrain.maskAt(x, z, tmpM);
      return nrm[1] >= minUp && !(mk && mk.slip > 0.2);
    },
  });
  api.mesh.name = 'dune-bushes';
  return api;
}

export function createDuneTrees({ terrain, options = {} }) {
  const o = { amount: 1, radius: 600, spacing: 22, density: 0.3, cover: 0.4, patchSize: 220, maxSand: 0.15, seed: 1, max: 1500,
    barkTint: 0xffffff, leafTint: 0xffffff, wind: 0.4, barkMaps: null, barkGain: 1.5, barkRelief: 1.4, farShadowFrom: 280, mounds: true, ...options };
  const habits = [
    { sides: 7, stems: 1, height: 3.2, radius: 0.16, depth: 4, forks: [2, 3], spread: 0.6, crook: 0.42, droop: 0.25, lean: 0.25, leaves: 0, leafSize: 0, bark: 0x4a3b30 },
    { sides: 7, stems: 1, height: 2.6, radius: 0.2, depth: 4, forks: 2, spread: 0.75, crook: 0.5, droop: 0.5, lean: 0.35, leaves: 0, leafSize: 0, bark: 0x4a3b30 },
    { sides: 7, stems: 2, height: 2.9, radius: 0.13, depth: 3, forks: [2, 3], spread: 0.55, crook: 0.45, droop: 0.1, lean: 0.4, leaves: 0, leafSize: 0, bark: 0x4a3b30 },
    { sides: 8, stems: 2, height: 2.8, radius: 0.1, depth: 4, forks: 3, spread: 0.8, crook: 0.3, droop: 0.9, lean: 0.2, leaves: 3, leafSize: 0.06,
      bark: 0x7a6650, leaf: 0x8a5a40, twine: { turns: 1.25, radius: 0.16, top: 0.55, reach: 1.7 }, sweep: [1, 0.3], maxSand: 1 },
  ];
  const api = scatter({
    terrain, o, habits, farShadow: true,
    lodDist: [45, 160], shadowDist: 300, tileSize: 132,
    moundRatio: 0.09, mound: (h, sc) => Math.min(1.5, 0.35 + h.radius * sc * 5), sink: 0.05,
    size: (r) => 0.8 + r * 0.9,
    accept: (x, z, habit) => (terrain.sandDepthAt ? terrain.sandDepthAt(x, z) : 0) <= (habit.maxSand ? habit.maxSand - 0.05 : o.maxSand),
  });
  api.mesh.name = 'dune-trees';
  return api;
}
