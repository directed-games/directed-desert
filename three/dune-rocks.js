// Rocks for a dune terrain: instanced stones scattered around the camera on the bare floor between the dunes,
// from grit-sized pebbles to the odd boulder, each sunk a little into the ground. Optional add-on to
// dunes-three.js. Placement is a pure function of world position and seed, so the same rock is always in the
// same place however the camera got there. No assets: the shapes are built in code; a rock scan can be passed
// in for the surface (options.albedo), laid on without seams by projecting it along the three axes.
import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, float, mix, positionLocal, positionWorld, cameraPosition, normalLocal, texture, abs, pow, smoothstep, uniform,
  uv, fract, floor, sin, dot, length, varying,
} from 'three/tsl';

// Small deterministic hash -> 0..1 (integer lattice + seed).
function hash(x, z, s) {
  let h = (Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(s, 2147483647)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function hash3(x, y, z, s) { return hash(x + Math.imul(y, 57), z + Math.imul(y, 131), s); }
// Smooth 3D value noise in -1..1.
function noise3(x, y, z, s) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const L = (a, b, t) => a + (b - a) * t, H = (i, j, k) => hash3(xi + i, yi + j, zi + k, s);
  return L(L(L(H(0, 0, 0), H(1, 0, 0), u), L(H(0, 1, 0), H(1, 1, 0), u), v), L(L(H(0, 0, 1), H(1, 0, 1), u), L(H(0, 1, 1), H(1, 1, 1), u), v), w) * 2 - 1;
}
// Smooth 2D value noise in 0..1, used to gather rocks into fields.
function patch(x, z, s) {
  const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(xi, zi, s), b = hash(xi + 1, zi, s), c = hash(xi, zi + 1, s), d = hash(xi + 1, zi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// One rock: a sphere pushed in and out by a few octaves of noise, then cut by two or three random planes
// (weathered rock breaks along joints, which is what gives it flat faces and edges instead of a potato
// shape), and squashed so it sits low. Unit size, about 1 across.
function buildRock(seed, detail) {
  // IcosahedronGeometry gives every triangle its own three vertices, which shades as flat facets. Weld the
  // shared corners so the normals average across faces and the rock shades as one smooth, weathered surface.
  const src = new THREE.IcosahedronGeometry(0.5, detail).attributes.position, ids = new Map(), verts = [], index = [];
  for (let i = 0; i < src.count; i++) {
    const key = Math.round(src.getX(i) * 1e4) + ',' + Math.round(src.getY(i) * 1e4) + ',' + Math.round(src.getZ(i) * 1e4);
    let id = ids.get(key);
    if (id === undefined) { id = verts.length / 3; ids.set(key, id); verts.push(src.getX(i), src.getY(i), src.getZ(i)); }
    index.push(id);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(index);
  const pos = g.attributes.position, v = new THREE.Vector3();
  const planes = [];
  for (let k = 0; k < 3; k++) {
    const n = new THREE.Vector3(hash(k, 1, seed) - 0.5, (hash(k, 2, seed) - 0.5) * 0.6, hash(k, 3, seed) - 0.5).normalize();
    planes.push({ n, d: 0.26 + hash(k, 4, seed) * 0.16 });
  }
  const squash = 0.55 + hash(9, 9, seed) * 0.3, stretch = 0.8 + hash(8, 8, seed) * 0.5;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const dir = v.clone().normalize();
    let r = 0.5 * (1 + noise3(dir.x * 1.6, dir.y * 1.6, dir.z * 1.6, seed) * 0.28 + noise3(dir.x * 4.1, dir.y * 4.1, dir.z * 4.1, seed + 7) * 0.1
      + noise3(dir.x * 11, dir.y * 11, dir.z * 11, seed + 19) * 0.03 + noise3(dir.x * 27, dir.y * 27, dir.z * 27, seed + 31) * 0.012);
    // A soft minimum against each joint plane: a flat face with a worn, rounded edge, not a knife cut.
    for (const p of planes) { const along = dir.dot(p.n); if (along > 0) { const c = p.d / along, k = 0.05, h = Math.max(0, Math.min(1, 0.5 + (c - r) / (2 * k))); r = c + (r - c) * h - k * h * (1 - h); } }
    v.copy(dir).multiplyScalar(r);
    pos.setXYZ(i, v.x * stretch, v.y * squash, v.z);
  }
  g.computeVertexNormals();
  return g;
}

const VARIANTS = 5;

/**
 * @param {object} args
 * @param {object} args.terrain  createDuneTerrain(...) result (uses heightAt, normalAt, sandDepthAt)
 * @param {object} [args.options]
 * @param {number} [args.options.amount=1]      how many rocks: 0 none, 1 default; each further whole unit lays the scatter again (also setAmount)
 * @param {number} [args.options.radius=140]    scatter radius around the camera, metres
 * @param {number} [args.options.spacing=1.6]   lattice spacing, metres
 * @param {number} [args.options.density=0.5]   share of lattice cells holding a rock inside a rock field
 * @param {number} [args.options.cover=0.45]    share of the bare floor that carries rock fields
 * @param {number} [args.options.maxSand=0.12]  rocks only where the sand is thinner than this, metres
 * @param {number} [args.options.seed=1]
 * @param {number} [args.options.max=12000]      instance cap per shape
 * @param {THREE.ColorRepresentation} [args.options.color=0x9a8672]
 * @param {THREE.Texture|null} [args.options.albedo=null]  optional rock scan (repeat-wrapped), 1 tile per rock width
 */
export function createDuneRocks({ terrain, options = {} }) {
  const o = { amount: 1, radius: 140, spacing: 1.6, density: 0.5, cover: 0.45, maxSand: 0.12, seed: 1, max: 12000, color: 0x9a8672, albedo: null, mounds: true, sandFoot: 1, foot: 0.5, lod: 0.025, ...options };
  const uColor = uniform(new THREE.Color(o.color));
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
  mat.colorNode = Fn(() => {
    // Dust settles on what faces up; the underside and the foot stay darker.
    const upness = smoothstep(-0.2, 0.9, normalLocal.y);
    let base = vec3(uColor);
    if (o.albedo) {
      // Project the scan along each axis and blend by the face direction: no seams, no stretching.
      const w = pow(abs(normalLocal), vec3(4.0)), ws = w.x.add(w.y).add(w.z);
      const p = positionLocal.mul(1.1);
      const tri = texture(o.albedo, p.zy).rgb.mul(w.x).add(texture(o.albedo, p.xz).rgb.mul(w.y)).add(texture(o.albedo, p.xy).rgb.mul(w.z)).div(ws);
      // Keep the scan's detail but pull its overall tone to the chosen rock colour.
      base = tri.mul(vec3(uColor)).mul(2.6);
    }
    // Sand rides a little way up the foot, higher in places, and dusts the flat tops.
    const sand = terrain.colors?.sand ? vec3(terrain.colors.sand) : vec3(0.79, 0.62, 0.42);
    const wob = sin(positionLocal.x.mul(9.0).add(positionLocal.z.mul(6.0))).mul(sin(positionLocal.z.mul(11.0).sub(positionLocal.x.mul(4.0)))).mul(0.05);
    const foot = float(1.0).sub(smoothstep(-0.07, 0.07, positionLocal.y.add(wob))).mul(0.8).add(smoothstep(0.8, 1.0, normalLocal.y).mul(0.18));
    return mix(base.mul(mix(float(0.62), float(1.08), upness)), sand, foot.mul(o.sandFoot));
  })();
  // Dune shadows reach the rocks too (the terrain itself is not in the scene's shadow map).
  if (terrain.shadowNode) mat.receivedShadowNode = Fn(([shadow]) => shadow.mul(varying(terrain.shadowNode(positionWorld))));

  const group = new THREE.Group();
  group.name = 'dune-rocks';
  const geos = [], meshes = [];
  // Each shape at two levels of detail: about 20000 triangles for a stone that is large on screen, 320 for one
  // that is small or far (the same seed, so the same shape). Every pebble used to carry the full 20000, and
  // a rock field at the top of the slider drew over a hundred million triangles. meshes[v] is the detailed
  // one, meshes[VARIANTS + v] the coarse one.
  for (const detail of [5, 2]) for (let v = 0; v < VARIANTS; v++) {
    const g = buildRock(o.seed * 53 + v * 811, detail);
    const m = new THREE.InstancedMesh(g, mat, o.max);
    m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; m.count = 0;
    geos.push(g); meshes.push(m); group.add(m);
  }

  const mounds = o.mounds && terrain.sandMounds ? terrain.sandMounds(4000, 0.13) : null;
  if (mounds) group.add(mounds.mesh);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), e = new THREE.Euler();
  const side = Math.ceil((o.radius * 2) / o.spacing) | 1;
  let lastX = NaN, lastZ = NaN, total = 0;

  function update(camera) {
    const step = 8; // re-scatter only when the camera has crossed this many lattice cells
    const cx = Math.round(camera.position.x / (o.spacing * step)) * step, cz = Math.round(camera.position.z / (o.spacing * step)) * step;
    if (cx === lastX && cz === lastZ) return;
    lastX = cx; lastZ = cz;
    const half = (side - 1) >> 1, counts = new Array(VARIANTS * 2).fill(0);
    mounds?.begin();
    // Past amount 1 the lattice is laid again with a different seed for each further whole unit.
    for (let pass = 0; pass < Math.ceil(o.amount); pass++) {
    const share = Math.min(1, o.amount - pass), ps = o.seed + pass * 1009;
    for (let j = -half; j <= half; j++) for (let i = -half; i <= half; i++) {
      if (i * i + j * j > half * half) continue;
      const gx = cx + i, gz = cz + j;
      // Rock fields tens of metres across, thick in the middle, straggling at the edge.
      const pv = patch((gx * o.spacing) / 38, (gz * o.spacing) / 38, o.seed + 11);
      // `amount` thins or thickens the whole scatter: fewer rocks per field below 1, wider fields above it.
      const cover = Math.min(0.95, o.cover * Math.max(0.5, Math.min(2, o.amount)));
      const x = (gx + hash(gx, gz, ps + 1) - 0.5) * o.spacing, z = (gz + hash(gx, gz, ps + 2) - 0.5) * o.spacing;
      const sand = terrain.sandDepthAt ? terrain.sandDepthAt(x, z) : 0;
      if (sand === null || sand > o.maxSand) continue;
      if (pv > cover) {
        // Outside the rock fields stones still gather along the foot of the dunes, where the floor comes out
        // from under the sand: the wind keeps that strip swept and what rolls off the slope stops there.
        if (!terrain.sandDepthAt || hash(gx, gz, ps) > o.density * share * o.foot) continue;
        const D = 5, deep = (dx, dz) => (terrain.sandDepthAt(x + dx, z + dz) ?? 0) > 0.4;
        if (!(deep(D, 0) || deep(-D, 0) || deep(0, D) || deep(0, -D))) continue;
      } else if (hash(gx, gz, ps) > o.density * share * Math.min(1, (cover - pv) / 0.15 + 0.12)) continue;
      const y = terrain.heightAt(x, z);
      if (y === null) continue;
      // Mostly fist-sized, a few knee-high, the rare boulder.
      const r = hash(gx, gz, ps + 3), size = 0.05 + Math.pow(r, 9) * 1.4 + hash(gx, gz, ps + 7) * 0.1;
      const dist = Math.hypot(x - camera.position.x, z - camera.position.z);
      // Small stones are not worth drawing far away; big ones stay to the edge of the scatter.
      if (dist > o.radius * Math.min(1, 0.25 + size * 1.6)) continue;
      // Detailed only where the stone covers enough of the view to show it (about 2.5% of its distance across).
      const v = Math.min(VARIANTS - 1, (hash(gx, gz, ps + 6) * VARIANTS) | 0) + (size > dist * o.lod ? 0 : VARIANTS);
      if (counts[v] >= o.max) continue;
      q.setFromEuler(e.set((hash(gx, gz, ps + 8) - 0.5) * 0.5, hash(gx, gz, ps + 4) * Math.PI * 2, (hash(gx, gz, ps + 9) - 0.5) * 0.5));
      // Sunk by a fifth to a third: rocks on a desert floor sit in it, not on it.
      const sink = size * (0.1 + hash(gx, gz, ps + 5) * 0.12);
      meshes[v].setMatrixAt(counts[v]++, m4.compose(p.set(x, y + size * 0.18 - sink, z), q, s.setScalar(size)));
      // Anything bigger than a fist traps sand: a bank whose thick part lies just downwind of the stone.
      if (mounds && size > 0.12 && dist < 90) { const mr = Math.min(size, 0.35 + size * 0.35) * (1.0 + hash(gx, gz, ps + 12) * 0.5); mounds.add(x + mounds.wind[0] * mr * 0.55, z + mounds.wind[1] * mr * 0.55, mr, (hash(gx, gz, ps + 13) - 0.5) * 0.5); }
    }
    }
    total = 0;
    mounds?.end();
    meshes.forEach((m, v) => { m.count = counts[v]; total += counts[v]; m.instanceMatrix.needsUpdate = true; });
  }

  return {
    mesh: group, update,
    /** Number of rocks currently placed. */
    get count() { return total; },
    setColor(c) { uColor.value.set(c); },
    /** How many rocks: 0 none, 1 the default scatter, 2 a boulder field. Takes effect at once. */
    setAmount(a) { o.amount = Math.max(0, a); lastX = NaN; },
    /** Forces the next update() to re-scatter (call after the terrain's heights change). */
    refresh() { lastX = NaN; },
    dispose() { geos.forEach((g) => g.dispose()); meshes.forEach((m) => m.dispose()); mat.dispose(); mounds?.dispose(); },
  };
}
