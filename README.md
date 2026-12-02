# directed-desert

A small, dependency-free **WebGPU desert dune terrain generator** (about 10 KB minified + gzipped) with an optional **Three.js WebGPU/TSL clipmap adapter** (about 5 KB minified + gzipped) that renders it as a sand sea: kilometre view distance, long dune shadows, wind ripples, grain and sparkle.

Dunes are baked once at load time (or on demand between game events) using a two-stage pipeline:
1. **FFT spectral seed** — sets dominant crest spacing and orientation via the gross bedform-normal rule.
2. **Continuum dune physics** (Kroy, Sauermann & Herrmann minimal model family) — Fourier-space parallel & lateral wind shear stress, 14° flow-separation shadow zones, trapezoidal sand-flux relaxation over bedrock, donor-limited conservative mass transport, and isotropic 34° angle-of-repose avalanching.

Per-frame gameplay cost is **zero compute dispatches** — only drawing the 6-level geometry clipmap with fragment-only procedural wind ripples, while CPU walking/collision samples the exact same heightfield with the exact same bilinear formula (`< 0.01 cm` CPU/GPU parity).

## Quick Start

```js
import { bakeDunes } from 'directed-desert';
import { createDuneTerrain } from 'directed-desert/three';

// 1. Bake macro + detail layers on WebGPU (or use a preset: 'transverse' | 'barchan' | 'linear' | 'star')
const macro = await bakeDunes({
  N: 1024,
  cellSize: 15.625,
  wavelength: 800,
  winds: [{ dir: 70, weight: 1 }],
  steps: 300,
  cache: true, // IndexedDB in browsers, or { load, save } in Electron
});

const detail = await bakeDunes({
  preset: 'transverse',
  N: 512,
  cellSize: 1,
  wavelength: 40,
  cache: true,
});

// 2. Mount the 6-level TSL clipmap (zero compute per frame)
const terrain = createDuneTerrain({ renderer, macro, detail, options: { detailGain: 0.4 } });
scene.add(terrain.mesh);

// Per frame:
terrain.update(camera);

// Walking / collision (plugs directly into a ground(x, z) walker or physics heightfield collider):
const y = terrain.heightAt(x, z);
const [nx, ny, nz] = terrain.normalAt(x, z);
const { slip, ripple } = terrain.maskAt(x, z);
const colliderPatch = terrain.sampleChunk(x - 16, z - 16, 32, 33);
```

## Features

- **Zero runtime dependencies** in core (`src/` never imports `three`); zero shipped textures or data files.
- **No `float32-filterable` required**: `R32F` heights are read via 4-tap `textureLoad` manual bilinear filtering (uses 0 sampler slots); normals, slip-face mask, and ripple mask pack into one `RGBA8` texture.
- **Two bake modes**:
  - `mode: 'physics'` — full continuum simulation supporting `transverse`, `barchan`, `linear` (bimodal seif), and `star` (4-wind pyramidal) dunes.
  - `mode: 'fast'` — spectral seed + 3-iteration downwind skew + avalanche (~50 ms at `1024²`).
- **Bounded desert patches between biomes**: pass `periodic: false`, `origin: [x0, z0]`, and `flatMask: makePatchMask(N, 0.12)` so dunes feather smoothly to `flatHeight` at patch edges and `heightAt(x, z)` returns `null` outside the patch.
- **Town / road flat pads & vegetation**: pass `flatMask`, `stabilityMask`, `supplyMask`, or a custom `bedrock` heightfield before baking so dunes form organically around roads and settlements.
- **Event-driven dune evolution & smooth morphing**:
  - `evolveDunes(field, { winds, steps, flatMask })` continues physics from an existing bake (e.g., burying a road after a sandstorm).
  - `rebakeRegion(field, { x, z, radius, feather }, opts)` updates only a circular region with smooth feathering, leaving outside cells bit-identical.
  - Enable `options.morphable: true` on `createDuneTerrain` to blend between two states via `setMorphTarget(next)` and `setMorphAlpha(0..1)` with zero compute per frame, then commit with `updateField(next)`.
- **Caching**: pass `cache: true` (browser IndexedDB) or `cache: { load(key), save(key, arrayBuffer) }` (Electron/Node file store) keyed by a deterministic hash of options, masks, and `VERSION`.

## A sand sea at two scales

Big dunes come from a coarse macro bake, small dunes from a tiling detail bake that rides on the macro's windward slopes:

```js
const macro = await bakeDunes({ preset: 'transverse', N: 1024, cellSize: 4, wavelength: 480, sandDepth: 25, supplyNoise: [3, 0.3, 1.5], smooth: 6 });
const detail = await bakeDunes({ preset: 'transverse', N: 512, cellSize: 1, wavelength: 40 });
const terrain = createDuneTerrain({ renderer, macro, detail, options: { baseCell: 0.5, levels: 8, grid: 256, detailGain: 0.6, windDir: 70 } });

// per frame
terrain.update(camera);
terrain.setSun(sunDirection);   // unit vector toward the sun: drives kilometre-long dune shadows and grain sparkle
```

`levels` and `grid` set the view distance and mesh density (each level doubles the reach; this setup draws 8 km). `smooth` rounds the grid staircase off crest lines (worth it on coarse cells seen from a distance). `wavelength` is the final crest spacing: dunes coarsen as they mature, and the bake compensates for it.

## A walker in the sand

```js
const terrain = createDuneTerrain({ renderer, macro, detail, options: { trail: true } });

// per frame
terrain.walk(player.x, player.z);                        // presses footprints into the sand behind the walker
terrain.setWalker(player.x, player.y + 0.35, player.z);  // soft shade on the ground at the walker's feet
```

Footprints are kept on a small grid that follows the walker (filled on the CPU, no compute pass). They fade after a minute or two (`trailLife`) and are made wherever loose sand shows, including the thin sheets of sand lying on the hard floor, but not on the bare floor itself. They are shading only: `heightAt` does not change.

Single grains glint in the sun out to about 45 m, and not in any shadow: `sparkle` sets how strongly by day and `sparkleNight` under the moon (1 is 100%; the defaults are 0.9 and 1.5; `setSparkle(day, night)` at run time, 0 for none). Pass how dark it is, 0 by day to 1 at night, as the third argument of `setSun` (the lighting kits report it as `lighting.dark`) and the strength moves from one to the other. `clumps` (off by default) adds millimetre-scale patches of colour and slope close to the eye.

## Photo detail (optional, supplied by you)

The library ships no textures, but the adapter can layer your own scanned detail over the procedural sand:

```js
createDuneTerrain({ renderer, macro, detail, options: {
  detailMaps: [
    { albedo: grainTex, normal: grainNormalTex, size: 1.8 },                 // fine grain everywhere
    { albedo: tracksTex, normal: tracksNormalTex, size: 15, patchy: true },  // tracks and footprints in patches
  ],
} });
```

An albedo map is divided by its own average, so it adds grain and marks while `setColors` still sets the hue. Textures must be repeat-wrapped with mipmaps. The demo uses two CC0 scans from [Poly Haven](https://polyhaven.com) (`aerial_sand`, `dense_sand`), downloaded by `npm run assets` into the gitignored `demo/assets/`; they are off by default, and `tex=1` turns them on.

## Scanned floor (optional, supplied by you)

Where the sand runs out, the floor between the dunes can use your own scanned materials, layered:

```js
options: {
  floorMaps: [
    { albedo, normal, height, size: 1.5, depth: 0.08 },  // base: cracked clay; its height map is real geometry underfoot
    { albedo: hardpan, size: 2, cover: 0.3 },             // takes over in patches
    { albedo: stones, normal: stonesN, size: 4, cover: 0.28 },
  ],
}
```

The tile repeat does not show: each layer is hex-tiled (every corner of a triangle grid gets its own randomly turned and shifted copy of the scan, blended by height so crack edges stay crisp). The adapter packs all layers into two array textures, so the floor uses two samplers however many layers you pass (`floorSize`, default 2048, sets their resolution). Without `floorMaps` the floor is procedural cracked clay. The demo uses three CC0 Poly Haven scans (`mud_cracked_dry_03`, `sandstone_cracks`, `dry_ground_rocks`) from `npm run assets`; `floor=0` turns them off.

## Rocks

```js
import { createDuneRocks } from 'directed-desert/rocks';
const rocks = createDuneRocks({ terrain, options: { albedo: rockScan } }); // albedo is optional
scene.add(rocks.mesh);
// each frame: rocks.update(camera);
```

Stones from pebbles to the odd boulder, scattered in fields on the bare floor between the dunes (where `terrain.sandDepthAt(x, z)` is near zero), the same rock always in the same place. Shapes are built in code; pass a rock scan as `albedo` for the surface.

## Bushes and dead trees

```js
import { createDuneBushes, createDuneTrees } from 'directed-desert/flora';
const bushes = createDuneBushes({ terrain }), trees = createDuneTrees({ terrain });
scene.add(bushes.mesh, trees.mesh);
// each frame: bushes.update(camera); trees.update(camera);
```

Twiggy shrubs in stands on thin sand and the floor between the dunes, and dark, leafless trees standing far apart on the bare floor. Every plant is grown in code. `amount` (and `setAmount`, 0 to 2) sets how many, as on the rocks and the grass.

## Grass tufts

`directed-desert/plants` scatters desert grass around the camera: instanced clumps built in code (no assets), placed deterministically from world position and a seed, in patches, never on slip faces or steep sand. They cast shadows and sway.

```js
import { createDuneGrass } from 'directed-desert/plants';

const grass = createDuneGrass({ terrain, options: { seed: 3 } });
scene.add(grass.mesh);
// per frame
grass.update(camera);
```

## Distant escarpment

`directed-desert/horizon` adds the hazy line of plateau and mesa that closes most real desert horizons: a seeded skyline on a ring 11 km out that follows the camera and takes the scene's fog.

```js
import { createDuneHorizon } from 'directed-desert/horizon';

const horizon = createDuneHorizon();
scene.add(horizon.mesh);
horizon.update(camera);   // per frame
```

## Footprints

`directed-desert/tracks` keeps a ring buffer of footprint decals on the sand:

```js
import { createFootprints } from 'directed-desert/tracks';

const prints = createFootprints({ terrain });
scene.add(prints.mesh);
prints.walk(player.x, player.z);                 // each frame: a left or right print every stride
prints.trail([[0, 0], [12, -6], [30, -9]]);      // or lay a whole trail through waypoints
```

## Wind

`directed-desert/wind` blows sand off the crests and along the ground. Wherever the surface turns over a brink and falls away downwind, a thin plume streams off it: dense and low where it leaves, thinner and deeper over the slip face, with threads travelling through it, gusts crossing the field, and a glow when the sun is behind it.

```js
import { createDuneWind } from 'directed-desert/wind';

const wind = createDuneWind({ terrain, options: { strength: 0.6 } });   // 0 calm, 0.5 a fresh breeze, 1 strong wind, 1.5 a gale
scene.add(wind.mesh);
// each frame:
wind.update(camera);
wind.setSun(lighting.sunDirection, lighting.sunColor);
```

At a breeze only the tall crests smoke, and only as gusts pass; in a strong wind every crest does. The wind blows the way the terrain's `windDir` points (`direction` overrides it). Brinks are found on the CPU from `terrain.heightAt`, per cached tile, so the same place always has the same plume; each plume is a small volume whose pixels work out how much sand their line of sight crosses, so it reads from above, from below and along the crest. `setStrength(v)` changes it live; call `refresh()` after `updateField` or a morph. It costs about 0.25 ms of GPU time for some 3000 plumes.

In a strong wind the sand also streams along the ground: a pale layer a hand's breadth deep, gathered into long winding streamers that run downwind, come and go with the gusts and stop in the lee of every crest. It is faint underfoot and a flowing haze at a grazing view. This part is drawn on the terrain itself: the add-on wraps the terrain material's colour node and `dispose()` puts the old one back (`ground: 0` in the options leaves the material alone; `setGround(v)` scales it). Footprints fill in sooner in a wind if you shorten their life with it: `terrain.setTrailLife(start, end)`, as the demo does. Call `wind.step(x, y, z)` with the walker's feet every frame and each stride kicks up a faint puff of dust that drifts off downwind.

## Colour

Dune colours are live uniforms. Recolour at any time with no shader rebuild:

```js
terrain.setColors({ sand: 0xcc8448 });          // hex or THREE.Color (sRGB), or [r, g, b] linear 0..1
terrain.setColors({ slip: [0.5, 0.3, 0.15], bedrock: 0x3a322c });
```

The slip-face tint follows the sand colour until you set `slip` yourself (at creation with `slipColor`, or later).

## Lighting kits

The terrain is an ordinary three.js node material and never imports a lighting library. Lighting is a
plugin: one file per kit in `lighting/`, all with the same small contract (`createRenderer`, and
`createLighting` returning `update`, `render`, `setHour`, `sunDirection`, `dispose`).

- `directed-desert/lighting/directed` wraps [directed-lighting](https://github.com/directed-games/directed-lighting)
  (optional peer dependency, installed from GitHub pinned to a commit). Its default look is clear desert
  air under the kit's physical sky with no colour grade; pass `look: 'desert-cinema'` or another kit
  theme (applied on the physical sky), a look object, or `'none'` for the kit's bare defaults.
- `directed-desert/lighting/basic` is plain three.js lights and fog, with no extra dependency.

To use your own lighting, write one file with the same exports and load it instead. See
[lighting/README.md](lighting/README.md) for the contract and a skeleton.

## Physical Constants & Scale Note

| Parameter | Default | Source |
| --- | --- | --- |
| Angle of repose / relax | `34°` / `33°` | Kroy et al. (2002), Schwämmle & Herrmann (2003) |
| Flow separation shadow | `14°`, max `6 H` | Kroy et al. (2002) |
| Shear stress `A`, `B` | `3.0`, `1.5` | Lü et al. (2021) |
| Saturation length `l_sat` | Derived from `wavelength`: $x^3 + 3x = 2B/A$, $l_{\text{sat}} = x\lambda / 2\pi \approx \lambda / 19.5$ | Lü et al. (2021) |
| Ripple index & wavelength | `18`, `0.12 m` | Aeolian sand ripple index |

**Scale note:** Real aeolian dunes emerge near `15–20 m` spacing (`l_sat ≈ 0.95 m`). For game-scale macro dunes (`40 m` to `1.2 km`), `directed-desert` derives `l_sat` backwards from the requested `wavelength`. Because the nonlinear slope rules (`34°` repose, `14°` flow separation) are scale-free, dune profiles and slip faces preserve their realistic proportions across scales.

## Development & Tests

```sh
npm install
npm run size          # Check gzip budgets (core <= 16 KB, adapter <= 16 KB) & import/asset guards
npm run test:webgpu   # Run all 12+ acceptance tests headlessly in Chrome/Edge with WebGPU
npm run serve         # Serve demos & test page on http://127.0.0.1:8788
npm run shots -- --refs <dir>   # Render the fixed shots in tools/shots.json beside your reference photos (.cache/shots/index.html)
npm run assets                  # Fetch the demo's optional CC0 sand scans into demo/assets/ (checksum-verified)
npm run blind -- --refs <dir>   # Build a photo-or-render quiz from those renders and photos (.cache/shots/blind.html)
```

Demo pages (via `npm run serve`):
- `/demo/index.html` — walkable 3D WebGPU desert with a control window (top right, F2 hides it; every control has a (?) note saying what it changes): preset, mode (physics or fast), seed and sand colour with in-place re-bake; time of day, with a day that runs by itself and can be stopped; amounts of rocks, bushes, trees and grass; sand skirts, clumps and glints by day and by night; wind; shadow quality, fog and god rays. URL parameters make a view reproducible: `preset`, `mode`, `seed`, `lighting=directed|basic`, `look`, `hour`, `day=<minutes for a full day, 0 for stopped>` (the day starts stopped when `hour`, `view` or `hud=0` is given, and at 12 minutes otherwise), `glints=` and `glintsnight=` (0 to 3), `wind=` (0 calm, 0.6 a breeze, 1 strong wind and the default, 1.5 a gale, up to 3: a full sandstorm under the directed kit), `clumps=`, `skirts=`, `shadows=`, `volumetrics=0`, `walktrail=0`, `color=<hex>`, `hud=0`, `grass=0`, `horizon=0`, `trail=x,z,x,z,...`, `cam=x,z,yaw,pitch,dist` (orbit, radians), `view=x,y,z,yaw,pitch,fov` (free camera, y above terrain, degrees), `kit=<json>` (extra lighting-kit options). `B` toggles the directed kit on and off.
- `/demo/gallery.html` — 5-panel preset & mask gallery (`transverse`, `barchan`, `linear`, `star`, flat/stabilised masks)
- `/demo/heightmap.html` — plain 2D heightmap / mask inspector for fast mode
- `/test/index.html` — interactive WebGPU acceptance test runner

Cross-platform determinism check (Windows D3D12 vs. macOS Metal):
```sh
node tools/determinism.mjs bake-win.f32 bake-mac.f32
```

## License

MIT © 2026 IDNN Productions
