// Footprints for a dune terrain: a ring buffer of small decals laid on the sand. Optional add-on to
// dunes-three.js. Each print is drawn as the shaded pit of a shallow dimple: a soft dark sole and heel.
// They are flat decals, so they read at walking distance, not under a macro lens.
import * as THREE from 'three/webgpu';
import { Fn, uv, vec2, float, length, smoothstep, vec3, attribute, uniform } from 'three/tsl';

// terrain: the object returned by createDuneTerrain (heightAt and normalAt are used).
// options: max (prints kept, default 400), length / width (m, default 0.27 / 0.11), stride (m between prints,
// default 0.72), gait (m each foot sits off the centre line, default 0.11), darkness (0..1, default 0.4),
// life (seconds a walked print lasts before the sand closes over it, default 3; 0 keeps them),
// minSand (m: no prints where the sand is thinner than this, i.e. on the hard floor; default 0.03).
export function createFootprints({ terrain, options = {} }) {
  const o = { max: 400, length: 0.27, width: 0.11, stride: 0.72, gait: 0.11, darkness: 0.4, life: 3, minSand: 0.03, ...options };
  const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2); // lies in XZ, +Y up; uv.y runs heel to toe
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  // Sole and heel as two overlapping soft ovals; only the shaded pit is drawn (a dark, warm multiply-like tint).
  const pit = Fn(() => {
    // The plane's uv.y runs toe to heel once it is laid flat, so flip it: prints used to point backwards.
    const p0 = uv().sub(0.5).mul(2.0), p = vec2(p0.x, p0.y.negate());
    const sole = length(vec2(p.x.mul(1.15), p.y.sub(0.18).mul(1.5)));
    const heel = length(vec2(p.x.mul(1.5), p.y.add(0.55).mul(2.4)));
    return float(1.0).sub(smoothstep(0.45, 1.0, sole)).max(float(1.0).sub(smoothstep(0.45, 1.0, heel)));
  });
  // Black, so a print can only darken what is under it. The old warm brown was a fixed colour, brighter than
  // moonlit sand, and the prints glowed at night.
  mat.colorNode = vec3(0.0);
  // Each print remembers when it was made and fades out over the last 40% of its life. Trails laid with
  // trail() are born far in the future and so never fade.
  const uNow = uniform(0), t0 = performance.now() / 1000;
  const born = new THREE.InstancedBufferAttribute(new Float32Array(o.max), 1);
  geo.setAttribute('born', born);
  mat.opacityNode = pit().mul(o.darkness).mul(o.life > 0 ? float(1.0).sub(smoothstep(o.life * 0.6, o.life, uNow.sub(attribute('born', 'float')))) : 1);
  const mesh = new THREE.InstancedMesh(geo, mat, o.max);
  mesh.name = 'dune-footprints';
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.renderOrder = 1;
  mesh.onBeforeRender = () => { uNow.value = performance.now() / 1000 - t0; };

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), yawQ = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0), n = new THREE.Vector3(), p = new THREE.Vector3(), s = new THREE.Vector3(o.width, 1, o.length);
  let next = 0, left = false, lastX = NaN, lastZ = NaN;

  // One print at (x, z) pointing along heading (radians, 0 = +Z, turning toward +X).
  function stamp(x, z, heading, keep = false) {
    const y = terrain.heightAt(x, z);
    if (y === null) return;
    // Feet leave no prints on the hard floor between the dunes.
    if (terrain.sandDepthAt && !(terrain.sandDepthAt(x, z) >= o.minSand)) return;
    born.setX(next, keep ? 1e9 : performance.now() / 1000 - t0); born.needsUpdate = true;
    const nn = terrain.normalAt(x, z);
    q.setFromUnitVectors(up, n.set(nn[0], nn[1], nn[2])).multiply(yawQ.setFromAxisAngle(up, heading));
    // No two prints alike: size and depth vary a little with every step.
    const k = 0.85 + ((Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1 + 1) % 1 * 0.3;
    mesh.setMatrixAt(next, m4.compose(p.set(x, y + 0.012, z), q, s.set(o.width * k, 1, o.length * (1.7 - k * 0.7))));
    next = (next + 1) % o.max;
    mesh.count = Math.min(o.max, mesh.count + 1);
    mesh.instanceMatrix.needsUpdate = true;
  }

  return {
    mesh, stamp,
    /** Call with the walker's position each frame: lays alternating left and right prints every stride. */
    walk(x, z) {
      if (Number.isNaN(lastX)) { lastX = x; lastZ = z; return; }
      const dx = x - lastX, dz = z - lastZ, d = Math.hypot(dx, dz);
      if (d < o.stride) return;
      const h = Math.atan2(dx, dz), side = left ? 1 : -1;
      stamp(x + Math.cos(h) * o.gait * side, z - Math.sin(h) * o.gait * side, h);
      left = !left; lastX = x; lastZ = z;
    },
    /** Lays a whole trail through the given [x, z] waypoints (straight legs with a slight natural wander). */
    trail(points) {
      for (let i = 1; i < points.length; i++) {
        const [ax, az] = points[i - 1], [bx, bz] = points[i], len = Math.hypot(bx - ax, bz - az), h = Math.atan2(bx - ax, bz - az);
        // Uneven strides, a drifting line and the odd shuffle: a real trail is never metronomic.
        for (let t = 0, k = 0; t < len; k++) {
          const r1 = Math.abs(Math.sin(k * 127.1 + i * 311.7) * 43758.5453) % 1, r2 = Math.abs(Math.sin(k * 269.5 + i * 183.3) * 43758.5453) % 1;
          const w = Math.sin(t * 0.21 + i) * 0.3 + Math.sin(t * 0.07 + i * 2.0) * 0.5, side = (k & 1 ? 1 : -1) * o.gait * (0.6 + r1 * 0.9) + w;
          stamp(ax + (bx - ax) * (t / len) + Math.cos(h) * side, az + (bz - az) * (t / len) - Math.sin(h) * side, h + (r2 - 0.5) * 0.5, true);
          t += o.stride * (0.7 + r1 * 0.7) * (r2 > 0.9 ? 0.35 : 1);
        }
      }
    },
    clear() { mesh.count = 0; next = 0; lastX = NaN; },
    dispose() { geo.dispose(); mat.dispose(); mesh.dispose(); },
  };
}
