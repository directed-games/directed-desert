// Lighting kit "basic": plain three.js sun/moon + hemisphere fill + fog + night starfield. No dependencies
// beyond three. Implements the lighting contract in lighting/README.md; fallback when no other kit is installed.
import * as THREE from 'three/webgpu';
import { steadyShadow } from './shadow-filter.js';

const SKY_DAY = new THREE.Color(0xdcc29e);
const SKY_DUSK = new THREE.Color(0xb87c5a);
const SKY_NIGHT = new THREE.Color(0x0c1222);
const SUN_DAY = new THREE.Color(0xfff1dc);
const SUN_LOW = new THREE.Color(0xffa968);
const MOON_COL = new THREE.Color(0x8aa8f0);
const MOON_DIR = new THREE.Vector3(-0.42, 0.58, -0.7).normalize();
const FILL_SKY_DAY = new THREE.Color(0xaad0f5);
const FILL_SKY_NIGHT = new THREE.Color(0x28385c);
const FILL_GND_DAY = new THREE.Color(0x9b724a);
const FILL_GND_NIGHT = new THREE.Color(0x161412);
const SUN_DIST = 220;

const SHADOW_QUALITIES = ['off', 'low', 'mid', 'high', 'super', 'super-duper'];
const SHADOW_PRESETS = {
  off: {
    sunShadows: false, map: 1024, half: 70, farShadowFrom: 0,
    rocks: { enabled: false, maxDist: 0, minSize: 99 },
    bushes: { enabled: false, maxDist: 0, lod0Leaves: false },
    trees: { enabled: false, maxDist: 0, lod0Leaves: false, farShadowFrom: 0 },
    grass: { enabled: false, maxDist: 0 },
  },
  low: {
    sunShadows: true, map: 1024, half: 70, farShadowFrom: 80,
    rocks: { enabled: true, maxDist: 45, minSize: 0.22 },
    bushes: { enabled: true, maxDist: 40, lod0Leaves: false },
    trees: { enabled: true, maxDist: 75, lod0Leaves: false, farShadowFrom: 80 },
    grass: { enabled: false, maxDist: 0 },
  },
  mid: {
    sunShadows: true, map: 2048, half: 95, farShadowFrom: 100,
    rocks: { enabled: true, maxDist: 70, minSize: 0.12 },
    bushes: { enabled: true, maxDist: 65, lod0Leaves: false },
    trees: { enabled: true, maxDist: 100, lod0Leaves: true, farShadowFrom: 100 },
    grass: { enabled: true, maxDist: 30 },
  },
  high: {
    sunShadows: true, map: 2048, half: 120, farShadowFrom: 125,
    rocks: { enabled: true, maxDist: 90, minSize: 0.07 },
    bushes: { enabled: true, maxDist: 85, lod0Leaves: true },
    trees: { enabled: true, maxDist: 125, lod0Leaves: true, farShadowFrom: 125 },
    grass: { enabled: true, maxDist: 45 },
  },
  super: {
    sunShadows: true, map: 4096, half: 150, farShadowFrom: 155,
    rocks: { enabled: true, maxDist: 115, minSize: 0 },
    bushes: { enabled: true, maxDist: 110, lod0Leaves: true },
    trees: { enabled: true, maxDist: 155, lod0Leaves: true, farShadowFrom: 155 },
    grass: { enabled: true, maxDist: 65 },
  },
  'super-duper': {
    sunShadows: true, map: 4096, half: 170, farShadowFrom: 175,
    rocks: { enabled: true, maxDist: 130, minSize: 0 },
    bushes: { enabled: true, maxDist: 125, lod0Leaves: true },
    trees: { enabled: true, maxDist: 175, lod0Leaves: true, farShadowFrom: 175 },
    grass: { enabled: true, maxDist: 80 },
  },
};

function resolveShadowQuality(q) {
  if (typeof q === 'number' && Number.isFinite(q)) return SHADOW_QUALITIES[Math.max(0, Math.min(SHADOW_QUALITIES.length - 1, Math.round(q)))];
  if (typeof q === 'string') {
    const k = q.trim().toLowerCase().replace(/[\s_]+/g, '-');
    if (k in SHADOW_PRESETS) return k;
    const n = Number(k);
    if (Number.isFinite(n) && k !== '') return SHADOW_QUALITIES[Math.max(0, Math.min(SHADOW_QUALITIES.length - 1, Math.round(n)))];
  }
  return 'super';
}

const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function buildStars(count = 2400) {
  const pos = new Float32Array(count * 3), col = new Float32Array(count * 3);
  let s = 1337;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < count; i++) {
    const az = rnd() * Math.PI * 2, el = Math.asin(0.03 + rnd() * 0.97);
    const ce = Math.cos(el);
    pos[i * 3] = Math.cos(az) * ce; pos[i * 3 + 1] = Math.sin(el); pos[i * 3 + 2] = Math.sin(az) * ce;
    const b = 0.35 + (rnd() ** 3) * 0.65, tint = rnd();
    col[i * 3] = b * (0.85 + 0.15 * tint); col[i * 3 + 1] = b * (0.88 + 0.1 * tint); col[i * 3 + 2] = b;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.PointsMaterial({ size: 2.2, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, fog: false });
  const pts = new THREE.Points(g, m);
  pts.name = 'basic-stars';
  pts.frustumCulled = false;
  pts.renderOrder = -1;
  return pts;
}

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
  const shadowQuality = resolveShadowQuality(options.shadowQuality);
  const shadowPreset = SHADOW_PRESETS[shadowQuality];

  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const skyCol = SKY_DAY.clone();
  scene.background = skyCol;
  scene.fog = new THREE.FogExp2(skyCol.getHex(), 0.0014);

  const sun = new THREE.DirectionalLight(0xfff1dc, 2.8);
  sun.castShadow = shadowPreset.sunShadows;
  sun.shadow.mapSize.set(shadowPreset.map, shadowPreset.map);
  // Small biases: the terrain does not cast into the map, so nothing needs a large one, and a large one
  // detaches each object's shadow from its foot.
  sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.012;
  if (options.steadyShadows !== false) steadyShadow(sun, 3); // no per-pixel noise on shadow edges (shadow-filter.js)
  const sc = sun.shadow.camera;
  sc.near = 10; sc.far = 520;
  sc.left = -shadowPreset.half; sc.right = shadowPreset.half; sc.top = shadowPreset.half; sc.bottom = -shadowPreset.half;
  const fill = new THREE.HemisphereLight(0xaad0f5, 0x9b724a, 0.85);
  const stars = buildStars();
  scene.add(sun, sun.target, fill, stars);

  const sunDirection = new THREE.Vector3();
  const sunColor = new THREE.Color();
  const centre = new THREE.Vector3();
  let hour = 16, rate = 0, isNight = false, dark = 0;

  // Simple arc: sunrise 6, sunset 18, rising in -X/+Z and setting in +X/-Z; sun fades to 0 before 18:18 / 05:42
  // so switching the single DirectionalLight to MOON_DIR happens at zero intensity (no 1-frame shadow jump),
  // while hemisphere twilight fill bridges the brief dusk/dawn crossover.
  function setHour(h) {
    hour = ((h % 24) + 24) % 24;
    dark = hour < 12 ? 1 - sm(4.9, 6.1, hour) : sm(17.7, 19.0, hour);
    const tw = hour < 12 ? sm(4.7, 5.7, hour) * (1 - sm(5.9, 6.9, hour)) : sm(17.1, 18.2, hour) * (1 - sm(18.4, 19.4, hour));
    isNight = hour < 5.7 || hour >= 18.3;
    if (isNight) {
      sunDirection.copy(MOON_DIR);
      sun.color.copy(MOON_COL);
      const moonFade = hour < 12 ? 1 - sm(5.15, 5.7, hour) : sm(18.3, 18.85, hour);
      sun.intensity = 1.1 * moonFade;
    } else {
      const a = Math.min(0.98, Math.max(0.02, (hour - 6) / 12)) * Math.PI;
      const along = -Math.cos(a), elev = Math.sin(a);
      sunDirection.set(along * 0.827 + 0.17, elev * 0.9, along * -0.561 + 0.25).normalize();
      sun.color.copy(SUN_DAY).lerp(SUN_LOW, 1 - sm(0.05, 0.35, sunDirection.y));
      const sunFade = hour < 12 ? sm(5.7, 6.25, hour) : 1 - sm(17.75, 18.3, hour);
      sun.intensity = (0.7 + 2.1 * sm(0.02, 0.28, sunDirection.y)) * sunFade;
    }
    sunColor.copy(sun.color).multiplyScalar(sun.intensity);
    skyCol.copy(SKY_DAY).lerp(SKY_DUSK, tw * 0.85).lerp(SKY_NIGHT, dark);
    scene.fog.color.copy(skyCol);
    fill.color.copy(FILL_SKY_DAY).lerp(FILL_SKY_NIGHT, dark);
    fill.groundColor.copy(FILL_GND_DAY).lerp(FILL_GND_NIGHT, dark);
    fill.intensity = 0.85 * (1 - 0.62 * dark) + 0.45 * tw;
    stars.material.opacity = dark * dark;
    stars.visible = dark > 0.02;
  }
  setHour(options.hour ?? 16);

  return {
    name: 'basic',
    shadowQuality,
    shadowPreset,
    sunDirection,
    sunColor,
    get hour() { return hour; },
    get night() { return isNight; },
    get dark() { return dark; },
    setHour,
    /** Runs the day by itself: minutes of real time for 24 hours, 0 to stop. */
    setDayMinutes(m) { rate = m > 0 ? 24 / (m * 60) : 0; },
    update(dt, target) {
      if (rate) setHour(hour + dt * rate);
      centre.copy(target ?? camera.position);
      sun.position.copy(centre).addScaledVector(sunDirection, SUN_DIST);
      sun.target.position.copy(centre);
      if (stars.visible) {
        stars.position.copy(camera.position);
        stars.scale.setScalar((camera.far || 14000) * 0.88);
      }
    },
    render() { renderer.render(scene, camera); },
    dispose() {
      scene.remove(sun, sun.target, fill, stars);
      sun.dispose(); fill.dispose();
      stars.geometry.dispose(); stars.material.dispose();
      scene.background = prev.background; scene.fog = prev.fog;
      renderer.toneMapping = prev.toneMapping; renderer.toneMappingExposure = prev.exposure;
    },
  };
}
