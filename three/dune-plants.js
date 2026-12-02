// Desert grass tufts for a dune terrain: instanced clumps of thin blades scattered around the camera.
// Optional add-on to dunes-three.js. Placement is a pure function of world position and seed, so the same
// tuft is always in the same place however the camera got there. No assets: the clumps are built in code.
import * as THREE from 'three/webgpu';
import {
  Fn, uv, mix, vec3, float, sin, time, positionLocal, instanceIndex, fract, uniform, transformNormalToView,
  smoothstep, abs, max, length, step, positionWorld, varying,
} from 'three/tsl';

// Small deterministic hash -> 0..1 (integer lattice + seed).
function hash(x, z, s) {
  let h = (Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(s, 2147483647)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// Smooth value noise in 0..1, used to gather tufts into patches.
function patch(x, z, s) {
  const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(xi, zi, s), b = hash(xi + 1, zi, s), c = hash(xi, zi + 1, s), d = hash(xi + 1, zi + 1, s);
  return a + (b - a) * u + (c - a + (a - b + d - c) * u) * v;
}

// One clump: `blades` ribbons fanning out from a point, each leaning outward and drooping at the tip.
// uv.y runs 0 at the base to 1 at the tip; uv.x is a per-blade random number. `habit` 0..1 goes from an
// upright, tight clump to a low, splayed one, so the variants do not look like copies. `kind` scales the
// species: len (blade length), lean (how far blades splay), droop (how much tips arch over), width, foot
// (how wide the base is).
function buildTuft(blades, seed, habit, kind = {}) {
  const K = { len: 1, lean: 1, droop: 1, width: 1, foot: 1, ...kind };
  let n = seed >>> 0;
  const rnd = () => { n = (Math.imul(n, 1664525) + 1013904223) >>> 0; return n / 4294967296; };
  const pos = [], nor = [], uvs = [], idx = [], SEG = 6;
  const lopX = (rnd() - 0.5) * 0.5, lopZ = (rnd() - 0.5) * 0.5; // the whole clump leans a little one way
  for (let b = 0; b < blades; b++) {
    const ang = rnd() * Math.PI * 2, lean = (0.08 + rnd() * (0.7 + 0.75 * habit)) * K.lean, len = (0.22 + rnd() * 0.5) * (1.15 - 0.45 * habit) * K.len, w0 = (0.006 + rnd() * 0.005) * K.width;
    const ox = Math.cos(ang), oz = Math.sin(ang), sx = -oz, sz = ox, r0 = rnd() * (0.05 + 0.1 * habit) * K.foot, id = rnd(), base = pos.length / 3;
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG, out = r0 + Math.sin(lean) * len * t + 0.35 * K.droop * len * t * t * Math.sin(lean);
      const up = Math.cos(lean) * len * t - 0.45 * K.droop * len * t * t * Math.sin(lean), w = w0 * (1 - 0.7 * t);
      for (const side of [-1, 1]) {
        pos.push(ox * out + sx * w * side + lopX * up, up, oz * out + sz * w * side + lopZ * up);
        nor.push(0, 1, 0);
        uvs.push(id, t);
      }
      if (s < SEG) { const k = base + s * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  return g;
}

// terrain: the object returned by createDuneTerrain (heightAt, normalAt, maskAt are used).
// options: radius (m, default 170), spacing (m between candidate spots, default 5), density (0..1 share of
// spots inside a patch that grow a tuft, default 0.55), patchSize (m, default 90), cover (roughly the share of
// the ground that is patch, default 0.42), maxSlope (deg, default 14), seed, blades (per tuft, default 260),
// baseColor, tipColor, wind (sway, default 1), shadow (0..1 darkness of the ground shadow, default 0.62).
export function createDuneGrass({ terrain, options = {} }) {
  const o = { radius: 170, spacing: 5, density: 0.55, patchSize: 90, cover: 0.42, maxSlope: 14, seed: 7, blades: 260,
    baseColor: 0x8c7a48, tipColor: 0x7f8a52, dryColor: 0xbfa772, fringe: 0.5, mounds: true, wind: 1, shadow: 0.62, castShadow: true, amount: 1, ...options };
  const side = Math.ceil((2 * o.radius) / o.spacing) + 1, cap = side * side;
  // Seven kinds of clump: four habits of the common bunch grass, then a tall arching grass, a short stiff
  // tussock and a sparse wiry tuft. [blade share, habit, kind]
  const KINDS = [
    [0.6, 0, {}], [0.85, 0.33, {}], [1.1, 0.67, {}], [1.35, 1, {}],
    [0.7, 0.15, { len: 2.1, lean: 0.55, droop: 1.9, width: 0.8, foot: 0.7 }],
    [1.6, 0.2, { len: 0.42, lean: 0.8, droop: 0.3, width: 1.1, foot: 1.6 }],
    [0.22, 0.6, { len: 1.5, lean: 1.25, droop: 0.4, width: 0.7, foot: 0.5 }],
  ];
  const VARIANTS = KINDS.length;
  const uWind = uniform(o.wind), uBase = uniform(new THREE.Color(o.baseColor)), uTip = uniform(new THREE.Color(o.tipColor)), uDry = uniform(new THREE.Color(o.dryColor));
  const uSun = uniform(new THREE.Vector3(0.4, 0.8, 0.4).normalize());

  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
  mat.colorNode = Fn(() => {
    const t = uv().y;
    const tint = fract(float(instanceIndex).mul(0.6180339)).mul(0.45).add(0.75); // each clump a little greener or drier
    const dry = fract(uv().x.mul(7.31)).mul(0.3).add(0.8);                        // each blade too
    // Darker toward the base, where the clump shades itself.
    // Some clumps are still green, most are half cured, some are dead straw; within a clump the outer blades
    // cure first.
    const cured = fract(float(instanceIndex).mul(0.754877)), outer = fract(uv().x.mul(3.77));
    const straw = smoothstep(0.25, 0.95, cured.mul(0.75).add(outer.mul(0.4)));
    const green = mix(vec3(uBase), vec3(uTip).mul(tint), t);
    return mix(green, vec3(uDry).mul(tint.mul(0.5).add(0.6)), straw.mul(t.mul(0.5).add(0.5))).mul(dry).mul(t.mul(0.6).add(0.4));
  })();
  // Blades are far too thin for per-face lighting or shadow-map texels to read as anything but noise: light
  // every blade like the ground it grows from (normal straight up) and let the base darkening carry the volume.
  mat.normalNode = transformNormalToView(vec3(0.0, 1.0, 0.0));
  // Dune shadows fall on the grass (the scene shadow map does not: see above).
  if (terrain.shadowNode) mat.receivedShadowNode = Fn(([shadow]) => varying(terrain.shadowNode(positionWorld)));
  // Tips sway a few centimetres; the base stays planted.
  mat.positionNode = Fn(() => {
    const t = uv().y, ph = float(instanceIndex).mul(1.7).add(uv().x.mul(6.0));
    const sway = sin(time.mul(1.9).add(ph)).mul(0.035).add(sin(time.mul(4.3).add(ph.mul(2.0))).mul(0.012)).mul(t.mul(t)).mul(uWind);
    return positionLocal.add(vec3(sway, float(0.0), sway.mul(0.6)));
  })();

  const group = new THREE.Group();
  group.name = 'dune-grass';
  const geos = [], tufts = [];
  for (let v = 0; v < VARIANTS; v++) {
    const g = buildTuft(Math.round(o.blades * KINDS[v][0]), o.seed * 31 + v * 977, KINDS[v][1], KINDS[v][2]);
    const m = new THREE.InstancedMesh(g, mat, cap);
    m.castShadow = o.castShadow; // real shadows through the scene's shadow map; the decal below keeps the contact shadow
    m.receiveShadow = !!terrain.shadowNode;
    m.frustumCulled = false;
    m.count = 0;
    geos.push(g); tufts.push(m); group.add(m);
  }

  // Ground shadows as soft decals. A shadow map's texels are coarser than a blade, so a tuft's real shadow
  // comes out as blotches; instead each tuft lays a soft dark streak on the sand, pointing away from the sun
  // and lengthening as the sun drops. Each decal instance is translate + uniform scale only.
  const shadowGeo = new THREE.PlaneGeometry(1, 1, 1, 4).rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  shadowMat.positionNode = Fn(() => {
    const flat = max(length(uSun.xz), 1e-3), away = uSun.xz.negate().div(flat);
    const reach = float(0.35).add(float(0.42).mul(flat).div(max(uSun.y, 0.12))).min(4.5);
    const along = positionLocal.z.add(0.5).mul(reach).sub(0.18), across = positionLocal.x.mul(0.75);
    return vec3(away.x.mul(along).sub(away.y.mul(across)), float(0.015), away.y.mul(along).add(away.x.mul(across)));
  })();
  shadowMat.colorNode = vec3(0.17, 0.08, 0.04);
  shadowMat.opacityNode = Fn(() => {
    const p = uv(), v = float(1.0).sub(p.y); // v: 0 under the tuft, 1 at the far end
    const body = float(1.0).sub(smoothstep(0.12, 0.5, abs(p.x.sub(0.5)).mul(mix(float(1.0), float(1.6), v))));
    // Dark right under the clump whatever the sun does (the blades block the sky there), thinning along the streak.
    const contact = float(1.0).sub(smoothstep(0.0, 0.22, v)).mul(0.5);
    return body.mul(float(1.0).sub(smoothstep(0.3, 1.0, v)).mul(step(0.0, uSun.y)).mul(o.castShadow ? 0 : 1).add(contact)).mul(o.shadow);
  })();
  const shadows = new THREE.InstancedMesh(shadowGeo, shadowMat, cap);
  shadows.frustumCulled = false;
  shadows.count = 0;
  shadows.renderOrder = 1;
  group.add(shadows);

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0), nrm = new THREE.Vector3(), yaw = new THREE.Quaternion(), noRot = new THREE.Quaternion();
  const minUp = Math.cos(o.maxSlope * Math.PI / 180);
  let lastX = NaN, lastZ = NaN;

  // The bigger clumps hold a low pedestal of sand; small ones none.
  const mounds = o.mounds && terrain.sandMounds ? terrain.sandMounds(2500, 0.1) : null;
  if (mounds) group.add(mounds.mesh);

  function update(camera) {
    const cx = Math.round(camera.position.x / o.spacing), cz = Math.round(camera.position.z / o.spacing);
    if (cx === lastX && cz === lastZ) return;
    lastX = cx; lastZ = cz;
    const half = (side - 1) >> 1, counts = new Array(VARIANTS).fill(0);
    let ks = 0;
    mounds?.begin();
    // Past amount 1 the lattice is laid again with a different seed for each further whole unit.
    for (let pass = 0; pass < Math.ceil(o.amount); pass++) {
    const share = Math.min(1, o.amount - pass), ps = o.seed + pass * 1009;
    for (let j = -half; j <= half; j++) for (let i = -half; i <= half; i++) {
      const gx = cx + i, gz = cz + j;
      if (i * i + j * j > half * half) continue;
      const pv = patch((gx * o.spacing) / o.patchSize, (gz * o.spacing) / o.patchSize, o.seed);
      // `amount` thins or thickens the whole scatter: sparser patches below 1, wider ones above it.
      const cover = Math.min(0.95, o.cover * Math.max(0.5, Math.min(2, o.amount)));
      const x = (gx + hash(gx, gz, ps + 1) - 0.5) * o.spacing, z = (gz + hash(gx, gz, ps + 2) - 0.5) * o.spacing;
      // Where it grows: in patches anywhere, and in a fringe round every pan, where the sand is thin and what
      // little rain falls runs off the hard floor and soaks in. The hard floor itself carries very little.
      const sd = terrain.sandDepthAt ? terrain.sandDepthAt(x, z) : 1, fringe = sd !== null && sd > 0.03 && sd < 0.7;
      if (pv > cover) { if (!fringe || hash(gx, gz, ps) > o.density * share * o.fringe) continue; }
      // Thick in the heart of a patch, straggling at its edge.
      else if (hash(gx, gz, ps) > o.density * share * (0.25 + 0.75 * Math.min(1, (cover - pv) / 0.12))) continue;
      if (sd !== null && sd <= 0.03 && hash(gx, gz, ps + 14) > 0.25) continue;
      const y = terrain.heightAt(x, z);
      if (y === null) continue;
      const n = terrain.normalAt(x, z), mk = terrain.maskAt(x, z);
      if (n[1] < minUp || !mk || mk.slip > 0.2) continue; // not on steep sand or slip faces
      // Shrink into the ground toward the edge of the scatter radius, so tufts neither pop in there nor show as
      // pale specks on far ridges. (Done here on the CPU: reading the world position inside an instanced
      // material's positionNode put tufts in the sky.)
      const dist = Math.hypot(x - camera.position.x, z - camera.position.z);
      const fade = 1 - Math.min(1, Math.max(0, (dist - o.radius * 0.55) / (o.radius * 0.4)));
      if (fade < 0.08) continue;
      const r = hash(gx, gz, ps + 3), size = (0.35 + r * r * 1.7) * fade; // many small, a few big
      const v = Math.min(VARIANTS - 1, (hash(gx, gz, ps + 6) * VARIANTS) | 0);
      nrm.set(n[0] * 0.5, 1, n[2] * 0.5).normalize();           // lean halfway to the slope normal
      q.setFromUnitVectors(up, nrm).multiply(yaw.setFromAxisAngle(up, hash(gx, gz, ps + 4) * Math.PI * 2));
      const tall = size * (0.7 + hash(gx, gz, ps + 5) * 0.7);
      if (ks >= cap) continue;
      tufts[v].setMatrixAt(counts[v]++, m4.compose(p.set(x, y - 0.02, z), q, s.set(size, tall, size)));
      shadows.setMatrixAt(ks++, m4.compose(p.set(x, y, z), noRot, s.setScalar((size + tall) * 0.5)));
      if (mounds && size > 0.85 && dist < 45) { const mr = size * 0.32; mounds.add(x + mounds.wind[0] * mr * 0.3, z + mounds.wind[1] * mr * 0.3, mr, (hash(gx, gz, ps + 13) - 0.5) * 0.5, n); }
    }
    }
    tufts.forEach((m, v) => { m.count = counts[v]; m.instanceMatrix.needsUpdate = true; });
    mounds?.end();
    shadows.count = ks;
    shadows.instanceMatrix.needsUpdate = true;
  }

  return {
    mesh: group, update,
    /** Number of tufts currently placed. */
    get count() { return shadows.count; },
    /** Unit vector toward the sun; sets the direction and length of the ground shadows. */
    setSun(dir) { uSun.value.copy(dir).normalize(); },
    /** Forces the next update() to re-scatter (call after the terrain's heights change). */
    refresh() { lastX = NaN; },
    setWind(v) { uWind.value = v; },
    /** How much grass: 0 none, 1 the default scatter, 2 dense. Takes effect at once. */
    setAmount(a) { o.amount = Math.max(0, a); lastX = NaN; },
    dispose() { geos.forEach((g) => g.dispose()); tufts.forEach((m) => m.dispose()); mat.dispose(); shadowGeo.dispose(); shadowMat.dispose(); shadows.dispose(); mounds?.dispose(); },
  };
}
