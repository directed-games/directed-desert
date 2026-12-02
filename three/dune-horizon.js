// A distant escarpment for a dune terrain: the hazy line of plateau and mesa that closes most real desert
// horizons (the hamada beyond an erg). Optional add-on to dunes-three.js. It is a strip of geometry on a ring
// far from the camera whose top edge is a seeded skyline; it follows the camera in x/z so it never gets
// closer, and it takes the scene's fog, so the air between does the colouring.
import * as THREE from 'three/webgpu';

function hash1(i, s) {
  let h = (Math.imul(i, 374761393) ^ Math.imul(s, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// Periodic 1-D value noise over `n` lattice points around the ring.
function ring(a, n, s) {
  const x = a * n, i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
  return hash1(((i % n) + n) % n, s) * (1 - u) + hash1((((i + 1) % n) + n) % n, s) * u;
}

// options: radius (m, default 11000), height (m of the tallest plateau, default 420), arc (0..1 share of the
// horizon that has high ground, default 0.55), seed, color (rock colour before fog), segments (default 720).
export function createDuneHorizon({ options = {} } = {}) {
  const o = { radius: 11000, height: 420, arc: 0.55, seed: 5, color: 0x6b5a52, segments: 720, ...options };
  const pos = [], idx = [];
  for (let k = 0; k <= o.segments; k++) {
    const a = (k % o.segments) / o.segments, th = a * Math.PI * 2;
    // Where there is high ground at all, then a stepped profile: broad plateaus with notches and a few buttes.
    const present = Math.min(1, Math.max(0, (ring(a, 5, o.seed) - (1 - o.arc)) / 0.12));
    const broad = ring(a, 9, o.seed + 1), mid = ring(a, 37, o.seed + 2), fine = ring(a, 160, o.seed + 3);
    const plateau = Math.min(1, Math.max(0, (broad - 0.25) * 2.2));
    const stepped = Math.round((0.45 + 0.4 * plateau + 0.15 * mid) * 5) / 5;         // mesa-top levels
    const h = o.height * present * (0.82 * stepped + 0.12 * mid + 0.06 * fine);
    const x = Math.cos(th) * o.radius, z = Math.sin(th) * o.radius;
    pos.push(x, -o.height * 0.5, z, x, h, z);
    if (k < o.segments) { const b = k * 2; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  const mat = new THREE.MeshBasicNodeMaterial({ color: o.color, side: THREE.DoubleSide, fog: true });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'dune-horizon';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return {
    mesh,
    /** Keeps the escarpment at its distance: call once per frame. baseY is the ground level it rises from. */
    update(camera, baseY = 0) { mesh.position.set(camera.position.x, baseY, camera.position.z); },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
