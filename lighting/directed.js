// Lighting kit "directed": wraps directed-lighting (https://github.com/directed-games/directed-lighting)
// behind the lighting contract in lighting/README.md. Delete this file (and the dependency) to remove it.
import * as THREE from 'three/webgpu';
import {
  Fn, If, uv, vec2, vec3, vec4, float, length, pow, exp, mix, sin, sqrt, smoothstep, uniform, abs, step, normalize, time,
  screenUV, convertToTexture,
} from 'three/tsl';
import { createRenderer as createKitRenderer, createDirectedLighting, ATMOSPHERE } from 'directed-lighting';
import { steadyShadow } from './shadow-filter.js';

// Default look: clear desert air under the kit's physical sky, with no colour grade, so sand colours can be
// judged against reference photos. The kit's own defaults are hazy weather with heavy fog and clouds.
// Pass options.look = 'none' for the kit's bare defaults (stylized sky, hazy weather), a kit theme name
// ('desert-cinema', applied on the physical sky), or a look object.
export const CLEAR_DESERT = {
  version: 1, name: 'Clear desert', weather: 'blue', clouds: false,
  fog: { scale: 0.65, noise: 0, volumetricIntensity: 0.3 },
  exposure: 0.95, bloomGain: 1.3, gradeIntensity: 0,
};

// Sliding shadow quality scale: Off, Low, Mid, High, Super (default — full 4x4096 + full-res contact shadows),
// and Super Duper (adds GTAO + max caster reach). Controls both the lighting kit's CSM/contact/AO passes and
// the per-object shadow-casting budgets (rocks, bushes, trees, grass).
export const SHADOW_QUALITIES = ['off', 'low', 'mid', 'high', 'super', 'super-duper'];

export const SHADOW_PRESETS = {
  off: {
    label: 'Off',
    sunShadows: false,
    farShadowFrom: 0,
    settings: { shadowFar: '70-m', cascades: 'one-map', shadowMap: '1024', contact: 'off', ao: 'off' },
    rocks: { enabled: false, maxDist: 0, minSize: 99 },
    bushes: { enabled: false, maxDist: 0, lod0Leaves: false },
    trees: { enabled: false, maxDist: 0, lod0Leaves: false, farShadowFrom: 0 },
    grass: { enabled: false, maxDist: 0 },
  },
  low: {
    label: 'Low',
    sunShadows: true,
    farShadowFrom: 140,
    settings: { shadowFar: '150-m', cascades: 'two-cascades', shadowMap: '1024', contact: 'off', ao: 'off' },
    rocks: { enabled: true, maxDist: 55, minSize: 0.22 },
    bushes: { enabled: true, maxDist: 45, lod0Leaves: false },
    trees: { enabled: true, maxDist: 150, lod0Leaves: false, farShadowFrom: 140 },
    grass: { enabled: false, maxDist: 0 },
  },
  mid: {
    label: 'Mid',
    sunShadows: true,
    farShadowFrom: 190,
    settings: { shadowFar: '200-m', cascades: 'three-cascades', shadowMap: '2048', contact: 'off', ao: 'off' },
    rocks: { enabled: true, maxDist: 85, minSize: 0.12 },
    bushes: { enabled: true, maxDist: 75, lod0Leaves: false },
    trees: { enabled: true, maxDist: 205, lod0Leaves: true, farShadowFrom: 190 },
    grass: { enabled: true, maxDist: 35 },
  },
  high: {
    label: 'High',
    sunShadows: true,
    farShadowFrom: 190,
    settings: { shadowFar: '200-m', cascades: 'four-cascades', shadowMap: '2048', contact: 'off', ao: 'off' },
    rocks: { enabled: true, maxDist: 110, minSize: 0.07 },
    bushes: { enabled: true, maxDist: 100, lod0Leaves: true },
    trees: { enabled: true, maxDist: 205, lod0Leaves: true, farShadowFrom: 190 },
    grass: { enabled: true, maxDist: 55 },
  },
  super: {
    label: 'Super',
    sunShadows: true,
    farShadowFrom: 280,
    settings: { shadowFar: '300-m', cascades: 'four-cascades', shadowMap: '4096', contact: 'off', ao: 'off' },
    rocks: { enabled: true, maxDist: 140, minSize: 0 },
    bushes: { enabled: true, maxDist: 130, lod0Leaves: true },
    trees: { enabled: true, maxDist: 300, lod0Leaves: true, farShadowFrom: 280 },
    grass: { enabled: true, maxDist: 85 },
  },
  'super-duper': {
    label: 'Super Duper',
    sunShadows: true,
    farShadowFrom: 280,
    settings: { shadowFar: '300-m', cascades: 'four-cascades', shadowMap: '4096', contact: 'off', ao: 'half-resolution-16-samples-temporal' },
    rocks: { enabled: true, maxDist: 140, minSize: 0 },
    bushes: { enabled: true, maxDist: 160, lod0Leaves: true },
    trees: { enabled: true, maxDist: 320, lod0Leaves: true, farShadowFrom: 280 },
    grass: { enabled: true, maxDist: 120 },
  },
};

export function resolveShadowQuality(q) {
  if (typeof q === 'number' && Number.isFinite(q)) return SHADOW_QUALITIES[Math.max(0, Math.min(SHADOW_QUALITIES.length - 1, Math.round(q)))];
  if (typeof q === 'string') {
    const k = q.trim().toLowerCase().replace(/[\s_]+/g, '-');
    if (k in SHADOW_PRESETS) return k;
    const n = Number(k);
    if (Number.isFinite(n) && k !== '') return SHADOW_QUALITIES[Math.max(0, Math.min(SHADOW_QUALITIES.length - 1, Math.round(n)))];
  }
  return 'super';
}

// Kit graphics settings this plugin changes from the kit's 'high' preset.
// aa: the kit's default temporal AA (TRAA) makes the dune skyline flicker even with the camera still. 4x MSAA is
// steady and anti-aliases crest and skyline edges cleanly.
// Default shadow quality is 'super' (4x4096 cascades to 300 m) for full visual fidelity. Callers can pass
// options.shadowQuality.
export const SETTINGS = {
  aa: '4-msaa',
  ...SHADOW_PRESETS.super.settings,
};

// Volumetric fog and god rays stay at the kit's own defaults (on). They are what gives a low sun its warm, pale
// glow across the pan and the lower sky, and the owner asked for that feel to stay (2026-12-02); they were
// switched off for speed for a few hours and the look into the sun changed measurably (mean channel difference
// from the previous build 4.3 of 255 against a noise floor of 1.2). options.volumetrics: false turns both off.
export const NO_VOLUMETRICS = { volumetricFog: 'off', godrays: 'off' };

// Night. The kit already runs a full day and night (moon as the light after sunset, a star field, a faint
// galactic band); these settings turn that into a desert night. Far from any town the sky holds thousands of
// stars and the Milky Way is plain to see, so the kit's star field (the same one, with its twinkle and the
// glints on the brightest stars) gets five times the stars and a stronger band. Moonlight is sunlight
// reflected off grey rock, so physically it is slightly warm, but a moonlit landscape reads as cool silver
// blue to the eye and in nearly every photograph of one; the kit's default moon is orange, which turned red
// sand into a second sunset.
export const NIGHT = {
  // minSize: a star is a soft dot whose bright core is about a seventh of its size. At the kit's sizes the core
  // is a fraction of a pixel, so faint stars drop out and every star flickers as it crosses pixels when the
  // camera turns. Larger and dimmer, the core covers a pixel or more and the star slides instead.
  // starDistance: the kit spreads its stars from 43% to 100% of the sky dome's radius, which is nearer than far
  // dunes, so stars showed in front of them; this keeps them all just inside the dome, behind everything.
  starfield: { count: 13000, brightness: 0.34, minSize: 70, maxSize: 100, twinkle: 0.14, galacticShare: 0.5, starDistance: { min: 3850, max: 4200 } },
  nebula: { intensity: 0.4, width: 0.2 },
  // sky: the night sky's brightness relative to the kit's (its moonlit sky is as bright as dusk).
  moonColor: [0.5, 0.64, 1.0], moonGain: 1.5, moonSize: 0.62, sky: 0.45,
  // Dusk and dawn. The kit fades the sun out by 18:24 and only then brings the moon up (to full by 19:36), and
  // the same in reverse before sunrise, so for half an hour either side there was almost no light at all:
  // measured ground brightness fell from 110 (17:00) to 6 (18:18) and came back to 63 by night. moonFloor is
  // the least the moon may be while it is the light; twilight is how much extra sky light fills the ground
  // round sunset and sunrise, when the sun is too low to light flat sand.
  moonFloor: 0.62, twilight: 2.2,
  // The handover. The kit has one directional light and moves it from the sun to the moon the moment the sun
  // crosses the horizon (and back at sunrise), while both are still strong: measured, the sun at 1.09 due west
  // became the moon at 0.93 high in the opposite sky in one frame, and 648,000 of 921,600 pixels changed (every
  // shadow swapped sides). A single light can only change direction unseen while it is dark, so the sun fades
  // to nothing over this many hours before it sets and the moon rises from nothing over as many after (the
  // reverse at dawn); for that while the ground is lit by the sky alone and there are no cast shadows, as at a
  // real dusk. 0 gives the kit's switch back.
  // The sky changed in that same frame, from a sunset sky to the night sky. A kit with sky.setTwilight (from
  // directed-lighting 255c958) carries it across itself: its sky stays lit by the sun below the horizon while
  // the night sky comes up. An older kit cannot, and its sky light on the ground falls to 0.43 of what it was
  // at the switch (ground brightness 77 to 33, measured with the light at zero on both sides); handoverFill is
  // the extra sky light that fills that gap while the moon comes up, used only with such a kit.
  handover: 0.25, handoverFill: 1.9,
};

// Sky fill relative to the kit's default. Clear desert air gives hard light: shadowed dune faces in the
// reference photos sit at roughly a third of the sunlit sand, which the kit's full sky light does not reach.
export const FILL = 0.5;

export async function createRenderer({ trackTimestamp = false, ...options } = {}) {
  const { renderer } = await createKitRenderer({ timestamps: trackTimestamp, ...options });
  return renderer;
}

export function createLighting({ renderer, scene, camera, options = {} }) {
  const { hour, look = CLEAR_DESERT, fill = look === 'none' ? 1 : FILL, night: nightOpt, heatHaze = look === 'none' ? 0 : 1, lowSunAmber = 1, shadowQuality: shadowOpt, volumetrics = true, steadyShadows = true, renderScale, ...kitOptions } = options;
  const shadowQuality = resolveShadowQuality(shadowOpt);
  const shadowPreset = SHADOW_PRESETS[shadowQuality];
  const night = { ...NIGHT, ...nightOpt };
  const settings = { ...SETTINGS, ...shadowPreset.settings, ...(volumetrics ? {} : NO_VOLUMETRICS), ...options.settings };
  delete kitOptions.settings;
  // The kit paints a large phased moon (2.6 units across) into the daytime sky and has no option for it.
  // Its sky shader breaks with no moon, a zero-size one (black sky) or one below about 0.1 (shader error),
  // so shrink the disc to a speck of 0.25 instead
  // (a module-level kit setting: it stays shrunk for any other rig created afterwards).
  if (look !== 'none') ATMOSPHERE.moons = ATMOSPHERE.moons.map((m) => ({ ...m, size: Math.min(m.size, 0.25) }));
  // The sky dome. The kit draws its sky as a sphere 5 km out, after the scene, with a depth test: any terrain
  // farther than that was painted over with sky. From a pan the only ground that far is along the valley
  // floors between dunes, so it showed as short white dashes of horizon sky at the far edge of flat ground,
  // shifting as the camera moved. Make the dome as large as the view (the kit clamps it to 0.9 of camera.far).
  if (look !== 'none') ATMOSPHERE.dome = Math.max(ATMOSPHERE.dome, camera.far);
  // Stars and the galactic band: the rig has no option that reaches them either, so they are set the same way.
  if (look !== 'none') { ATMOSPHERE.starfield = { ...ATMOSPHERE.starfield, ...night.starfield }; ATMOSPHERE.nebula = { ...ATMOSPHERE.nebula, ...night.nebula }; }
  const rig = createDirectedLighting(renderer, scene, camera, {
    // The terrain sets its own shadow flags (only the nearest clipmap rings cast), so the kit must not.
    autoShadows: false,
    // Open desert has no dynamic point/spot lights by default; zeroing the pools avoids an unused shadow-casting
    // SpotLight pass and strips 8 zero-intensity lights from every PBR shader. Callers can still pass options.pools.
    pools: { point: 0, spot: 0, spotShadows: 0 },
    ...(look === 'none' ? {} : { skyModel: 'physical', weather: (look && look.weather) || 'blue' }),
    debug: true,
    // The kit darkens the frame corners by default; every frame carrying the same vignette reads as a filter.
    ...(look === 'none' ? {} : { postConfig: { vignette: 0 } }),
    // The kit's floating dust motes read as bright specks against a clear desert sky.
    enableDust: false,
    // The host page owns its URL parameters; the kit reads none of them. options.settings carries the kit's
    // graphics settings instead, by key and option id as in its SETTINGS table (e.g. { aa: 'smaa' }).
    // renderScale (0.25 to 1) is the share of the canvas the kit draws before it enlarges the frame with FSR 1;
    // it is the kit's 'scale', which it reads from this query. Left out, the kit's own value stands (0.67 in
    // its 'high' preset, which is the look this plugin was tuned at).
    query: new URLSearchParams([...Object.entries(settings).map(([k, v]) => [`g.${k}`, v]),
      ...(Number.isFinite(renderScale) ? [['scale', String(Math.min(1, Math.max(0.25, renderScale)))]] : [])]),
    ...(hour != null ? { hour } : {}),
    ...kitOptions,
  });
  // A look theme carries its own hour, so apply the look first and let an explicit hour win.
  // applyLook throws on an unknown look; the rig is already in the scene by then, so take it out again.
  try {
    if (look && look !== 'none') {
      rig.applyLook(look);
      if (hour != null) rig.daylight.setHour(hour);
    }
  } catch (e) {
    rig.dispose();
    throw e;
  }
  // Shadow edges without the per-pixel noise of three's own filter (see shadow-filter.js): with the day
  // running, or the camera moving, that noise made every plant's shadow flicker. options.steadyShadows:
  // false gives three's filter back.
  if (steadyShadows && rig.sky.sun) steadyShadow(rig.sky.sun, 5);

  // The kit draws the sun as a flat, hard-edged disc about 2.5 degrees across. A camera never records the sun
  // like that: it blows out to a small white core that falls off smoothly into glare. The disc is fixed inside
  // the kit's sky shader (hiding it would also dim the sky), so cover it: an additive glow, brighter than the
  // disc at its centre and wider than it, far beyond the terrain so dunes still occlude it.
  let glare = null;
  const uNight = uniform(0), uMoonR = uniform(night.moonSize / 12), uGlow = uniform(1);
  if (look !== 'none') {
    const gm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    gm.outputNode = Fn(() => {
      const p = uv().sub(0.5).mul(2.0), r = length(p);
      const core = exp(r.mul(r).mul(-420.0)).mul(60.0);          // ~0.5 degree white-hot core
      const halo = exp(r.mul(-9.0)).mul(1.6).add(pow(float(1.0).sub(r).max(0.0), float(3.0)).mul(0.12));
      // At night the same card is the moon: a disc with a darker limb and grey seas, in a thin glow. (The kit's
      // own moon is a fixed part of its sky shader and shows by day too, so it is shrunk to a speck above.)
      const m = r.div(uMoonR), q = p.div(uMoonR);
      const seas = sin(q.x.mul(2.3).add(1.1)).mul(sin(q.y.mul(2.9).sub(q.x.mul(1.2)).add(0.4))).add(sin(q.x.mul(5.1).sub(q.y.mul(3.7))).mul(0.4));
      const disc = smoothstep(1.0, 0.94, m).mul(mix(float(0.62), float(1.0), sqrt(float(1.0).sub(m.mul(m)).max(0.0)))).mul(smoothstep(-0.9, 0.5, seas).mul(0.32).add(0.68));
      const moon = vec3(0.9, 0.94, 1.0).mul(disc.mul(1.5).add(exp(r.mul(-16.0)).mul(0.22)).add(exp(m.mul(m).mul(-0.12)).mul(0.1)));
      return vec4(mix(vec2(1.0, 0.93).xxy.mul(core.add(halo)), moon, uNight).mul(uGlow), 1.0);
    })();
    glare = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), gm);
    glare.name = 'directed-desert-sun-glare';
    glare.frustumCulled = false;
    glare.renderOrder = 2;
    scene.add(glare);
  }
  const placeGlare = () => {
    if (!glare) return;
    const d = Math.min(camera.far * 0.9, 12500);
    glare.position.copy(camera.position).addScaledVector(rig.sky.sunDir, d);
    glare.quaternion.copy(camera.quaternion);
    glare.scale.setScalar(d * 0.42);                              // ~12 degrees across, mostly faint halo
    glare.visible = rig.sky.sunDir.y > -0.02 && rig.enabled !== false;
  };
  // The kit lights the night with its moon, from one fixed place in the sky. It is night when the light comes
  // from there; then the light is recoloured to moonlight every frame (the kit sets its own colour on update).
  const M0 = (rig.sky.atmosphere && rig.sky.atmosphere.moons && rig.sky.atmosphere.moons[0]) || ATMOSPHERE.moons[0];
  const ma = THREE.MathUtils.degToRad(M0.azimuth), me = THREE.MathUtils.degToRad(M0.elevation);
  const moonDir = new THREE.Vector3(Math.sin(ma) * Math.cos(me), Math.sin(me), -Math.cos(ma) * Math.cos(me)).normalize();
  let isNight = false, boosted = NaN, skyBase = 1, skySet = NaN;
  const SUNRISE = options.config?.sunrise ?? 6, SUNSET = options.config?.sunset ?? 18;
  const kitTwilight = typeof rig.sky.setTwilight === 'function';
  // How far into the night it is (0 day, 1 night): the stars start as the sun sets and are all out an hour later,
  // and fade the same way before sunrise. A sandstorm (storm, 0 to 1, from setSandstorm) hides the stars, dims the
  // moonlight and warms it toward the colour of the air: without that a full storm at night had a clear starry
  // sky and a cold grey floor under tan air.
  const sm = (a, b2, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b2 - a))); return t * t * (3 - 2 * t); };
  const darkAt = () => { const h = ((rig.daylight.hour % 24) + 24) % 24; return h < 12 ? 1 - sm(4.9, 6.1, h) : sm(17.7, 19.0, h); };
  let storm = 0, kitLight = 0;
  // How much of its strength the light has, 0 to 1: nothing at sunset and sunrise, when it changes sides.
  const handover = () => {
    const w = night.handover;
    if (!(w > 0) || look === 'none') return 1;
    const h = ((rig.daylight.hour % 24) + 24) % 24;
    if (isNight) return h < 12 ? 1 - sm(SUNRISE - w, SUNRISE, h) : sm(SUNSET, SUNSET + w, h);
    return h < 12 ? sm(SUNRISE, SUNRISE + w, h) : 1 - sm(SUNSET - w, SUNSET, h);
  };
  const AMBER = new THREE.Color(1.0, 0.72, 0.5), warmed = new THREE.Color(-1, -1, -1);
  const moonlight = () => {
    isNight = look !== 'none' && rig.sky.sunDir.dot(moonDir) > 0.9995;
    uNight.value = isNight ? 1 : 0;
    const fade = handover();
    uGlow.value = fade;
    const g = rig.sky.uniforms && rig.sky.uniforms.gain;
    if (g) { if (g.value !== skySet) skyBase = g.value; skySet = g.value = skyBase * (1 + (night.sky - 1) * (rig.sky.uniforms.stars ? darkAt() : isNight ? 1 : 0)); }
    const s = rig.sky.sun;
    // Low sun: the kit's last hour of daylight is a deep orange-red (#ff7f4c) that turned red sand maroon. Real
    // low sun over a desert is amber; pull the colour part of the way there as the sun drops. (Applied once per
    // colour the kit writes, like the moon boost below.) options.lowSunAmber: 0 leaves the kit's reds.
    const y = rig.sky.sunDir.y;
    if (lowSunAmber > 0 && !isNight && s && look !== 'none' && y < 0.3 && !s.color.equals(warmed)) { s.color.lerp(AMBER, 0.55 * lowSunAmber * (1 - Math.max(0, y) / 0.3)); warmed.copy(s.color); }
    // The kit writes the intensity only when the hour changes, so remember what was set here and boost only a
    // value the kit has written since (multiplying every frame ran away to white).
    if (isNight && s) {
      const k = 0.6 * storm, c = night.moonColor;
      s.color.setRGB(c[0] + (0.8 - c[0]) * k, c[1] + (0.62 - c[1]) * k, c[2] + (0.45 - c[2]) * k);
    }
    if (s && look !== 'none') {
      if (s.intensity !== boosted) kitLight = s.intensity; // the kit has written a new value
      const want = (isNight ? Math.max(kitLight, night.moonFloor) * night.moonGain * (1 - 0.7 * storm) : kitLight) * fade;
      if (s.intensity !== want) boosted = s.intensity = want;
    }
  };

  // Shadows must start at the foot of whatever casts them. The kit's default depth bias suits scenes where the
  // ground casts into the shadow map too and would otherwise shadow itself; over the kit's deep shadow range it
  // amounts to tens of centimetres, so a rock's shadow began a rock's height away from the rock. The dune
  // terrain does not cast into the map (it shadows itself from its heightfield), so the bias can be tiny.
  const tightShadows = () => scene.traverse((o) => {
    if (o.isDirectionalLight && o.shadow) {
      o.castShadow = shadowPreset.sunShadows;
      o.shadow.bias = -0.00004; o.shadow.normalBias = 0.012; o.shadow.radius = 1.2;
    }
  });
  tightShadows();

  // Heat haze. Air just above hot ground is a layer of mixing densities; a line of sight that runs through it
  // for a long way (far off, close to level) wobbles, and at the shallowest angles bends back up, so the far
  // ground shows a strip of sky: the 'water' of a desert mirage. Done on the kit's finished frame: pixels far
  // away and near eye level are read from a slightly shifted, rippling place, and those just under the horizon
  // are part-replaced by what lies the same angle above it. Scales with the sun's height; none at night.
  // options.heatHaze: 0 off, 1 default.
  // The scene camera's matrices as uniforms: inside the post chain the built-in camera nodes are the
  // full-screen quad's camera, not this one.
  const uHeat = uniform(0), uProj = uniform(camera.projectionMatrix), uWorld = uniform(camera.matrixWorld);
  let heatAmt = Math.max(0, Number(heatHaze) || 0), hazed = null;
  const addHaze = () => {
    const p = rig.post;
    if (!(heatAmt > 0) || !p || !p.pipeline || !p.scenePass || p === hazed) return;
    hazed = p;
    const src = convertToTexture(p.pipeline.outputNode);
    p.pipeline.outputNode = Fn(() => {
      const out = vec4(0.0).toVar();
      If(uHeat.lessThanEqual(0.001), () => {
        out.assign(src.sample(screenUV));
      }).Else(() => {
        const ndc = screenUV.mul(2.0).sub(1.0), py = uProj.element(1).element(1);
        const dv = normalize(vec3(ndc.x.div(uProj.element(0).element(0)), ndc.y.negate().div(py), float(-1.0)));
        const el = uWorld.mul(vec4(dv, 0.0)).y;            // sine of the line of sight's elevation
        const dist = p.scenePass.getViewZNode().negate().div(dv.z.negate());
        const k = exp(abs(el).mul(-34.0)).mul(smoothstep(40.0, 450.0, dist)).mul(uHeat);
        // Ripples that climb: fine across, finer up and down, drifting upward.
        // In angle, not pixels, so the shimmer is the same size on the ground whatever the lens: a long lens shows it large.
        const a = ndc.div(py);
        const n = sin(a.x.mul(520.0).add(sin(a.y.mul(170.0).add(time.mul(2.3))).mul(2.1)).add(time.mul(1.1)))
          .mul(sin(a.y.mul(930.0).sub(time.mul(5.2)).add(a.x.mul(70.0))));
        const at = screenUV.add(vec2(n.mul(0.00012), n.mul(0.0004)).mul(py).mul(k));
        // Broken into pools along the horizon and kept faint: as one even strip it mirrored bright sky onto the far
        // edge of a pan as a hard white line that followed the walker, which read as a rendering fault.
        const pools = smoothstep(0.1, 0.9, sin(a.x.mul(31.0).add(time.mul(0.5))).mul(sin(a.x.mul(83.0).sub(time.mul(0.3)))).mul(0.5).add(0.5));
        const mirage = smoothstep(-0.008, -0.004, el).mul(smoothstep(0.0, -0.0015, el)).mul(smoothstep(120.0, 420.0, dist)).mul(uHeat).mul(pools).mul(0.3);
        const base = src.sample(at);
        out.assign(base);
        If(mirage.greaterThan(0.001), () => {
          out.assign(mix(base, src.sample(at.add(vec2(0.0, el.mul(py)))), mirage));
        });
      });
      return out;
    })();
    p.pipeline.needsUpdate = true;
  };
  addHaze();

  // Stars behind everything. The kit keeps its stars within its sky dome, 5 km out at most, while this camera
  // sees dunes much farther off, and stars drew in front of them. Push the star shell out to just inside the
  // far plane every frame (the kit scales star size with it, so they look the same).
  // Two more things the kit does with its stars are overridden here, every frame. It turns the star sphere with
  // the hour, but only the upper half of that sphere has stars, so the sky was only full at midnight and half
  // empty in the evening: the turn is held at zero. And it brings the stars in between 18:24 and 19:36; here
  // they start as the sun sets and are all out an hour later (and fade the same way before sunrise).
  const placeStars = () => {
    const sf = rig.sky.starfield, u = rig.sky.uniforms;
    if (!sf || look === 'none') return;
    sf.setScale((camera.far * 0.9) / 4200);
    const h = ((rig.daylight.hour % 24) + 24) % 24;
    if (u && u.spin) u.spin.value = 0;
    if (u && u.stars) u.stars.value = darkAt() * (1 - storm) ** 3;
    // Twilight fill: a bell round sunset and one round sunrise.
    const tw = h < 12 ? sm(4.6, 5.5, h) * (1 - sm(5.9, 6.6, h)) : sm(17.4, 18.1, h) * (1 - sm(18.8, 19.8, h));
    scene.environmentIntensity = fill0 * fill * (1 + night.twilight * tw) * (1 + (isNight && !kitTwilight ? night.handoverFill * (1 - handover()) : 0));
  };

  const fill0 = scene.environmentIntensity;
  scene.environmentIntensity = fill0 * fill;
  placeStars();

  const sunDirection = new THREE.Vector3().copy(rig.sky.sunDir);
  const sunColor = new THREE.Color();
  const readSun = () => { moonlight(); const s = rig.sky.sun; if (s) sunColor.copy(s.color).multiplyScalar(s.intensity); };
  readSun();
  return {
    name: 'directed',
    rig,
    shadowQuality,
    shadowPreset,
    sunDirection,
    sunColor,
    get hour() { return rig.daylight.hour; },
    /** True while the moon is the light. */
    get night() { return isNight; },
    /** How far into the night it is, 0 (day) to 1 (night): the stars' fade, an hour or so each side of dusk and dawn. */
    get dark() { const u = rig.sky.uniforms; return look !== 'none' && u && u.stars ? darkAt() : isNight ? 1 : 0; },
    /** Runs the day by itself: minutes of real time for 24 hours, 0 to stop. (The kit refreshes its sky light as it goes; calling setHour every frame instead would rebuild it every frame.) */
    setDayMinutes(m) { rig.daylight.setRate(m); },
    /** One wind for the kit's own dust and haze: degrees, the way it blows toward (as the terrain's windDir), and its strength, 0 calm to 1 strong and over. Does nothing on a kit without rig.setWind. */
    setWind(direction, strength) { rig.setWind?.({ direction, strength }); },
    /** True when this kit can raise a sandstorm (rig.setSandstorm). */
    canStorm: typeof rig.setSandstorm === 'function',
    /** 0 clear air to 1 a full sandstorm: the air thickens and turns tan, the sky loses its blue, the sun pales and dims. Does nothing on a kit without rig.setSandstorm. */
    setSandstorm(amount) { if (rig.setSandstorm) { storm = Math.min(1, Math.max(0, amount)); rig.setSandstorm(amount); } },
    /** True while the kit's volumetric fog and god rays are on (options.volumetrics). */
    volumetrics: !!volumetrics,
    /** Current heat haze strength (0 off, 1 default). */
    get heatHaze() { return heatAmt; },
    /** Live toggle/scale for daytime horizon heat shimmer and mirage (0 off, 1 default). */
    setHeatHaze(v) {
      heatAmt = Math.max(0, Number(v) || 0);
      if (heatAmt > 0) addHaze();
      uHeat.value = isNight ? 0 : heatAmt * Math.min(1, Math.max(0, (sunDirection.y - 0.2) / 0.5));
    },
    setHour(h) { rig.daylight.setHour(h); sunDirection.copy(rig.sky.sunDir); readSun(); },
    update(dt, target) {
      rig.update(dt, target ? { target } : undefined); sunDirection.copy(rig.sky.sunDir); readSun(); placeGlare();
      placeStars();
      addHaze(); // the kit rebuilds its post chain when a setting changes
      uHeat.value = isNight ? 0 : heatAmt * Math.min(1, Math.max(0, (sunDirection.y - 0.2) / 0.5));
    },
    render() { rig.render(); },
    dispose() {
      rig.dispose(); scene.environmentIntensity = fill0;
      if (glare) { scene.remove(glare); glare.geometry.dispose(); glare.material.dispose(); }
    },
  };
}
