# Integrating `directed-desert`

How to put the desert into a three.js WebGPU game: what to import, what to call each frame, every option that matters, and the rules that are easy to break. The exact signatures are in [`types/`](types). How the code works inside, and what was tried and dropped, is in [CLAUDE.md](CLAUDE.md).

Contents: [Requirements](#requirements) · [The frame loop](#the-frame-loop) · [Baking dunes](#baking-dunes) · [Drawing them](#drawing-them) · [A walker](#a-walker) · [Your own scans](#your-own-scans) · [Grass, rocks, shrubs and trees](#grass-rocks-shrubs-and-trees) · [Wind](#wind) · [Horizon and footprint decals](#horizon-and-footprint-decals) · [Lighting kits](#lighting-kits) · [Your own objects on the sand](#your-own-objects-on-the-sand) · [Rules that are easy to break](#rules-that-are-easy-to-break) · [Physical constants](#physical-constants) · [Demo parameters](#demo-parameters)

## Requirements

- A browser with WebGPU and a real adapter. The bake is WebGPU compute; there is no WebGL path.
- `three@0.187.x`, imported as `three/webgpu` and `three/tsl`, for everything but the bake. `directed-desert` itself imports no package.
- The optional `float32-filterable` feature is **not** needed: heights are read with four `textureLoad` taps and filtered by hand.
- Nothing to host: the package holds no textures, models or data files.

| Import | What it gives | Needs |
| --- | --- | --- |
| `directed-desert` | `bakeDunes`, `evolveDunes`, `rebakeRegion`, masks, presets | nothing |
| `directed-desert/analyze` | `analyzeSpectrum` | nothing |
| `directed-desert/three` | `createDuneTerrain` | three |
| `directed-desert/plants`, `/rocks`, `/flora` | grass, rocks, shrubs and trees | three, a terrain |
| `directed-desert/wind` | blowing sand | three, a terrain |
| `directed-desert/horizon`, `/tracks` | distant escarpment, footprint decals | three |
| `directed-desert/warmup` | compiles every add-on's shaders behind the loading screen | none |
| `directed-desert/quality` | fidelity tiers: one setting that trades look for frame rate | none |
| `directed-desert/lighting/basic` | plain three.js lights, fog and sky colour | three |
| `directed-desert/lighting/directed` | sky, night, haze, storms, cascaded shadows | three, [directed-lighting](https://github.com/directed-games/directed-lighting) |

## The frame loop

Everything below hangs off one loop. Create what you want, then each frame:

```js
terrain.update(camera);                      // moves the clipmap rings with the camera
grass.update(camera); rocks.update(camera);  // each add-on re-scatters only when the camera has moved or turned enough
bushes.update(camera); trees.update(camera);
horizon.update(camera);
wind.update(camera);

lighting.update(dt, player.position);        // the point the sun shadow centres on
terrain.setSun(lighting.sunDirection, lighting.sunColor, lighting.dark ?? 0);
trees.setSun(lighting.sunDirection);         // aims the trees' far ground shadows
wind.setSun(lighting.sunDirection, lighting.sunColor);

terrain.walk(player.x, player.z);            // footprints (options.trail)
terrain.setWalker(player.x, player.y + 0.35, player.z);
wind.step(player.x, player.y, player.z);     // dust at each stride

lighting.render();                           // in place of renderer.render(scene, camera)
```

**Compile the shaders before the player walks.** three compiles a mesh's shaders the first time it is drawn, and the add-ons hide whatever has nothing to show, so a level of detail or a kind of rock that first comes into view mid-walk stalls that frame for up to a second (measured on an Apple M1 Max). For the first few frames, behind your loading screen, draw with everything shown:

```js
import { warmRender } from 'directed-desert/warmup';

const roots = [terrain.mesh, grass.mesh, rocks.mesh, bushes.mesh, trees.mesh, wind.mesh];
if (warmFrames-- > 0) warmRender(roots, () => lighting.render());   // four frames is enough
else lighting.render();
```

Do it again after replacing the lighting rig (new shadow passes compile every caster again).

**Pick a fidelity tier.** The cost of a frame follows the number of pixels drawn, so a game needs one setting that trades look for frame rate. `directed-desert/quality` has five tiers, `low`, `mid`, `high`, `super` and `super-duper`; `super` is the full look and the default. A tier has three parts and you apply all three:

```js
import { fidelity, pixelRatioFor, terrainFor } from 'directed-desert/quality';

const tier = 'high';                       // from your settings menu
const q = fidelity(tier);

// 1. Canvas pixels: again on every resize (the tier caps the pixels of the whole canvas).
const resize = () => {
  renderer.setPixelRatio(pixelRatioFor(tier, innerWidth, innerHeight, devicePixelRatio));
  renderer.setSize(innerWidth, innerHeight);
};
addEventListener('resize', resize); resize();

// 2. Lighting: shadow quality, render scale (the kit enlarges the frame with FSR 1) and anti-aliasing.
const lighting = createLighting({ renderer, scene, camera, options: { ...q.lighting } });

// 3. Ground mesh: from the mesh you use at full fidelity.
const terrain = createDuneTerrain({ renderer, macro, detail, options: { ...terrainFor(tier, { grid: 512, levels: 11 }) } });
```

The kit fixes its graphics settings when a rig is made, so a new tier means a new rig (`lighting.dispose()`, then `createLighting` at the same hour) and, if `terrainFor` gives a different mesh, a new terrain from the same bake. Neither bakes the dunes again.

| Tier | Render scale | Canvas pixels | Shadows | Anti-aliasing | Ground mesh | Frame time* |
| --- | --- | --- | --- | --- | --- | --- |
| `low` | 0.5 | at most 1.5 million | `low` | SMAA | half as fine | 2.9 ms |
| `mid` | 0.59 | at most 2.5 million | `mid` | 4x MSAA | half as fine | 5.6 ms |
| `high` | 0.67 | at most 3.3 million | `high` | 4x MSAA | full | 9.8 ms |
| `super` | 0.67 | pixel ratio up to 1.5 | `super` | 4x MSAA | full | 15.6 ms |
| `super-duper` | 1 (no upscaling) | pixel ratio up to 2 | `super-duper` | 4x MSAA | full | 27.6 ms |

\* The demo on an Apple M1 Max in Chrome, a 2250 x 1311 window at a pixel ratio of 1.6, on mains power. On battery in macOS Low Power Mode the same frames take about 1.6 times as long. Plants, rocks, wind, fog and haze are the same in every tier: they cost nothing measurable. `node tools/fidelity.mjs measure` prints this table for your machine.

Cost: no compute runs per frame while the sun stands still. When the sun moves, the dune-shadow horizon map is rebuilt (11 small compute passes for a 1024² macro field), and only once the shadow of the tallest dune would have moved 0.4 m: every frame at a low sun, about once a second at midday in a 12-minute day. The acceptance tests hold the terrain's draw under 2 ms at 1440p; it measures about 0.95 ms on the development machine.

## Baking dunes

```js
import { bakeDunes, evolveDunes, rebakeRegion, makePatchMask, PRESETS } from 'directed-desert';

const field = await bakeDunes({
  preset: 'transverse',   // 'transverse' | 'barchan' | 'linear' | 'star'
  N: 1024,                // cells a side, a power of two from 64 to 1024
  cellSize: 4,            // metres
  wavelength: 480,        // the final crest spacing, metres
  seed: 3,
  device,                 // optional: the renderer's GPUDevice (renderer.backend.device), so one device does both
  cache: true,            // IndexedDB; or { load(key), save(key, arrayBuffer) } for your own store
});
```

- **Two stages.** A spectral seed (FFT) sets the crest spacing and, from the winds by the gross bedform-normal rule, the crest orientation. Then `steps` of dune physics run on the GPU: wind shear in Fourier space over the flow-separation envelope, saturated flux, flux relaxation, a mass-conserving update, and avalanching at the angle of repose.
- **Modes.** `mode: 'physics'` (default) is the full model. `'fast'` is the seed, three downwind skew passes and the avalanche: about 55 ms at 1024². `'seed'` stops after the seed.
- **Winds.** `winds: [{ dir, weight }]`, `dir` in degrees the wind blows toward (+X is 0, +Z is 90). Several winds are cycled in proportion to their weights; that is how `linear` (two winds) and `star` (four) form.
- **Spacing.** Dunes coarsen as they mature, so the bake seeds a shorter wavelength and lets the field grow up to `wavelength` (`coarsen: 0` turns that off). `smooth: n` runs `n` mass-conserving smoothing steps at the end: on coarse cells a crest that crosses the grid diagonally is a staircase, and a few steps take it off (the demo uses 3 on its 4 m cells).
- **Sand supply and bare ground.** `sandDepth` (metres of sand over the bedrock; finite values let the floor show between dunes), `supplyMask` or `supplyNoise: [frequency, min, max]` (patchy supply: barchans and pans), `bedrock` (your own floor heights).
- **Roads, towns, vegetation.** `flatMask` holds cells at `flatHeight`; `stabilityMask` holds sand in place. Dunes form round them.
- **A patch between other biomes.** `periodic: false`, `origin: [x0, z0]` and `flatMask: makePatchMask(N, 0.12)` feather the dunes to `flatHeight` at the patch edge, and `heightAt` returns `null` outside it. Fields are periodic by default and tile without a seam.
- **Determinism.** The same seed and options give bit-identical output on the same machine. `tools/determinism.mjs a.f32 b.f32` compares two dumps across machines.
- **Caching.** The key is a hash of the options, the masks and `VERSION`.

The result is a `DuneField`: `height` and `bedrock` (`Float32Array`, N²), `masks` (`Uint8Array`, N² × 4: normal x, normal z, slip face, ripple strength), `stats`, and the CPU queries `heightAt(x, z)`, `normalAt(x, z)`, `maskAt(x, z)` and `sampleChunk(x0, z0, size, res)` (a height patch for a physics collider).

**Changing a field later.** `evolveDunes(field, { winds, steps, flatMask })` carries the physics on from an existing bake (a storm that buries a road). `rebakeRegion(field, { x, z, radius, feather }, options)` does it inside a circle and leaves every cell outside bit-identical.

## Drawing them

![Dune shadows at a low sun](docs/images/low-sun.jpg)

```js
import { createDuneTerrain } from 'directed-desert/three';

const terrain = createDuneTerrain({
  renderer,
  macro,                  // the big dunes
  detail,                 // optional: a tiling field of small dunes, added on the big ones' windward slopes
  options: { baseCell: 0.5, levels: 8, grid: 256, detailGain: 1.5, windDir: 70 },
});
scene.add(terrain.mesh);
```

- **Reach and density.** The mesh is a clipmap: `levels` rings, each `grid` quads a side, the finest with cells of `baseCell` metres and each next ring twice as coarse. The view reaches `baseCell × grid × 2^(levels − 2)` metres: 8 km for the setup above. The demo uses `baseCell: 1/32, levels: 11, grid: 512` (3 cm cells underfoot). Mesh density shows: with too few quads, crests cut corners and their shadows break into dashes.
- **Two scales.** `detailGain` scales the small dunes; `detailErode` keeps them that many macro cells back from the big crests and slip faces.
- **The same surface on the CPU.** `terrain.heightAt(x, z)`, `normalAt`, `maskAt` and `sampleChunk` compose macro and detail with the formula the vertex shader uses; they agree with the drawn surface to within a centimetre. `sandDepthAt(x, z)` is the sand over the floor in metres, capped at 1 (0 on bare floor).
- **Sun.** `setSun(direction, color, dark)`: a unit vector toward the sun or moon, the light's colour times its strength, and how far into the night it is (0 to 1). It drives the dune shadows, the light bounced into them and the glints. A lighting kit gives you all three.
- **Dune shadows.** They come from the heightfield, not from the shadow map, and look the same at every distance. `farShadow: false` turns them off; `shadowSoften` and `shadowFarDepth` set how edges widen and shadows thin with distance; `bounce` is the sunlight bounced into them.
- **Sand.** `rippleWavelength`, `rippleStrength`; `sparkle` and `sparkleNight` (glint strength by day and by night, `setSparkle` live); `clumps` (millimetre patches close to the eye, off by default); `trample` (old footprint pits along winding trails, 0 for pristine sand).
- **Colour.** `sandColor`, `slipColor`, `bedrockColor` at creation; `terrain.setColors({ sand, slip, bedrock })` at any time with no shader rebuild (a hex number or `THREE.Color` in sRGB, or `[r, g, b]` linear). The slip-face tint follows the sand until you set it.
- **The floor.** Where the sand is under half a metre deep the floor shows: procedural cracked clay, or your scans (below). With `baseCell` under 7 cm the clay plates are real geometry near the eye (`clayRelief`).
- **A new bake, or a blend of two.** `terrain.updateField(nextMacro, nextDetail)` swaps the heights in. With `morphable: true`, `setMorphTarget(next)` and `setMorphAlpha(0..1)` blend between two macro fields with no compute; `updateField(next)` commits. `heightAt` follows the blend.

## A walker

![Ripples, old footprints and glints toward a low sun](docs/images/ripples-at-sunset.jpg)

```js
const terrain = createDuneTerrain({ renderer, macro, detail, options: { trail: true } });

// each frame
terrain.walk(player.x, player.z);                        // presses footprints into the sand behind the walker
terrain.setWalker(player.x, player.y + 0.35, player.z);  // soft shade on the ground at the walker's feet
```

Prints are kept on a small grid that follows the walker (10 cm cells, filled on the CPU, no compute pass). They fade after one to two minutes (`trailLife`, or `setTrailLife(start, end)` live: shorten it as the wind rises and prints fill in sooner). They are made wherever loose sand shows, including thin sheets of sand on the hard floor and the sand banked round rocks and plants, but not on the bare floor. They are shading only: `heightAt` does not change. `setTrail(false)` hides the trail without forgetting it.

## Your own scans

The library ships no textures, but the terrain can layer yours over the procedural surface. Textures must be repeat-wrapped with mipmaps.

```js
createDuneTerrain({ renderer, macro, detail, options: {
  detailMaps: [
    { albedo: grainTex, normal: grainNormalTex, size: 1.8 },                 // fine grain everywhere
    { albedo: tracksTex, normal: tracksNormalTex, size: 15, patchy: true },  // marks in wandering patches
  ],
  floorMaps: [
    { albedo, normal, height, size: 1.5, depth: 0.08 },   // base: its height map is real geometry underfoot
    { albedo: hardpan, size: 2, cover: 0.3 },              // later layers take over in patches
    { albedo: stones, normal: stonesN, size: 4, cover: 0.28 },
  ],
} });
```

- `detailMaps`: an albedo scan is divided by its own average, so it adds grain and marks while `setColors` still sets the hue.
- `floorMaps`: the floor takes its colour from the scans. Each layer is hex-tiled (every corner of a triangle grid gets its own turned and shifted copy, blended by height so crack edges stay crisp) and its large-scale tone is evened out when it is packed, so the repeat does not show. All layers go into two array textures (`floorSize`, default 2048), so the floor costs two samplers however many layers you pass.

![Scanned clay, two trees, shrubs and grass on a pan](docs/images/clay-pan.jpg)

## Grass, rocks, shrubs and trees

```js
import { createDuneGrass } from 'directed-desert/plants';
import { createDuneRocks } from 'directed-desert/rocks';
import { createDuneBushes, createDuneTrees } from 'directed-desert/flora';

const grass = createDuneGrass({ terrain, options: { seed: 3 } });
const rocks = createDuneRocks({ terrain, options: { seed: 3, albedo: rockScan } });   // albedo is optional
const bushes = createDuneBushes({ terrain, options: { seed: 3, barkMaps } });         // barkMaps is optional
const trees = createDuneTrees({ terrain, options: { seed: 3, barkMaps } });
scene.add(grass.mesh, rocks.mesh, bushes.mesh, trees.mesh);
```

- **Where things grow.** Grass in patches on gentle sand and as a fringe round the pans, never on slip faces. Rocks on the bare floor and along the foot of the dunes. Shrubs where the floor is within 0.9 m of the surface. Trees far apart on the bare floor.
- **Always the same place.** Placement is a hash of the world position and the seed, per tile; tiles are cached, culled against the view and drawn at three levels of detail chosen by size on screen. `count` is the number drawn this frame.
- **How many.** `amount` at creation and `setAmount(v)` live: 0 none, 1 the default; each whole unit above 1 lays the scatter again.
- **Sand banks.** Rocks, shrubs, trees and the bigger grass clumps bank sand on their downwind side (`mounds`, `sandSkirts`, `setSandSkirts(0..1.2)`).
- **Shadows.** They cast through the scene shadow map. A kit's `shadowPreset` holds budgets for each: `rocks.setShadowQuality(lighting.shadowPreset.rocks)`, and likewise `bushes`, `trees`, `grass`. Trees past the shadow map's reach lay a soft shadow shape on the ground (`farShadowFrom`; aim it with `trees.setSun`).
- **Wind.** `setWind(strength)` on grass, shrubs and trees scales their sway.
- **After the heights change** (`updateField`, a morph) call `refresh()` on every add-on.
- Far twigs thinner than a pixel are drawn wider and partly transparent so they do not shimmer (`thinBranches`): this needs a multisampled render target, which the directed kit's default 4x MSAA gives.

## Wind

```js
import { createDuneWind } from 'directed-desert/wind';

const wind = createDuneWind({ terrain, options: { strength: 1 } });   // 0 calm, 0.5 a fresh breeze, 1 strong wind, 1.5 a gale
scene.add(wind.mesh);
```

- **Plumes.** Wherever the surface turns over a brink and falls away downwind, a thin plume streams off it. At a breeze only the tall crests smoke, and only as gusts pass; in a strong wind every crest does. Brinks are found on the CPU from the heights, per cached tile; each plume is a small volume, so it reads from above, from below and along the crest, and it glows when the sun is behind it. About 0.25 ms of GPU time for 3000 plumes.
- **Streamers.** In a strong wind sand also streams along the ground in winding lines that come and go with the gusts and stop in the lee of every crest. This is drawn on the terrain: the add-on wraps the terrain material's colour node, and `dispose()` puts it back (`ground: 0` at creation leaves the material alone; `setGround(v)` scales it).
- **Dust.** `wind.step(x, y, z)` every frame lays a puff at each stride on loose sand.
- **Controls.** `setStrength(v)` live. The wind blows the way the terrain's `windDir` points (`direction` overrides it at creation). Call `refresh()` after the heights change.
- **One wind for everything** is the host's job, as the demo does it: one value sets `wind.setStrength`, the plants' `setWind`, `terrain.setTrailLife`, and the lighting kit's `setWind` and `setSandstorm`.

## Horizon and footprint decals

```js
import { createDuneHorizon } from 'directed-desert/horizon';
import { createFootprints } from 'directed-desert/tracks';

const horizon = createDuneHorizon();            // a seeded skyline of plateau and mesa, 11 km out, in the scene's fog
scene.add(horizon.mesh);                        // each frame: horizon.update(camera)

const prints = createFootprints({ terrain });   // flat decals, for trails laid in advance
scene.add(prints.mesh);
prints.trail([[0, 0], [12, -6], [30, -9]]);     // or prints.walk(x, z) each frame
```

For the walker's own prints prefer the terrain's `trail` option above: those are pressed into the sand and cross the sand banks.

## Lighting kits

The terrain is an ordinary three.js node material and imports no lighting library. A kit is one module that owns the lights, sky, fog, tone mapping and the render call:

```js
import { createRenderer, createLighting } from 'directed-desert/lighting/directed';   // or .../lighting/basic

const renderer = await createRenderer();
const lighting = createLighting({ renderer, scene, camera, options: { hour: 16 } });
```

- `lighting/directed` wraps directed-lighting: a physical sky, a day that can run by itself (`setDayMinutes`), dusk into a moonlit night with stars, heat haze (`setHeatHaze`), fog and god rays (`volumetrics`), sandstorms (`setSandstorm`), and `shadowQuality` in six tiers from `off` to `super-duper` (default `super`: four 4096 cascades to 300 m).
- `lighting/basic` is plain three.js lights and fog with no further dependency.
- Both filter the sun's shadow without per-pixel noise (`steadyShadows`), so plant shadows do not boil while the sun moves.
- To write your own, see [lighting/README.md](lighting/README.md): the contract, a skeleton, and the rules a kit must keep.

## Your own objects on the sand

- **Stand it on the ground:** `terrain.heightAt(x, z)` and `normalAt(x, z)`.
- **Put it in a dune's shadow.** The dunes are not in the shadow map, so an object behind a dune is sunlit unless you ask:

  ```js
  import { positionWorld, varying } from 'three/tsl';
  if (terrain.shadowNode) terrain.applyDuneShadow(material, varying(terrain.shadowNode(positionWorld)));
  ```

  `material` is a `MeshStandardNodeMaterial`. The helper scales the sun's light once per pixel.
- **Bank sand against it:** `terrain.sandMounds(cap, ratio)` gives a pool of low sand banks (`begin()`, `add(x, z, radius, turn, normal)`, `end()`), as the add-ons use.
- **Its own shadow** goes through the scene shadow map as usual. Use `shadowSide: THREE.FrontSide` on rounded things sunk in the ground, or a lit rim leaks along the shadow-side foot.

## Rules that are easy to break

1. **Never put per-pixel work in `receivedShadowNode`.** In three r187 it runs once per shadow cascade and per shadowed light. Use `terrain.applyDuneShadow`.
2. **A `positionNode` on an `InstancedMesh` replaces the instance transform.** One that does not start from `positionLocal` (which, in three r187, already carries the instance transform at that point) draws every instance at the origin. When in doubt, use an instanced attribute on a plain `Mesh`.
3. **The terrain's normals are world-space.** Do not pass them through `transformNormalToView`: each ring is scaled by its cell size, and the helper would scale every slope with it.
4. **Sixteen samplers a material.** Pack multi-map features into array textures, as the floor scans are.
5. **Do not draw the terrain into the shadow map**, set `lightsNode` on its material, or merge it into a static proxy: it is displaced in the vertex shader.
6. **Nothing averages a per-pixel dither** under the default 4x MSAA (there is no temporal filter), so dithered shadows and noise-jittered samples boil on screen. Use fixed sample positions.
7. **After `updateField` or a morph**, call `refresh()` on the wind and on every scatter add-on.
8. **Keep add-on meshes at the origin.** They are placed in world coordinates.
9. Changing the library: `src/` imports no package, files under `three/` import only `three/webgpu` and `three/tsl`, nothing under `three/` reads `lighting/`, no assets in `src/` or `three/`, and bump `VERSION` in `src/dunes.js` when bake output changes. `npm run size` checks most of this.

## Physical constants

| Parameter | Default | Source |
| --- | --- | --- |
| Angle of repose / relax | `34°` / `33°` | Kroy et al. (2002), Schwämmle & Herrmann (2003) |
| Flow separation shadow | `14°`, max `6 H` | Kroy et al. (2002) |
| Shear stress `A`, `B` | `3.0`, `1.5` | Lü et al. (2021) |
| Saturation length `l_sat` | Derived from `wavelength`: $x^3 + 3x = 2B/A$, $l_{\text{sat}} = x\lambda / 2\pi \approx \lambda / 19.5$ | Lü et al. (2021) |
| Ripple index & wavelength | `18`, `0.12 m` | Aeolian sand ripple index |

**Scale.** Real aeolian dunes emerge near 15 to 20 m spacing (`l_sat` about 0.95 m). For game-scale dunes of 40 m to 1.2 km, `l_sat` is derived backwards from the requested `wavelength`. The nonlinear slope rules (34° repose, 14° separation) are scale-free, so profiles and slip faces keep their proportions at any scale.

## Demo parameters

`/demo/index.html` takes URL parameters, so a view can be reproduced exactly:

| Parameter | Meaning |
| --- | --- |
| `preset`, `mode`, `seed`, `color=<hex>` | the bake (`erg` is the two-scale sand sea) and the sand colour |
| `lighting=directed\|basic`, `look`, `kit=<json>` | the lighting kit, its look, extra kit options |
| `hour`, `day=<minutes for 24 h, 0 stopped>` | time of day; the day starts stopped when `hour`, `view` or `hud=0` is given |
| `view=x,y,z,yaw,pitch,fov` | free camera: `y` above the terrain, degrees |
| `cam=x,z,yaw,pitch,dist` | orbit camera round the walker, radians |
| `wind` (0 to 3) | 0 calm, 0.6 a breeze, 1 strong (default), 1.5 a gale, 3 a full sandstorm under the directed kit |
| `shadows` (0 to 5), `volumetrics=0`, `haze=0` | shadow tier, fog and god rays, heat haze |
| `glints`, `glintsnight`, `clumps`, `skirts` | glint strength by day and night, sand clumps, sand banks |
| `plantamt`, `rockamt`, `bushamt`, `treeamt` | amounts (0 to 5) |
| `grass=0`, `rocks=0`, `bushes=0`, `trees=0`, `horizon=0` | leave a part out |
| `tex=1`, `floor=0`, `bark=0` | sand scans on, floor scans off, bark scans off |
| `walktrail=0`, `trail=x,z,x,z,...` | decal footprints in place of the pressed trail; a trail laid through waypoints |
| `hud=0` | no control window and no loading screen (for captures) |
| `terrain`, `macro`, `detail`, `windopt` (`<json>`) | extra options for the terrain, the two bakes and the wind |

`B` toggles the directed kit on and off; `F2` hides the control window.
