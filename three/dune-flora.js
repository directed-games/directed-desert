// Woody desert plants for a dune terrain: twiggy shrubs and the odd dead tree, as instanced meshes scattered
// around the camera. Optional add-on to dunes-three.js. Placement is a pure function of world position and
// seed, so the same plant is always in the same place however the camera got there. No assets: every plant is
// grown in code as a tree of tapering, slightly crooked branches.
import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, float, mix, dot, attribute, uv, texture, normalMap, positionLocal, normalLocal, transformNormalToView,
  smoothstep, uniform, sin, time, instanceIndex, positionWorld, cameraPosition, fract, floor, length, varying, max, abs, step,
} from 'three/tsl';

// Small deterministic hash -> 0..1 (integer lattice + seed).
function hash(x, z, s) {
  let h = (Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(s, 2147483647)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// Smooth 2D value noise in 0..1, used to gather plants into stands.
function patch(x, z, s) {
  const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(xi, zi, s), b = hash(xi + 1, zi, s), c = hash(xi, zi + 1, s), d = hash(xi + 1, zi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// Grows one plant. `p` describes the habit:
//   stems     how many trunks leave the ground (1 for a tree, several for a shrub)
//   height    length of a main stem, in the plant's own units (the instance scales it)
//   radius    stem radius at the ground
//   depth     how many times a branch forks
//   forks     children per fork (a number, or [min, max])
//   spread    angle a child turns away from its parent, radians
//   crook     how much each segment wanders (a dead camel thorn is all elbows; a broom shrub is nearly straight)
//   droop     pull toward the horizontal as branches thin (negative lifts them)
//   leaves    leaf cards per twig end (0 for dead wood); clump: radius of the ball they crowd into, if any
//   bark, leaf  colours (hex); leafSide 0..1 keeps foliage to one side of the plant
//   twine     { turns, radius, top }: the stems wind round each other up to `top` of the height before branching
//   sweep     [x, z]: the crown is combed that way, as by a prevailing wind
// Vertices carry `tone` (x: 0 bark .. 1 leaf, y: 0 at the base .. 1 at the tips) and `col` (their colour).
function growPlant(seed, p) {
  let n = 0;
  const rnd = () => hash(++n, 77, seed);
  const pos = [], nor = [], tone = [], col = [], uvs = [], idx = [];
  const cBark = new THREE.Color(p.bark ?? 0x6e5a48), cLeaf = new THREE.Color(p.leaf ?? 0x7d8458);
  const side = new THREE.Vector3(rnd() - 0.5, 0, rnd() - 0.5).normalize();
  const SIDES = p.sides || 5;
  const up = new THREE.Vector3(0, 1, 0), tmp = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
  // `v` is the distance along the branch and `rep` the number of times the bark wraps round it, both in bark
  // tiles, so the grain runs along the wood at about the same scale on a trunk and on a limb. The ring repeats
  // its first vertex at the end so the wrap has a clean seam.
  // `ref` is the previous ring's first cross vector. Carrying it along (instead of rebuilding the frame from
  // world up at every ring) keeps consecutive rings from turning against each other: where a winding trunk
  // passed through vertical the frame used to jump, and the tube between the two rings wrung itself thin.
  const ring = (c, dir, r, t, v = 0, rep = 1, ref = null) => {
    // Any two vectors across the branch.
    if (ref) a.copy(ref).addScaledVector(dir, -ref.dot(dir)).normalize();
    else a.crossVectors(dir, Math.abs(dir.y) > 0.9 ? tmp.set(1, 0, 0) : up).normalize();
    b.crossVectors(dir, a).normalize();
    const first = pos.length / 3;
    for (let k = 0; k <= SIDES; k++) {
      const ang = (k / SIDES) * Math.PI * 2, cx = Math.cos(ang), sx = Math.sin(ang);
      const nx = a.x * cx + b.x * sx, ny = a.y * cx + b.y * sx, nz = a.z * cx + b.z * sx;
      pos.push(c.x + nx * r, c.y + ny * r, c.z + nz * r); nor.push(nx, ny, nz); tone.push(0, t); col.push(cBark.r, cBark.g, cBark.b); uvs.push((k / SIDES) * rep, v);
    }
    return first;
  };
  const tube = (r0, r1) => { for (let k = 0; k < SIDES; k++) { const k1 = k + 1; idx.push(r0 + k, r0 + k1, r1 + k, r0 + k1, r1 + k1, r1 + k); } };
  const TILE = 0.7; // metres of bark per tile at the plant's own scale
  const wraps = (r) => Math.max(1, Math.round((2 * Math.PI * r) / TILE));
  const leaf = (c, dir, size) => {
    // A small leaf set across the twig, tilted at random; two-sided in the material. Pointed at both ends and
    // folded along its midrib (five vertices, four triangles): a plain rectangle read as confetti up close, and
    // a bush of them as a pile of planks.
    a.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).cross(dir).normalize();
    b.crossVectors(a, dir).normalize().multiplyScalar(0.5).addScaledVector(dir, 0.9).normalize();
    const f = pos.length / 3, w = size * (0.16 + rnd() * 0.08), nrm = tmp.crossVectors(a, b).normalize();
    const k = 0.75 + rnd() * 0.5, fold = w * (0.35 + rnd() * 0.4), curl = size * (rnd() - 0.3) * 0.25;
    // base, left edge, right edge, midrib (sunk: the fold), tip (curled up or down a little)
    for (const [u, v, d, sh] of [[0, 0, 0, 0.78], [-1, 0.42, 0, 1], [1, 0.42, 0, 1], [0, 0.45, -fold, 0.86], [0, 1, curl, 1.12]]) {
      pos.push(c.x + a.x * u * w + b.x * v * size + nrm.x * d, c.y + a.y * u * w + b.y * v * size + nrm.y * d, c.z + a.z * u * w + b.z * v * size + nrm.z * d);
      nor.push(nrm.x * 0.4, 0.9, nrm.z * 0.4); tone.push(1, 1);
      col.push(cLeaf.r * k * sh, cLeaf.g * k * sh, cLeaf.b * k * sh); uvs.push(0, 0);
    }
    idx.push(f, f + 1, f + 3, f + 1, f + 4, f + 3, f, f + 3, f + 2, f + 3, f + 4, f + 2);
  };
  const grow = (start, dir, len, r, depth, hTop) => {
    const segs = depth > 0 ? 3 : 2, c = start.clone(), d = dir.clone(), wr = wraps(r), vStep = (len / segs) / ((2 * Math.PI * r) / wr);
    let prev = ring(c, d, r, Math.min(1, c.y / hTop), 0, wr);
    const fr = a.clone();
    for (let s = 1; s <= segs; s++) {
      // Wander, and sag or lift a little, as the branch runs out.
      d.x += (rnd() - 0.5) * p.crook; d.y += (rnd() - 0.5) * p.crook - p.droop * 0.12; d.z += (rnd() - 0.5) * p.crook;
      if (p.sweep && depth < p.depth) { d.x += p.sweep[0] * 0.3; d.z += p.sweep[1] * 0.3; }
      // Nothing grows back into the ground.
      if (c.y < p.height * 0.25 && d.y < 0.05) d.y = 0.05 + Math.abs(d.y) * 0.5;
      d.normalize();
      c.addScaledVector(d, len / segs);
      const rr = r * (1 - (s / segs) * (depth > 0 ? 0.3 : 0.75));
      const cur = ring(c, d, rr, Math.min(1, c.y / hTop), s * vStep, wr, fr);
      fr.copy(a);
      tube(prev, cur); prev = cur;
    }
    if (depth <= 0) {
      const keep = !p.leafSide || tmp.copy(c).setY(0).normalize().dot(side) > 1 - 2 * p.leafSide;
      // With `clump`, the cards crowd into a ball round the twig end and point every way: a tuft of foliage,
      // not a row of leaves along the twig.
      for (let l = 0; keep && l < p.leaves; l++) {
        const at = tmp.copy(c).addScaledVector(d, -rnd() * len * 0.6).clone();
        if (p.clump) { at.x += (rnd() - 0.5) * p.clump; at.y += (rnd() - 0.5) * p.clump * 0.8; at.z += (rnd() - 0.5) * p.clump; }
        leaf(at, p.clump ? new THREE.Vector3(rnd() - 0.5, rnd() - 0.2, rnd() - 0.5).normalize() : d, p.leafSize * (0.7 + rnd() * 0.6));
      }
      return;
    }
    const forks = Array.isArray(p.forks) ? p.forks[0] + Math.floor(rnd() * (p.forks[1] - p.forks[0] + 1)) : p.forks;
    const roll0 = rnd() * Math.PI * 2;
    for (let f = 0; f < forks; f++) {
      // Turn away from the parent by `spread`, around it by an even share plus some scatter.
      a.crossVectors(d, Math.abs(d.y) > 0.9 ? tmp.set(1, 0, 0) : up).normalize();
      b.crossVectors(d, a).normalize();
      const roll = roll0 + (f / forks) * Math.PI * 2 + (rnd() - 0.5) * 1.2, tilt = p.spread * (0.6 + rnd() * 0.8);
      const nd = d.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(a, Math.sin(tilt) * Math.cos(roll)).addScaledVector(b, Math.sin(tilt) * Math.sin(roll)).normalize();
      grow(c, nd, len * (0.62 + rnd() * 0.2), r * 0.3 * 2.1 * (0.85 + rnd() * 0.3), depth - 1, hTop);
    }
  };
  if (p.twine) {
    // Stems that wind round one another: each follows a helix about the plant's axis, half a turn apart, the
    // helix tightening as it climbs; where they part the ordinary branching takes over.
    const tw = p.twine, N = 14, top = p.height * tw.top, ph0 = rnd() * 6.28;
    for (let st = 0; st < p.stems; st++) {
      const ph = ph0 + (st / p.stems) * Math.PI * 2, at = (t) => {
        const rr = tw.radius * (1 - t * 0.55), a2 = ph + t * tw.turns * Math.PI * 2;
        return new THREE.Vector3(Math.cos(a2) * rr + t * t * (p.sweep ? p.sweep[0] : 0) * 0.3, t * top - 0.05 * p.height, Math.sin(a2) * rr + t * t * (p.sweep ? p.sweep[1] : 0) * 0.3);
      };
      let prev = null, c = at(0), dir = at(1 / N).sub(c).normalize(), fr = null;
      const wr = wraps(p.radius), vStep = (top / N) * 1.15 / ((2 * Math.PI * p.radius) / wr);
      for (let k = 0; k <= N; k++) {
        const t = k / N; c = at(t); if (k < N) dir = at((k + 1) / N).sub(c).normalize();
        const cur = ring(c, dir, p.radius * (1 - t * 0.45) * (1 + (k === 0 ? 0.5 : 0)), Math.min(1, c.y / p.height), k * vStep, wr, fr);
        fr = a.clone();
        if (prev !== null) tube(prev, cur);
        prev = cur;
      }
      const forks = Array.isArray(p.forks) ? p.forks[1] : p.forks;
      for (let f = 0; f < forks; f++) {
        const roll = rnd() * Math.PI * 2, tilt = p.spread * (0.6 + rnd() * 0.8);
        a.crossVectors(dir, up).normalize(); b.crossVectors(dir, a).normalize();
        const nd = dir.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(a, Math.sin(tilt) * Math.cos(roll)).addScaledVector(b, Math.sin(tilt) * Math.sin(roll)).normalize();
        grow(c, nd, p.height * (1 - tw.top) * (tw.reach ?? 1) * (0.8 + rnd() * 0.4), p.radius * 0.5, p.depth - 1, p.height);
      }
    }
  } else for (let s = 0; s < p.stems; s++) {
    const ang = (s / p.stems) * Math.PI * 2 + rnd() * 1.5, lean = p.stems > 1 ? p.lean * (0.5 + rnd()) : p.lean * rnd();
    const dir = new THREE.Vector3(Math.cos(ang) * Math.sin(lean), Math.cos(lean), Math.sin(ang) * Math.sin(lean));
    const off = p.stems > 1 ? p.radius * 2.5 : 0;
    grow(new THREE.Vector3(Math.cos(ang) * off, -0.05 * p.height, Math.sin(ang) * off), dir, p.height * (0.45 + rnd() * 0.2), p.radius * (0.8 + rnd() * 0.4), p.depth, p.height);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('tone', new THREE.Float32BufferAttribute(tone, 2));
  g.setAttribute('col', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('blayer', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3).fill(p.barkLayer ?? 0), 1));
  g.setIndex(idx);
  return g;
}

// Shared scatter: instanced variants placed on a jittered lattice around the camera.
function scatter({ terrain, o, habits, accept, size, sink, mound, moundRatio = 0.12, farShadow }) {
  const uBark = uniform(new THREE.Color(o.barkTint)), uLeaf = uniform(new THREE.Color(o.leafTint)), uWind = uniform(o.wind);
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0, side: THREE.DoubleSide });
  // Optional bark scans from the host: options.barkMaps = [{ albedo, normal? }, ...]; a plant shape picks one by
  // index (`barkLayer`). The library ships none. They are packed into two array textures (colour, relief), so
  // however many barks there are the material binds two samplers.
  const barks = o.barkMaps || [];
  const packBark = (key, srgb) => {
    if (!barks.length || !barks.every((m) => m[key] && m[key].image)) return null;
    const size = Math.min(1024, barks[0][key].image.width), px = size * size * 4, data = new Uint8Array(px * barks.length);
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    barks.forEach((m, i) => {
      cx.drawImage(m[key].image, 0, 0, size, size);
      const src = cx.getImageData(0, 0, size, size).data, w = size * 4;
      // Canvas rows run top-down; texture rows bottom-up.
      for (let y = 0; y < size; y++) data.set(src.subarray(y * w, y * w + w), px * i + (size - 1 - y) * w);
    });
    const t = new THREE.DataArrayTexture(data, size, size, barks.length);
    t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType; t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.needsUpdate = true;
    return t;
  };
  const barkAlb = packBark('albedo', true), barkNrm = packBark('normal', false);
  mat.colorNode = Fn(() => {
    const t = attribute('tone', 'vec2');
    // Bark greys and bleaches toward the tips; each plant is a slightly different shade.
    const shade = float(instanceIndex).mul(0.618).fract().mul(0.3).add(0.85);
    // Bark is fibrous, not a smooth tube: fine streaks running up the wood, wandering a little, plus slower
    // light and dark patches. Strongest on trunks, fading out on twigs too thin to show it.
    const q = positionLocal, wood = float(1.0).sub(smoothstep(0.5, 1.0, t.y));
    const streak = sin(q.x.mul(140.0).add(q.z.mul(113.0)).add(sin(q.y.mul(11.0)).mul(2.2))).mul(sin(q.x.mul(57.0).sub(q.z.mul(71.0)).add(q.y.mul(3.0))));
    const blotch = sin(q.y.mul(6.3).add(q.x.mul(9.1))).mul(sin(q.z.mul(8.4).sub(q.y.mul(4.7))));
    const barkTex = streak.mul(0.2).add(blotch.mul(0.12)).mul(wood).add(1.0);
    const c = attribute('col', 'vec3').mul(shade);
    if (barkAlb) {
      // The scan gives the bark its pattern and most of its tone; the plant's own colour only pulls the hue.
      const scan = texture(barkAlb, uv()).depth(attribute('blayer', 'float')).rgb;
      const lum = dot(c, vec3(0.3333)), hue = c.div(lum.add(0.02));
      // ...and how dark it is: a dead camel thorn is nearly black, sagebrush wood pale grey.
      const depth = mix(float(1.0), lum.div(0.11).clamp(0.3, 1.7), 0.8);
      return mix(scan.mul(mix(vec3(1.0), hue, 0.55)).mul(depth).mul(vec3(uBark)).mul(o.barkGain).mul(mix(float(0.85), float(1.2), t.y)), c.mul(vec3(uLeaf)), t.x);
    }
    return mix(c.mul(vec3(uBark)).mul(mix(float(0.75), float(1.25), t.y)).mul(barkTex), c.mul(vec3(uLeaf)), t.x);
  })();
  // Leaves are lit like the ground they stand over (normal straight up), as the grass is: a card has two faces
  // and one of them always faces away from the sun, which showed as black rectangles among the grey ones.
  const leafUp = transformNormalToView(mix(normalLocal, vec3(0.0, 1.0, 0.0), attribute('tone', 'vec2').x));
  // With a bark relief map the furrows and ridges catch the light (leaves keep their flat lighting).
  mat.normalNode = barkNrm
    ? mix(normalMap(texture(barkNrm, uv()).depth(attribute('blayer', 'float')), vec2(o.barkRelief)), leafUp, attribute('tone', 'vec2').x)
    : leafUp;
  // Dune shadows fall on the plants as well. The scene shadow map is left out on purpose: twigs are thinner
  // than its texels, which shows as black speckle.
  if (terrain.shadowNode) mat.receivedShadowNode = Fn(([shadow]) => varying(terrain.shadowNode(positionWorld)));
  // Thin wood moves a little in the wind, more toward the tips; trunks stay put.
  mat.positionNode = Fn(() => {
    const t = attribute('tone', 'vec2').y, ph = float(instanceIndex).mul(2.3);
    const sway = sin(time.mul(1.6).add(ph).add(positionLocal.y.mul(3.0))).mul(0.02).add(sin(time.mul(3.7).add(ph.mul(1.7))).mul(0.008)).mul(smoothstep(0.35, 1.0, t)).mul(uWind);
    return positionLocal.add(vec3(sway, float(0.0), sway.mul(0.6)));
  })();

  const group = new THREE.Group();
  const geos = habits.map((h, i) => growPlant(o.seed * 97 + i * 613, h));
  const meshes = geos.map((g) => {
    const m = new THREE.InstancedMesh(g, mat, o.max);
    // Twigs are thinner than a shadow-map texel when they receive, which shows as black speckle; they still cast.
    m.castShadow = true; m.receiveShadow = !!terrain.shadowNode; m.frustumCulled = false; m.count = 0;
    group.add(m);
    return m;
  });
  const mounds = mound && o.mounds && terrain.sandMounds ? terrain.sandMounds(3000, moundRatio) : null;
  if (mounds) group.add(mounds.mesh);
  // Shadows past the reach of the scene's shadow map. A shadow map covers a few hundred metres; beyond it a
  // tree on an open pan stood with no shadow at all. From `farShadowFrom` metres outward each tree lays a soft
  // dark shape on the ground instead: a thin trunk line running away from the sun into a broken patch for the
  // crown, as long as the sun is low. At that distance nobody can tell it from the real thing.
  const uSun = uniform(new THREE.Vector3(0.4, 0.8, 0.4).normalize()), uFrom = uniform(o.farShadowFrom || 0);
  let far = null;
  if (farShadow && o.farShadowFrom > 0) {
    // Each shadow carries its own place and size (x, y, z, tree height) as an instanced attribute: a
    // positionNode on an InstancedMesh replaces the instance transform, which put them all at the origin.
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
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), e = new THREE.Euler();
  const side = Math.ceil((o.radius * 2) / o.spacing) | 1;
  let lastX = NaN, lastZ = NaN, total = 0;

  function update(camera) {
    const step = Math.max(1, Math.round(6 / o.spacing));
    const cx = Math.round(camera.position.x / (o.spacing * step)) * step, cz = Math.round(camera.position.z / (o.spacing * step)) * step;
    if (cx === lastX && cz === lastZ) return;
    lastX = cx; lastZ = cz;
    const half = (side - 1) >> 1, counts = meshes.map(() => 0);
    let nf = 0;
    mounds?.begin();
    // `amount` thins or thickens the whole scatter: sparser stands below 1, wider ones above it. Past 1 the
    // lattice is laid again with a different seed for each further whole unit, so the count keeps rising.
    const cover = Math.min(0.95, o.cover * Math.max(0.5, Math.min(2, o.amount)));
    for (let pass = 0; pass < Math.ceil(o.amount); pass++) {
    const share = Math.min(1, o.amount - pass), ps = o.seed + pass * 1009;
    for (let j = -half; j <= half; j++) for (let i = -half; i <= half; i++) {
      if (i * i + j * j > half * half) continue;
      const gx = cx + i, gz = cz + j;
      const pv = patch((gx * o.spacing) / o.patchSize, (gz * o.spacing) / o.patchSize, o.seed + 23);
      if (pv > cover) continue;
      if (hash(gx, gz, ps) > o.density * share * Math.min(1, (cover - pv) / 0.12 + 0.2)) continue;
      const x = (gx + hash(gx, gz, ps + 1) - 0.5) * o.spacing, z = (gz + hash(gx, gz, ps + 2) - 0.5) * o.spacing;
      const y = terrain.heightAt(x, z);
      const v = Math.min(meshes.length - 1, (hash(gx, gz, ps + 6) * meshes.length) | 0);
      if (y === null || !accept(x, z, habits[v])) continue;
      // Shrink into the ground toward the edge of the scatter, so nothing pops in.
      const dist = Math.hypot(x - camera.position.x, z - camera.position.z);
      const fade = 1 - Math.min(1, Math.max(0, (dist - o.radius * 0.7) / (o.radius * 0.28)));
      if (fade < 0.1) continue;
      if (counts[v] >= o.max) continue;
      const sc = size(hash(gx, gz, ps + 3)) * fade;
      q.setFromEuler(e.set((hash(gx, gz, ps + 8) - 0.5) * 0.16, hash(gx, gz, ps + 4) * Math.PI * 2, (hash(gx, gz, ps + 9) - 0.5) * 0.16));
      meshes[v].setMatrixAt(counts[v]++, m4.compose(p.set(x, y - sink * sc, z), q, s.set(sc, sc * (0.85 + hash(gx, gz, ps + 5) * 0.3), sc)));
      if (far && nf < o.max && dist > o.farShadowFrom * 0.7) far.geometry.attributes.inst.setXYZW(nf++, x, y + 0.03 + dist * 0.0004, z, habits[v].height * sc);
      if (mounds && dist < 120) { const mr = mound(habits[v], sc) * (0.85 + hash(gx, gz, ps + 12) * 0.4); mounds.add(x + mounds.wind[0] * mr * 0.3, z + mounds.wind[1] * mr * 0.3, mr, (hash(gx, gz, ps + 13) - 0.5) * 0.5, terrain.normalAt(x, z)); }
    }
    }
    total = 0;
    mounds?.end();
    if (far) { far.geometry.instanceCount = nf; far.geometry.attributes.inst.needsUpdate = true; }
    meshes.forEach((m, v) => { m.count = counts[v]; total += counts[v]; m.instanceMatrix.needsUpdate = true; });
  }

  return {
    mesh: group, update,
    /** Number of plants currently placed. */
    get count() { return total; },
    /** How many: 0 none, 1 the default scatter, 2 dense. Takes effect at once. */
    setAmount(a) { o.amount = Math.max(0, a); lastX = NaN; },
    setWind(v) { uWind.value = v; },
    /** Unit vector toward the sun (or moon); aims the far ground shadows. */
    setSun(dir) { uSun.value.copy(dir).normalize(); },
    /** Tints multiplied onto every plant's own bark and foliage colours (white leaves them as grown). */
    setColors({ bark, leaf } = {}) { if (bark !== undefined) uBark.value.set(bark); if (leaf !== undefined) uLeaf.value.set(leaf); },
    /** Forces the next update() to re-scatter (call after the terrain's heights change). */
    refresh() { lastX = NaN; },
    dispose() { geos.forEach((g) => g.dispose()); meshes.forEach((m) => m.dispose()); mat.dispose(); barkAlb?.dispose(); barkNrm?.dispose(); mounds?.dispose(); if (far) { far.geometry.dispose(); far.material.dispose(); } },
  };
}

/**
 * Twiggy desert shrubs, knee to chest high, in stands on thin sand and the floor between the dunes.
 * @param {object} args
 * @param {object} args.terrain  createDuneTerrain(...) result (uses heightAt, normalAt, maskAt, sandDepthAt)
 * @param {object} [args.options]  amount (1), radius (200 m), spacing (4 m), density (0.5), cover (0.4),
 *   patchSize (70 m), maxSand (0.9 m: only where the floor is less than this far down), maxSlope (16 deg),
 *   seed, max (instances per shape, 6000), barkTint, leafTint (multiplied onto each plant's own colours), wind
 */
export function createDuneBushes({ terrain, options = {} }) {
  const o = { amount: 1, radius: 200, spacing: 4, density: 0.5, cover: 0.4, patchSize: 70, maxSand: 0.9, maxSlope: 16, seed: 1, max: 6000,
    barkTint: 0xffffff, leafTint: 0xffffff, wind: 1, barkMaps: null, barkGain: 1.5, barkRelief: 1.2, mounds: true, ...options };
  const minUp = Math.cos(o.maxSlope * Math.PI / 180);
  const habits = [
    // Broom-like: many near-straight stems fanning up.
    { stems: 9, height: 1, radius: 0.012, depth: 2, forks: [2, 3], spread: 0.38, crook: 0.16, droop: -0.3, lean: 0.5, leaves: 3, leafSize: 0.05 },
    // Rounded and tangled.
    { stems: 6, height: 0.8, radius: 0.016, depth: 3, forks: 2, spread: 0.62, crook: 0.3, droop: 0.4, lean: 0.75, leaves: 3, leafSize: 0.04 },
    // Low, wide and mostly dead wood.
    { stems: 7, height: 0.6, radius: 0.014, depth: 2, forks: [2, 3], spread: 0.75, crook: 0.36, droop: 1.0, lean: 1.0, leaves: 1, leafSize: 0.035 },
    // Bare thorn skeleton.
    { stems: 4, height: 1.1, radius: 0.02, depth: 3, forks: [2, 3], spread: 0.55, crook: 0.4, droop: 0.2, lean: 0.55, leaves: 0, leafSize: 0, bark: 0x5a4a3c },
    // Cushion plant: a low, tight, grey-green dome.
    { sides: 4, stems: 13, height: 0.36, radius: 0.008, depth: 2, forks: [3, 4], spread: 0.7, crook: 0.3, droop: 0.4, lean: 1.15, leaves: 12, leafSize: 0.034, clump: 0.07, bark: 0x6a5c4a, leaf: 0x73805a },
    // Creosote-like: tall, open, wand-like stems with small dark leaves.
    { stems: 7, height: 1.5, radius: 0.013, depth: 3, forks: 2, spread: 0.34, crook: 0.2, droop: -0.2, lean: 0.45, leaves: 9, leafSize: 0.03, clump: 0.1, bark: 0x4f4238, leaf: 0x5f6e3c },
    // A dead, bleached ball of twigs, as a tumbleweed before it breaks loose.
    { sides: 4, stems: 9, height: 0.5, radius: 0.007, depth: 3, forks: [2, 3], spread: 0.9, crook: 0.5, droop: 0.6, lean: 1.2, leaves: 0, leafSize: 0, bark: 0xa8926c },
    // Sagebrush: a dense grey dome of fine twigs.
    { sides: 4, stems: 12, height: 0.7, radius: 0.009, depth: 2, forks: [3, 4], spread: 0.5, crook: 0.3, droop: 0.15, lean: 0.85, leaves: 18, leafSize: 0.036, clump: 0.085, bark: 0x8c867c, leaf: 0x8b8c7c },
  ];
  const api = scatter({
    terrain, o, habits, sink: 0.03,
    // A shrub holds a hummock of sand about as wide as itself.
    mound: (h, sc) => Math.max(0.3, h.height * sc * (0.42 + h.spread * 0.4)),
    size: (r) => 0.6 + r * r * 1.3,
    accept: (x, z) => {
      const sand = terrain.sandDepthAt ? terrain.sandDepthAt(x, z) : 0;
      if (sand > o.maxSand) return false; // roots need the floor within reach
      const nrm = terrain.normalAt(x, z), mk = terrain.maskAt(x, z);
      return nrm[1] >= minUp && !(mk && mk.slip > 0.2);
    },
  });
  api.mesh.name = 'dune-bushes';
  return api;
}

/**
 * Desert trees, far apart: dead black camel thorns on the bare floor, and a twined tamarisk that also
 * stands in shallow sand.
 * @param {object} args
 * @param {object} args.terrain  createDuneTerrain(...) result (uses heightAt, sandDepthAt)
 * @param {object} [args.options]  amount (1), radius (600 m), spacing (22 m), density (0.3), cover (0.4),
 *   patchSize (220 m), maxSand (0.15 m), seed, max (instances per shape, 1500), barkTint, leafTint, wind
 */
export function createDuneTrees({ terrain, options = {} }) {
  const o = { amount: 1, radius: 600, spacing: 22, density: 0.3, cover: 0.4, patchSize: 220, maxSand: 0.15, seed: 1, max: 1500,
    barkTint: 0xffffff, leafTint: 0xffffff, wind: 0.4, barkMaps: null, barkGain: 1.5, barkRelief: 1.4, farShadowFrom: 280, mounds: true, ...options };
  const habits = [
    // Dead camel thorn, as at Deadvlei: black, all elbows, leafless.
    { sides: 7, stems: 1, height: 3.2, radius: 0.16, depth: 4, forks: [2, 3], spread: 0.6, crook: 0.42, droop: 0.25, lean: 0.25, leaves: 0, leafSize: 0, bark: 0x4a3b30 },
    { sides: 7, stems: 1, height: 2.6, radius: 0.2, depth: 4, forks: 2, spread: 0.75, crook: 0.5, droop: 0.5, lean: 0.35, leaves: 0, leafSize: 0, bark: 0x4a3b30 },
    { sides: 7, stems: 2, height: 2.9, radius: 0.13, depth: 3, forks: [2, 3], spread: 0.55, crook: 0.45, droop: 0.1, lean: 0.4, leaves: 0, leafSize: 0, bark: 0x4a3b30 },
    // Twined tamarisk: two trunks wound round each other, opening into a wide, fine crown combed flat by the wind.
    { sides: 8, stems: 2, height: 2.8, radius: 0.1, depth: 4, forks: 3, spread: 0.8, crook: 0.3, droop: 0.9, lean: 0.2, leaves: 3, leafSize: 0.06,
      bark: 0x7a6650, leaf: 0x8a5a40, twine: { turns: 1.25, radius: 0.16, top: 0.55, reach: 1.7 }, sweep: [1, 0.3], maxSand: 1 },
  ];
  const api = scatter({
    terrain, o, habits, farShadow: true,
    // A thin skirt of sand round the foot of each trunk.
    moundRatio: 0.09, mound: (h, sc) => Math.min(1.5, 0.35 + h.radius * sc * 5), sink: 0.05,
    size: (r) => 0.8 + r * 0.9,
    // Dead trees keep to the bare floor; the living ones (which set their own maxSand) also stand in shallow sand.
    accept: (x, z, habit) => (terrain.sandDepthAt ? terrain.sandDepthAt(x, z) : 0) <= (habit.maxSand ? habit.maxSand - 0.05 : o.maxSand),
  });
  api.mesh.name = 'dune-trees';
  return api;
}
