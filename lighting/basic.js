// Lighting kit "basic": plain three.js sun + hemisphere fill + fog. No dependencies beyond three.
// Implements the lighting contract in lighting/README.md; it is the fallback when no other kit is installed.
import * as THREE from 'three/webgpu';
import { steadyShadow } from './shadow-filter.js';

const SKY = 0xdcc29e;
const SHADOW_HALF = 90; // metres covered by the sun shadow map around the target
const SUN_DIST = 180;

export async function createRenderer(options = {}) {
  const renderer = new THREE.WebGPURenderer({ antialias: true, ...options });
  await renderer.init();
  renderer.shadowMap.enabled = true;
  return renderer;
}

export function createLighting({ renderer, scene, camera, options = {} }) {
  const prev = {
    background: scene.background, fog: scene.fog,
    toneMapping: renderer.toneMapping, exposure: renderer.toneMappingExposure,
  };
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  scene.background = new THREE.Color(SKY);
  scene.fog = new THREE.FogExp2(SKY, 0.0014);

  const sun = new THREE.DirectionalLight(0xfff1dc, 2.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  // Small biases: the terrain does not cast into the map, so nothing needs a large one, and a large one
  // detaches each object's shadow from its foot.
  sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.012;
  if (options.steadyShadows !== false) steadyShadow(sun, 3); // no per-pixel noise on shadow edges (shadow-filter.js)
  const sc = sun.shadow.camera;
  sc.near = 10; sc.far = 450;
  sc.left = -SHADOW_HALF; sc.right = SHADOW_HALF; sc.top = SHADOW_HALF; sc.bottom = -SHADOW_HALF;
  const fill = new THREE.HemisphereLight(0xaad0f5, 0x9b724a, 0.85);
  scene.add(sun, sun.target, fill);

  const sunDirection = new THREE.Vector3();
  const sunColor = new THREE.Color().copy(sun.color).multiplyScalar(sun.intensity);
  const centre = new THREE.Vector3();
  let hour = 16, rate = 0;

  // Simple arc: sunrise 6, sunset 18, rising in -X/+Z and setting in +X/-Z, tilted off the vertical.
  function setHour(h) {
    hour = ((h % 24) + 24) % 24;
    const a = Math.min(0.98, Math.max(0.02, (hour - 6) / 12)) * Math.PI;
    const along = -Math.cos(a);
    sunDirection.set(along * 0.827 + 0.17, Math.sin(a) * 0.9, along * -0.561 + 0.25).normalize();
  }
  setHour(options.hour ?? 16);

  return {
    name: 'basic',
    sunDirection,
    sunColor,
    get hour() { return hour; },
    setHour,
    /** Runs the day by itself: minutes of real time for 24 hours, 0 to stop. */
    setDayMinutes(m) { rate = m > 0 ? 24 / (m * 60) : 0; },
    update(dt, target) {
      if (rate) setHour(hour + dt * rate);
      centre.copy(target ?? camera.position);
      sun.position.copy(centre).addScaledVector(sunDirection, SUN_DIST);
      sun.target.position.copy(centre);
    },
    render() { renderer.render(scene, camera); },
    dispose() {
      scene.remove(sun, sun.target, fill);
      sun.dispose(); fill.dispose();
      scene.background = prev.background; scene.fog = prev.fog;
      renderer.toneMapping = prev.toneMapping; renderer.toneMappingExposure = prev.exposure;
    },
  };
}
