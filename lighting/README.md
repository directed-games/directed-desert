# Lighting kits

The dune terrain is an ordinary three.js node material. It is lit by whatever lights, environment and
fog are in the scene, and it never imports anything from this folder. A lighting kit is one file here
that owns the scene's lights, sky, fog, background, tone mapping and the render call. To use a
different kit, write one file with the same exports and load that instead.

| Kit | File | Needs |
| --- | --- | --- |
| `basic` | `lighting/basic.js` | three only |
| `directed` | `lighting/directed.js` | [directed-lighting](https://github.com/directed-games/directed-lighting) |

## The contract

```js
// A kit that needs specific device limits creates the renderer itself. Returns it already init()-ed,
// with shadow maps enabled. Extra options are passed to THREE.WebGPURenderer.
export async function createRenderer(options) -> THREE.WebGPURenderer

export function createLighting({ renderer, scene, camera, options }) -> {
  name,                  // string
  sunDirection,          // THREE.Vector3, unit, pointing toward the sun; kept current by setHour/update
  sunColor,              // optional THREE.Color: the sun's colour times its intensity, kept current; the terrain uses it for bounce light in shadows
  hour,                  // number (getter), 0..24
  setHour(h),            // moves the sun
  setDayMinutes(m),      // optional: runs the day by itself, m minutes of real time for 24 hours; 0 stops it
  dark,                  // optional number (getter), 0 by day to 1 at night; the terrain's glints follow it (setSun's third argument)
  setWind(dir, strength),// optional: one wind for the kit's own dust and haze; degrees as the terrain's windDir, 0 calm to 1 strong and over
  canStorm,              // optional boolean: true when setSandstorm does something
  setSandstorm(amount),  // optional: 0 clear air to 1 a full sandstorm (thick tan air, a pale dim sun)
  setHeatHaze(amount),   // optional: 0 off to 1, the heat shimmer near the horizon by day
  shadowQuality,         // optional: the shadow tier in force, 'off' to 'super-duper'
  shadowPreset,          // optional: that tier's budgets for rocks, bushes, trees and grass (pass each to the add-on's setShadowQuality)
  update(dt, target),    // once per frame after the camera moved; target = point the sun shadow centres on
  render(),              // draws the frame, in place of renderer.render(scene, camera)
  dispose(),             // removes everything the kit added and restores what it changed
}
```

`options` is `{ hour?, look?, shadowQuality?, steadyShadows? }`. A kit may ignore all but `hour`, and may add
its own fields (the `directed` kit exposes its `rig`).

## Using one

```js
import { createRenderer, createLighting } from 'directed-desert/lighting/directed'; // or .../basic

const renderer = await createRenderer();
// ...build scene, camera, terrain...
const lighting = createLighting({ renderer, scene, camera, options: { hour: 16 } });

renderer.setAnimationLoop(() => {
  // move the player and camera
  terrain.update(camera);
  lighting.update(dt, player.position);
  lighting.render();
});
```

## Writing your own

```js
import * as THREE from 'three/webgpu';

export async function createRenderer(options = {}) {
  const renderer = new THREE.WebGPURenderer({ antialias: true, ...options });
  await renderer.init();
  renderer.shadowMap.enabled = true;
  return renderer;
}

export function createLighting({ renderer, scene, camera, options = {} }) {
  const sunDirection = new THREE.Vector3(0.5, 0.6, 0.3).normalize();
  let hour = options.hour ?? 12;
  // add your lights, sky and fog to `scene` here
  return {
    name: 'mine', sunDirection,
    get hour() { return hour; },
    setHour(h) { hour = h; /* move your sun, update sunDirection */ },
    update(dt, target) { /* follow the camera / target */ },
    render() { renderer.render(scene, camera); },
    dispose() { /* remove what you added, restore what you changed */ },
  };
}
```

The `directed` kit takes two extra options: `settings` (the kit's graphics settings by key and option id,
for example `{ aa: 'temporal-traa' }`) and any other `createDirectedLighting` option. Its defaults differ from the kit's in several places, each with the reason in a comment in `lighting/directed.js`:
4x MSAA (the kit's temporal AA makes the dune skyline flicker), sun shadows by `shadowQuality` (six tiers,
`off` to `super-duper`; the default `super` is four 4096 cascades to 300 m), light pools switched off, halved
sky fill, no vignette, no dust motes, no lens flare, and a shrunken moon disc.

Rules for a kit: do not set `lightsNode` on the terrain material, do not merge the terrain into a
static shadow proxy (it is vertex-displaced, so a proxy would be flat), and leave the terrain's shadow
flags alone (no ring casts into the shadow map: the dunes shadow themselves, and objects through
`terrain.applyDuneShadow`, from the heightfield).

## Night and heat haze (directed kit)

`lighting/directed.js` lights the night with the kit's moon: cool moonlight, a dense star field (the kit's own, with more and larger stars), a galactic band and a moon disc. Tune it with `options.night` (see `NIGHT` in the file). By day it adds heat shimmer and a mirage strip near the horizon; `options.heatHaze` scales it (0 turns it off). The kit object also reports `night` (true while the moon is the light). The `basic` kit has neither.

`options.volumetrics` (directed kit, default `true`) keeps the kit's volumetric fog and god rays, which give a low sun its warm glow; `false` turns both off for a cleaner, cheaper frame. The kit object reports the state as `volumetrics`. Changing it needs a new rig (dispose and create again), like `shadowQuality`.

## Steady shadows (both kits)

three's `PCFShadowMap` filter (r182 on) takes five taps on a disc that it turns by a different angle at every screen pixel. Without a temporal filter that noise stays on screen: every shadow edge is a dither, and a thin shadow (a twig's) is a row of dots that boils whenever the shadow moves, which with a running day is always. Both kits therefore give the sun's shadow a filter of their own through three's `shadow.filterNode` hook (`lighting/shadow-filter.js`, `steadyShadow(light, texels)`): a tent 5 texels wide under the directed kit (the softness of the kit's radius of 2.5) and 3 under the basic kit, taken with bilinear comparison taps, the same at every pixel. `options.steadyShadows: false` gives three's filter back. A kit of your own can import `steadyShadow` and call it on its light before the first render; with `CSMShadowNode` call it on the light the node is made from (the helper carries the filter into the per-cascade copies).
