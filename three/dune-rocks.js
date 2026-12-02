// Rocks for a dune terrain: 3-tier LOD instanced stones scattered around the camera on the bare floor between
// the dunes with cached spatial tiles, frustum culling, pebble shadow culling, and single-pass dune shadows.
// Placement is a pure function of world position and seed. No assets: shapes are built in code.
import * as THREE from 'three/webgpu';
import {
  Fn, vec3, float, mix, positionLocal, positionWorld, positionView, normalLocal, texture, abs, pow, smoothstep, uniform,
  sin, varying, dFdx, dFdy, dot, cross, sign, clamp, normalize, transformNormalToView,
} from 'three/tsl';

function hash(x, z, s) {
  let h = (Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(s, 2147483647)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function hash3(x, y, z, s) { return hash(x + Math.imul(y, 57), z + Math.imul(y, 131), s); }
function noise3(x, y, z, s) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const L = (a, b, t) => a + (b - a) * t, H = (i, j, k) => hash3(xi + i, yi + j, zi + k, s);
  return L(L(L(H(0, 0, 0), H(1, 0, 0), u), L(H(0, 1, 0), H(1, 1, 0), u), v), L(L(H(0, 0, 1), H(1, 0, 1), u), L(H(0, 1, 1), H(1, 1, 1), u), v), w) * 2 - 1;
}
function patch(x, z, s) {
  const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(xi, zi, s), b = hash(xi + 1, zi, s), c = hash(xi, zi + 1, s), d = hash(xi + 1, zi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// Welded icosphere deformed by 4 noise octaves and 3 soft joint planes.
// detail 3 = 1280 tris (hero boulders, 16x lighter than detail 5's 20480), detail 2 = 320 tris, detail 1 = 80 tris.
function buildRock(seed, detail) {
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
    for (const p of planes) { const along = dir.dot(p.n); if (along > 0) { const c = p.d / along, k = 0.05, h = Math.max(0, Math.min(1, 0.5 + (c - r) / (2 * k))); r = c + (r - c) * h - k * h * (1 - h); } }
    v.copy(dir).multiplyScalar(r);
    pos.setXYZ(i, v.x * stretch, v.y * squash, v.z);
  }
  g.computeVertexNormals();
  return g;
}

const VARIANTS = 5;

export function createDuneRocks({ terrain, options = {} }) {
  const o = { amount: 1, radius: 140, spacing: 1.6, density: 0.5, cover: 0.45, maxSand: 0.12, seed: 1, max: 12000, color: 0x9a8672, albedo: null, mounds: true, sandFoot: 1, foot: 0.5, lod: 0.03, ...options };
  const uColor = uniform(new THREE.Color(o.color));

  const makeMat = (triplanar) => {
    const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
    mat.colorNode = Fn(() => {
      const upness = smoothstep(-0.2, 0.9, normalLocal.y);
      let base = vec3(uColor);
      if (o.albedo) {
        const p = positionLocal.mul(1.1);
        let samp;
        if (triplanar) {
          const w = pow(abs(normalLocal), vec3(4.0)), ws = w.x.add(w.y).add(w.z);
          samp = texture(o.albedo, p.zy).rgb.mul(w.x).add(texture(o.albedo, p.xz).rgb.mul(w.y)).add(texture(o.albedo, p.xy).rgb.mul(w.z)).div(ws);
        } else {
          // Single-tap projection for distant/small pebbles (3x fewer rock texture fetches).
          samp = texture(o.albedo, p.xz.add(p.y.mul(0.5))).rgb;
        }
        base = samp.mul(vec3(uColor)).mul(2.6);
      }
      const sand = terrain.colors?.sand ? vec3(terrain.colors.sand) : vec3(0.79, 0.62, 0.42);
      const wob = sin(positionLocal.x.mul(9.0).add(positionLocal.z.mul(6.0))).mul(sin(positionLocal.z.mul(11.0).sub(positionLocal.x.mul(4.0)))).mul(0.05);
      const foot = float(1.0).sub(smoothstep(-0.07, 0.07, positionLocal.y.add(wob))).mul(0.8).add(smoothstep(0.8, 1.0, normalLocal.y).mul(0.18));
      return mix(base.mul(mix(float(0.62), float(1.08), upness)), sand, foot.mul(o.sandFoot));
    })();
    // Close-up view-space micro-bump from the rock scan replaces detail-5's 20,480 tris with 1,280 tris.
    if (triplanar && o.albedo) {
      mat.normalNode = Fn(() => {
        const N = normalize(transformNormalToView(normalLocal));
        const p = positionLocal.mul(1.1);
        const w = pow(abs(normalLocal), vec3(4.0)), ws = w.x.add(w.y).add(w.z);
        const samp = texture(o.albedo, p.zy).rgb.mul(w.x).add(texture(o.albedo, p.xz).rgb.mul(w.y)).add(texture(o.albedo, p.xy).rgb.mul(w.z)).div(ws);
        const h = dot(samp, vec3(0.3, 0.59, 0.11));
        const dpx = dFdx(positionView), dpy = dFdy(positionView);
        const r1 = cross(dpy, N), r2 = cross(N, dpx);
        const det = dot(dpx, r1);
        const grad = r1.mul(dFdx(h)).add(r2.mul(dFdy(h))).mul(sign(det)).div(abs(det).max(1e-5));
        return normalize(N.sub(clamp(grad.mul(0.06), -0.45, 0.45)));
      })();
    }
    if (terrain.shadowNode && terrain.applyDuneShadow) terrain.applyDuneShadow(mat, varying(terrain.shadowNode(positionWorld)));
    return mat;
  };
  const matNear = makeMat(true), matFar = makeMat(false);

  const group = new THREE.Group();
  group.name = 'dune-rocks';
  const geos = [], allMeshes = [];
  // 4 buckets per variant:
  //   0: LOD0 detail=3 (1280 tris, near/large, castShadow=true, triplanar+bump)
  //   1: LOD1 detail=2 (320 tris, medium near rocks size>=0.14 & dist<85, castShadow=true, 1-tap)
  //   2: LOD1 detail=2 (320 tris, far/small no-shadow, castShadow=false, 1-tap)
  //   3: LOD2 detail=1 (80 tris, tiny pebbles & distant stones, castShadow=false, 1-tap)
  const buckets = [[], [], [], []];
  const mkM = (g, mat, cap, cast) => {
    const m = new THREE.InstancedMesh(g, mat, cap);
    m.castShadow = cast; m.receiveShadow = true; m.frustumCulled = false; m.count = 0;
    group.add(m); allMeshes.push(m); return m;
  };
  for (let v = 0; v < VARIANTS; v++) {
    const sd = o.seed * 53 + v * 811;
    const g0 = buildRock(sd, 3), g1 = buildRock(sd, 2), g2 = buildRock(sd, 1);
    geos.push(g0, g1, g2);
    buckets[0].push(mkM(g0, matNear, Math.min(o.max, 600), true));
    buckets[1].push(mkM(g1, matFar, Math.min(o.max, 3000), true));
    buckets[2].push(mkM(g1, matFar, o.max, false));
    buckets[3].push(mkM(g2, matFar, o.max, false));
  }

  const mounds = o.mounds && terrain.sandMounds ? terrain.sandMounds(4000, 0.13) : null;
  if (mounds) group.add(mounds.mesh);

  const tileCells = Math.max(8, Math.round(32 / o.spacing)), tileWorld = tileCells * o.spacing;
  const tileCache = new Map(), MAX_TILES = 360;
  // Stride 10 floats: x, y, z, rx, ry, rz, size, v, moundR, moundTurn
  const STRIDE = 10;

  function buildTile(tx, tz) {
    const arr = [];
    const cover = Math.min(0.95, o.cover * Math.max(0.5, Math.min(2, o.amount)));
    const gx0 = tx * tileCells, gz0 = tz * tileCells;
    let minY = Infinity, maxY = -Infinity;
    for (let pass = 0; pass < Math.ceil(o.amount); pass++) {
      const share = Math.min(1, o.amount - pass), ps = o.seed + pass * 1009;
      for (let dj = 0; dj < tileCells; dj++) for (let di = 0; di < tileCells; di++) {
        const gx = gx0 + di, gz = gz0 + dj;
        const x = (gx + hash(gx, gz, ps + 1) - 0.5) * o.spacing, z = (gz + hash(gx, gz, ps + 2) - 0.5) * o.spacing;
        const sand = terrain.sandDepthAt ? terrain.sandDepthAt(x, z) : 0;
        if (sand === null || sand > o.maxSand) continue;
        const pv = patch((gx * o.spacing) / 38, (gz * o.spacing) / 38, o.seed + 11);
        if (pv > cover) {
          if (!terrain.sandDepthAt || hash(gx, gz, ps) > o.density * share * o.foot) continue;
          const D = 5, deep = (dx, dz) => (terrain.sandDepthAt(x + dx, z + dz) ?? 0) > 0.4;
          if (!(deep(D, 0) || deep(-D, 0) || deep(0, D) || deep(0, -D))) continue;
        } else if (hash(gx, gz, ps) > o.density * share * Math.min(1, (cover - pv) / 0.15 + 0.12)) continue;
        const y = terrain.heightAt(x, z);
        if (y === null) continue;
        const r = hash(gx, gz, ps + 3), size = 0.05 + Math.pow(r, 9) * 1.4 + hash(gx, gz, ps + 7) * 0.1;
        const v = Math.min(VARIANTS - 1, (hash(gx, gz, ps + 6) * VARIANTS) | 0);
        const rx = (hash(gx, gz, ps + 8) - 0.5) * 0.5, ry = hash(gx, gz, ps + 4) * Math.PI * 2, rz = (hash(gx, gz, ps + 9) - 0.5) * 0.5;
        const sink = size * (0.1 + hash(gx, gz, ps + 5) * 0.12);
        const mr = size > 0.12 ? Math.min(size, 0.35 + size * 0.35) * (1.0 + hash(gx, gz, ps + 12) * 0.5) : 0;
        const mt = (hash(gx, gz, ps + 13) - 0.5) * 0.5;
        const ryPos = y + size * 0.18 - sink;
        arr.push(x, ryPos, z, rx, ry, rz, size, v, mr, mt);
        if (ryPos < minY) minY = ryPos;
        if (ryPos + size > maxY) maxY = ryPos + size;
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

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), e = new THREE.Euler();
  const frustum = new THREE.Frustum(), pvMat = new THREE.Matrix4(), camDir = new THREE.Vector3(), lastDir = new THREE.Vector3(0, 0, 0);
  const testSphere = new THREE.Sphere();
  let lastX = NaN, lastZ = NaN, total = 0, pendingTiles = false;

  function update(camera) {
    camera.getWorldDirection(camDir);
    const moved = Math.hypot(camera.position.x - lastX, camera.position.z - lastZ);
    const turned = camDir.dot(lastDir) < 0.992;
    if (!pendingTiles && moved < 2.5 && !turned) return;
    const cold = tileCache.size === 0 || Number.isNaN(lastX) || moved > o.radius * 0.6;
    lastX = camera.position.x; lastZ = camera.position.z; lastDir.copy(camDir);

    pvMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pvMat);

    const camX = camera.position.x, camZ = camera.position.z, rMax = o.radius;
    const tx0 = Math.floor((camX - rMax) / tileWorld), tx1 = Math.floor((camX + rMax) / tileWorld);
    const tz0 = Math.floor((camZ - rMax) / tileWorld), tz1 = Math.floor((camZ + rMax) / tileWorld);
    const cnts = Array.from({ length: 4 }, () => new Array(VARIANTS).fill(0));
    let built = 0; const maxBuild = cold ? 1e9 : 6; pendingTiles = false;
    mounds?.begin();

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
      if (tileDist > 34) {
        testSphere.copy(tile.sphere); testSphere.radius += 12;
        if (!frustum.intersectsSphere(testSphere)) continue;
      }
      for (let k = 0; k < d.length; k += STRIDE) {
        const x = d[k], y = d[k + 1], z = d[k + 2], size = d[k + 6];
        const dist = Math.hypot(x - camX, z - camZ);
        if (dist > rMax * Math.min(1, 0.25 + size * 1.6)) continue;
        const v = d[k + 7];
        // Hero detail=3 for large/close rocks; shadow-casting detail=2 for medium rocks < 85 m; no-shadow for tiny pebbles/far.
        let b;
        if (size > dist * o.lod) b = 0;
        else if (size >= 0.14 && dist < 85) b = 1;
        else if (size > dist * 0.008) b = 2;
        else b = 3;
        const m = buckets[b][v];
        if (cnts[b][v] >= m.instanceMatrix.count) continue;
        q.setFromEuler(e.set(d[k + 3], d[k + 4], d[k + 5]));
        m.setMatrixAt(cnts[b][v]++, m4.compose(p.set(x, y, z), q, s.setScalar(size)));
        if (mounds && d[k + 8] > 0 && dist < 90) mounds.add(x + mounds.wind[0] * d[k + 8] * 0.55, z + mounds.wind[1] * d[k + 8] * 0.55, d[k + 8], d[k + 9]);
      }
    }

    total = 0;
    for (let b = 0; b < 4; b++) for (let v = 0; v < VARIANTS; v++) {
      const m = buckets[b][v]; m.count = cnts[b][v]; total += cnts[b][v]; m.instanceMatrix.needsUpdate = true;
    }
    mounds?.end();
  }

  return {
    mesh: group, update,
    get count() { return total; },
    setColor(c) { uColor.value.set(c); },
    setAmount(a) { o.amount = Math.max(0, a); tileCache.clear(); lastX = NaN; },
    refresh() { tileCache.clear(); lastX = NaN; },
    dispose() { geos.forEach((g) => g.dispose()); allMeshes.forEach((m) => m.dispose()); matNear.dispose(); matFar.dispose(); mounds?.dispose(); },
  };
}
