// Desert grass tufts for a dune terrain: 3-tier LOD instanced clumps scattered around the camera with cached
// world-space tiles, frustum culling, near-only shadow casting, and single-pass dune shadow modulation.
// Placement is a pure function of world position and seed. No assets: clumps are built in code.
import * as THREE from 'three/webgpu';
import {
  Fn, uv, mix, vec3, float, sin, time, positionLocal, instanceIndex, fract, uniform, transformNormalToView,
  smoothstep, positionWorld, varying,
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
  return a + (b - a) * u + (c - a + (a - b + d - c) * u) * v;
}

// One clump at LOD 0 (hero, SEG=5), 1 (mid, SEG=2, 35% blades widened 1.85x), or 2 (far, SEG=1, 16 blades widened 3.2x).
function buildTuft(blades, seed, habit, kind = {}, lod = 0) {
  const K = { len: 1, lean: 1, droop: 1, width: 1, foot: 1, ...kind };
  let n = seed >>> 0;
  const rnd = () => { n = (Math.imul(n, 1664525) + 1013904223) >>> 0; return n / 4294967296; };
  const SEG = lod === 0 ? 5 : (lod === 1 ? 2 : 1);
  const count = lod === 0 ? blades : (lod === 1 ? Math.max(18, Math.round(blades * 0.35)) : Math.max(10, Math.min(20, Math.round(blades * 0.1))));
  const wMul = lod === 0 ? 1 : (lod === 1 ? 1.85 : 3.2);
  const pos = [], nor = [], uvs = [], idx = [];
  const lopX = (rnd() - 0.5) * 0.5, lopZ = (rnd() - 0.5) * 0.5;
  for (let b = 0; b < count; b++) {
    const ang = rnd() * Math.PI * 2, lean = (0.08 + rnd() * (0.7 + 0.75 * habit)) * K.lean, len = (0.22 + rnd() * 0.5) * (1.15 - 0.45 * habit) * K.len;
    const w0 = (0.006 + rnd() * 0.005) * K.width * wMul;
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

export function createDuneGrass({ terrain, options = {} }) {
  const o = { radius: 170, spacing: 5, density: 0.55, patchSize: 90, cover: 0.42, maxSlope: 14, seed: 7, blades: 260,
    baseColor: 0x8c7a48, tipColor: 0x7f8a52, dryColor: 0xbfa772, fringe: 0.5, mounds: true, wind: 1, shadow: 0.62, castShadow: true, amount: 1, ...options };
  const side = Math.ceil((2 * o.radius) / o.spacing) + 1, cap = side * side;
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
    const tint = fract(float(instanceIndex).mul(0.6180339)).mul(0.45).add(0.75);
    const dry = fract(uv().x.mul(7.31)).mul(0.3).add(0.8);
    const cured = fract(float(instanceIndex).mul(0.754877)), outer = fract(uv().x.mul(3.77));
    const straw = smoothstep(0.25, 0.95, cured.mul(0.75).add(outer.mul(0.4)));
    const green = mix(vec3(uBase), vec3(uTip).mul(tint), t);
    return mix(green, vec3(uDry).mul(tint.mul(0.5).add(0.6)), straw.mul(t.mul(0.5).add(0.5))).mul(dry).mul(t.mul(0.6).add(0.4));
  })();
  mat.normalNode = transformNormalToView(vec3(0.0, 1.0, 0.0));
  // Single-pass dune shadow via applyDuneShadow; grass intentionally never receives scene shadow map.
  if (terrain.shadowNode && terrain.applyDuneShadow) terrain.applyDuneShadow(mat, varying(terrain.shadowNode(positionWorld)));
  mat.positionNode = Fn(() => {
    const t = uv().y, ph = float(instanceIndex).mul(1.7).add(uv().x.mul(6.0));
    const sway = sin(time.mul(1.9).add(ph)).mul(0.035).add(sin(time.mul(4.3).add(ph.mul(2.0))).mul(0.012)).mul(t.mul(t)).mul(uWind);
    return positionLocal.add(vec3(sway, float(0.0), sway.mul(0.6)));
  })();

  const group = new THREE.Group();
  group.name = 'dune-grass';
  const geos = [], meshes = [];
  // 3 LODs per kind: LOD0 (< 18 m, casts shadow), LOD1 (18-55 m, casts shadow only < 35 m via separate mesh), LOD2 (55-170 m, no shadow).
  const lodM = [[], [], [], []]; // 0: LOD0 shadow, 1: LOD1 shadow (<35m), 2: LOD1 no-shadow (35-55m), 3: LOD2 no-shadow (55-170m)
  const mkM = (g, c, cast) => {
    const m = new THREE.InstancedMesh(g, mat, c);
    m.castShadow = cast && o.castShadow; m.receiveShadow = false; m.frustumCulled = false; m.count = 0; m.visible = false;
    group.add(m); meshes.push(m); return m;
  };
  for (let v = 0; v < VARIANTS; v++) {
    const bl = Math.round(o.blades * KINDS[v][0]), sd = o.seed * 31 + v * 977;
    const g0 = buildTuft(bl, sd, KINDS[v][1], KINDS[v][2], 0);
    const g1 = buildTuft(bl, sd, KINDS[v][1], KINDS[v][2], 1);
    const g2 = buildTuft(bl, sd, KINDS[v][1], KINDS[v][2], 2);
    geos.push(g0, g1, g2);
    lodM[0].push(mkM(g0, Math.min(cap, 260), true));
    lodM[1].push(mkM(g1, Math.min(cap, 900), true));
    lodM[2].push(mkM(g1, Math.min(cap, 1000), false));
    lodM[3].push(mkM(g2, cap, false));
  }

  let shEnabled = !!o.castShadow, curShadowDist = 85;
  function setShadowQuality({ enabled = true, maxDist = 85 } = {}) {
    shEnabled = !!enabled && !!o.castShadow;
    curShadowDist = Math.max(0, maxDist);
    for (let v = 0; v < VARIANTS; v++) {
      lodM[0][v].castShadow = shEnabled && curShadowDist > 0;
      lodM[1][v].castShadow = shEnabled && curShadowDist > 18;
      lodM[3][v].castShadow = shEnabled && curShadowDist > 60;
    }
    lastX = NaN;
  }

  const mounds = o.mounds && terrain.sandMounds ? terrain.sandMounds(2500, 0.1) : null;
  if (mounds) group.add(mounds.mesh);
  let skirtScale = Math.max(0, o.sandSkirts ?? 1);
  if (mounds) mounds.mesh.visible = skirtScale > 0.01;
  function setSandSkirts(v) {
    skirtScale = Math.max(0, v);
    if (mounds) mounds.mesh.visible = skirtScale > 0.01;
    lastX = NaN;
  }

  const minUp = Math.cos(o.maxSlope * Math.PI / 180);
  const tileCells = Math.max(4, Math.round(35 / o.spacing)), tileWorld = tileCells * o.spacing;
  const tileCache = new Map(), MAX_TILES = 360;
  // Stride 12 floats: x, y, z, nx, ny, nz, yaw, baseSize, tallFactor, v, moundTurn, 0
  const STRIDE = 11, tmpN = [0, 1, 0], tmpM = { nx: 0, ny: 1, nz: 0, slip: 0, ripple: 0 };

  function buildTile(tx, tz) {
    const arr = [];
    const cover = Math.min(0.95, o.cover * Math.max(0.5, Math.min(2, o.amount)));
    const gx0 = tx * tileCells, gz0 = tz * tileCells;
    let minY = Infinity, maxY = -Infinity;
    for (let pass = 0; pass < Math.ceil(o.amount); pass++) {
      const share = Math.min(1, o.amount - pass), ps = o.seed + pass * 1009;
      for (let dj = 0; dj < tileCells; dj++) for (let di = 0; di < tileCells; di++) {
        const gx = gx0 + di, gz = gz0 + dj;
        const pv = patch((gx * o.spacing) / o.patchSize, (gz * o.spacing) / o.patchSize, o.seed);
        const x = (gx + hash(gx, gz, ps + 1) - 0.5) * o.spacing, z = (gz + hash(gx, gz, ps + 2) - 0.5) * o.spacing;
        const sd = terrain.sandDepthAt ? terrain.sandDepthAt(x, z) : 1, fringe = sd !== null && sd > 0.03 && sd < 0.7;
        if (pv > cover) { if (!fringe || hash(gx, gz, ps) > o.density * share * o.fringe) continue; }
        else if (hash(gx, gz, ps) > o.density * share * (0.25 + 0.75 * Math.min(1, (cover - pv) / 0.12))) continue;
        if (sd !== null && sd <= 0.03 && hash(gx, gz, ps + 14) > 0.25) continue;
        const y = terrain.heightAt(x, z);
        if (y === null) continue;
        const n = terrain.normalAt(x, z, tmpN), mk = terrain.maskAt(x, z, tmpM);
        if (n[1] < minUp || !mk || mk.slip > 0.2) continue;
        const r = hash(gx, gz, ps + 3), baseSize = 0.35 + r * r * 1.7;
        const v = Math.min(VARIANTS - 1, (hash(gx, gz, ps + 6) * VARIANTS) | 0);
        const yawA = hash(gx, gz, ps + 4) * Math.PI * 2, tallF = 0.7 + hash(gx, gz, ps + 5) * 0.7;
        const mt = (hash(gx, gz, ps + 13) - 0.5) * 0.5;
        arr.push(x, y, z, n[0], n[1], n[2], yawA, baseSize, tallF, v, mt);
        if (y < minY) minY = y;
        if (y + 2 > maxY) maxY = y + 2;
      }
    }
    const cx = (tx + 0.5) * tileWorld, cz = (tz + 0.5) * tileWorld;
    const cy = Number.isFinite(minY) ? (minY + maxY) * 0.5 : 0;
    const rad = Math.hypot(tileWorld * 0.72, Number.isFinite(minY) ? (maxY - minY) * 0.5 + 3 : 3);
    const tile = { data: new Float32Array(arr), sphere: new THREE.Sphere(new THREE.Vector3(cx, cy, cz), rad) };
    tileCache.set(tx + ',' + tz, tile);
    if (tileCache.size > MAX_TILES) tileCache.delete(tileCache.keys().next().value);
    return tile;
  }

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0), nrm = new THREE.Vector3(), yaw = new THREE.Quaternion();
  const frustum = new THREE.Frustum(), pvMat = new THREE.Matrix4(), camDir = new THREE.Vector3(), lastDir = new THREE.Vector3(0, 0, 0);
  const testSphere = new THREE.Sphere();
  let lastX = NaN, lastZ = NaN, lastFov = NaN, total = 0, pendingTiles = false;
  const REF_TAN = Math.tan(THREE.MathUtils.degToRad(32.5));

  function update(camera) {
    camera.getWorldDirection(camDir);
    const fovScale = Math.max(0.12, Math.min(1.5, Math.tan(THREE.MathUtils.degToRad((camera.fov || 65) * 0.5)) / REF_TAN));
    const moved = Math.hypot(camera.position.x - lastX, camera.position.z - lastZ);
    const turned = camDir.dot(lastDir) < 0.992 || Math.abs(fovScale - lastFov) > 0.02;
    if (!pendingTiles && moved < 2.5 && !turned) return;
    const cold = tileCache.size === 0 || Number.isNaN(lastX) || moved > o.radius * 0.6;
    lastX = camera.position.x; lastZ = camera.position.z; lastDir.copy(camDir); lastFov = fovScale;

    pvMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pvMat);

    const camX = camera.position.x, camZ = camera.position.z, rMax = o.radius;
    const tx0 = Math.floor((camX - rMax) / tileWorld), tx1 = Math.floor((camX + rMax) / tileWorld);
    const tz0 = Math.floor((camZ - rMax) / tileWorld), tz1 = Math.floor((camZ + rMax) / tileWorld);
    const cnts = Array.from({ length: 4 }, () => new Array(VARIANTS).fill(0));
    let built = 0; const maxBuild = cold ? 1e9 : 6; pendingTiles = false;
    mounds?.begin();
    const rFade0 = rMax * 0.55, rFadeInv = 1 / (rMax * 0.4);

    for (let tz = tz0; tz <= tz1; tz++) for (let tx = tx0; tx <= tx1; tx++) {
      const tileDist = Math.hypot((tx + 0.5) * tileWorld - camX, (tz + 0.5) * tileWorld - camZ);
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
      if (tileDist > 36) {
        testSphere.copy(tile.sphere); testSphere.radius += 14;
        if (!frustum.intersectsSphere(testSphere)) continue;
      }
      for (let k = 0; k < d.length; k += STRIDE) {
        const x = d[k], y = d[k + 1], z = d[k + 2];
        const dist = Math.hypot(x - camX, z - camZ);
        if (dist > rMax) continue;
        const fade = 1 - Math.min(1, Math.max(0, (dist - rFade0) * rFadeInv));
        if (fade < 0.08) continue;
        const size = d[k + 7] * fade, tall = size * d[k + 8], v = d[k + 9];
        const effDist = dist * fovScale;
        const bucket = effDist < 18 ? 0 : (effDist < 58 ? (shEnabled && dist < curShadowDist ? 1 : 2) : 3);
        const m = lodM[bucket][v];
        if (cnts[bucket][v] >= m.instanceMatrix.count) continue;
        nrm.set(d[k + 3] * 0.5, 1, d[k + 5] * 0.5).normalize();
        q.setFromUnitVectors(up, nrm).multiply(yaw.setFromAxisAngle(up, d[k + 6]));
        m.setMatrixAt(cnts[bucket][v]++, m4.compose(p.set(x, y - 0.02, z), q, s.set(size, tall, size)));
        if (mounds && skirtScale > 0.01 && size > 0.85 && dist < 45) { const mr = size * 0.32 * skirtScale; tmpN[0] = d[k + 3]; tmpN[1] = d[k + 4]; tmpN[2] = d[k + 5]; mounds.add(x + mounds.wind[0] * mr * 0.3, z + mounds.wind[1] * mr * 0.3, mr, d[k + 10], tmpN); }
      }
    }

    total = 0;
    for (let b = 0; b < 4; b++) for (let v = 0; v < VARIANTS; v++) {
      const m = lodM[b][v], n = cnts[b][v]; m.count = n; m.visible = n > 0; total += n;
      if (n > 0) { m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, n * 16); m.instanceMatrix.needsUpdate = true; }
    }
    mounds?.end();
  }

  return {
    mesh: group, update, setShadowQuality, setSandSkirts,
    get count() { return total; },
    setSun(dir) { uSun.value.copy(dir).normalize(); },
    refresh() { tileCache.clear(); lastX = NaN; },
    setWind(v) { uWind.value = v; },
    setAmount(a) { o.amount = Math.max(0, a); tileCache.clear(); lastX = NaN; },
    dispose() { geos.forEach((g) => g.dispose()); meshes.forEach((m) => m.dispose()); mat.dispose(); mounds?.dispose(); },
  };
}
