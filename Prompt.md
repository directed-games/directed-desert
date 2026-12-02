# Dune field generator: research, engineering plan and build prompt

Dec 1, 2026 · @Jacek

## Summary and decisions

Build a two-stage generator. An FFT spectral seed sets dune spacing and crest orientation, then a short run of a continuum dune model (the Kroy, Sauermann and Herrmann "minimal model" family) adds the gentle windward ramp, slip faces, crest defects and dune type. It runs once per tile at load time in WebGPU compute, reads the heightfield back to the CPU for walking, and costs nothing per frame beyond drawing the terrain and a procedural ripple shader.

1. Bake once and keep the terrain static during play. Real dunes move metres per year: a 9 m barchan at Laâyoune moves about 32 m/yr ([Sauermann et al.](https://comptes-rendus.academie-sciences.fr/physique/item/10.1016/S1631-0705%2802%2901311-7.pdf)). Per-frame migration buys nothing a player can see and breaks collision.
2. Use continuum physics, not cellular automata. The model's shear-stress step is a multiplication in Fourier space, so it reuses the seed's FFT. Werner-style slab automata move random slabs one at a time, which races on a GPU, and Werner himself said his profiles come out too symmetric ([Momiji et al. 2000](https://core.ac.uk/download/192059828.pdf)).
3. The FFT seed only skips the slow start. From white noise the physics needs many steps to pick a wavelength. A band-passed seed at the target spacing and orientation skips that linear phase and leaves the physics the nonlinear shaping.
4. Dune spacing is an art parameter. The physics selects a wavelength of about 19.5 saturation lengths, which on Earth means 15 to 20 m dunes. Game dunes need 40 m to 1 km spacing, so the module derives the saturation length from the target spacing. The slope rules (34° repose, 14° flow separation) do not depend on scale, so shapes survive the rescale.
5. Three layers: macro dunes from a coarse global bake, detail dunes from a tileable 1 m bake, and ripples in the fragment shader only. Collision uses macro plus detail. Ripples are visual.
6. The core has no three.js dependency. It takes an injected GPUDevice or requests its own, and returns Float32Arrays. A thin adapter turns those into textures and a clipmap mesh. This keeps the core small and insulated from three.js API churn.
7. Electron ships Chromium, so WebGPU is available on Windows (D3D12) and macOS (Metal). No WebGL fallback. A CPU reference implementation exists for tests only.
8. A "fast mode" (seed, downwind skew, avalanche) ships first and is usable alone for transverse and linear dunes. Barchans and star dunes need physics mode.

How the techniques you listed end up:

| Technique | Verdict | Where it lands |
| --- | --- | --- |
| FFT band-passed spectrum | Keep | Seed for every layer, and the measurement oracle in tests |
| Linear stability / shear stress in Fourier space | Keep | Physics mode, the main shaping step |
| Thermal / talus relaxation at the angle of repose | Keep | Avalanche pass, every step and at the end |
| Phase distortion / skew for asymmetry | Keep, as advection along the wind | Fast mode only. A sawtooth remap of noise breaks wherever crest orientation varies |
| Domain-warped directional noise | Keep, small | Ripple crests in the shader. Too symmetric and defect-free for dunes |
| 1/f fractal FFT heightmaps | Minor | Bedrock and very low-frequency undulation only. Gives hills, not dunes |
| Werner / Nishimori cellular automata | Drop from runtime | Optional offline cross-check of dune-type presets |
| Climate and aridity models | Replace with authored maps | Wind rose, sand supply and stabilisation maps as inputs |

## Spectral analysis of real dune fields

The field method is a windowed 2D FFT: cut a DEM or image into tiles, transform each, and read the most energetic peak. Its radius gives the dominant wavelength and its angle gives the crest orientation ([Lefebvre et al. 2011](https://epic2-clone.awi.de/25619/8/SP64_781-785_A.Lefebvre-a.pdf), [Wang et al.](https://bohrium.dp.tech/paper/arxiv/61c8ecfe5244ab9dcb8a61cf)). Superimposed crest sets appear as separate peaks and can be isolated with wedge ("pie-slice") filters in frequency space ([aerial-photo study](https://goobi.tib.eu/viewer/fulltext/842148353/212)).

Migration is measured by cross-correlating repeat surveys. In a flattened 100 m by 75 m plot in the Tengger Desert, one transect shifted 3.25 m in 18 days, matching the phase velocity predicted at the fastest-growing wavelength ([Lü et al. 2021](https://arxiv.org/abs/2106.13117)). Sentinel-1 radar extends this to multi-year series over whole fields ([Boemke et al.](https://publications.rwth-aachen.de/record/957986/files/957986.pdf)).

What the module takes from this:

- The seed spectrum uses the same four numbers the measurement returns: peak wavenumber k0 = 2π/λ, orientation, radial bandwidth and angular spread.
- The same windowed spectrum becomes the test oracle. Every bake is analysed, and the measured wavelength and orientation must match what was requested.
- Optional calibration: run the analyser on a public lidar DEM of a dune field whose look you want, and save its peak, bandwidth and spread as a preset.

## Linear stability and the continuum model

Dunes grow because wind shear stress peaks slightly upwind of a crest, so sand erodes on the windward side and lands past the crest. Sand flux needs a distance, the saturation length l\_sat, to catch up with the wind, and that lag damps short wavelengths. Together they select a fastest-growing wavelength.

Shear stress perturbation over a surface h, in Fourier space, with wind along unit vector w and k∥ = k·w ([Kroy, Sauermann and Herrmann 2002](https://arxiv.org/abs/cond-mat/0203040), eq. 12, written in the A, B convention used by Lü et al.):

```latex
\hat\tau_\parallel(\mathbf{k}) = \frac{A\,k_\parallel^2 + i\,B\,k_\parallel\,|k_\parallel|}{|\mathbf{k}|}\,\hat h(\mathbf{k}), \qquad \hat\tau = \tau/\tau_0 - 1
```

Flux relaxes to its saturated value over l\_sat, and the surface follows mass conservation:

```latex
l_{sat}\,\partial_\parallel q = q_{sat}(\tau) - q, \qquad \partial_t h = -\nabla\cdot\mathbf{q}
```

Linearising gives the growth rate of each wavenumber, which Lü et al. checked against 42 months of laser scans in the Tengger Desert ([Lü et al. 2021](https://arxiv.org/abs/2106.13117)):

```latex
\sigma(k) = Q\,k^2\,\frac{B - A\,k\,l_{sat}}{1 + (k\,l_{sat})^2}
```

Their field values: A = 3 ± 1, B = 1.5 ± 0.5, l\_sat = 0.95 ± 0.2 m. A wavelength of about 15 m emerged from flat sand, with a neutral (non-growing) wavelength near 9 m. Predicted λ\_max was 14.6 m with best-fit coefficients and 18.5 m with the measured ones. Kroy's paper uses A = 4 and a B of 0.25 in his own convention, which is an imaginary coefficient of 1 here. Across Earth, the initial dune wavelength averages about 20 m ([Claudin and Andreotti 2006](https://arxiv.org/abs/cond-mat/0603656)).

Derived here for the generator: setting dσ/dk = 0 with x = k·l\_sat gives x³ + 3x − 2B/A = 0. For B/A = 0.5, x ≈ 0.322, so λ\_max ≈ 19.5 l\_sat. With l\_sat = 0.95 m that is 18.5 m, which matches the paper. The generator runs this backwards: l\_sat = x·λ\_target / 2π.

The nonlinear parts that linear theory leaves out, from Kroy et al. and [Schwämmle and Herrmann 2003](https://arxiv.org/abs/cond-mat/0304695):

- Slip faces. Lee slopes avalanche above the angle of repose, quoted as 32 to 35° and set to 34° in both models, and relax to slightly less.
- Flow separation. Behind a brink the flow detaches and shear stress inside the bubble is zero. Kroy fits the separating streamline with a cubic whose steepest slope is 14°, reattaching about 6 dune heights downwind.
- Lateral shear. Schwämmle and Herrmann add a lateral stress component proportional to k∥k⊥ ĥ, which shapes barchan horns. The extracted formula is garbled in the PDF, so the build treats it as a tunable option.
- Migration speed scales with 1/L in Kroy's model, not 1/H as Bagnold proposed. This does not matter for a static bake.

## Cellular automata: reference only

Cellular automata stay out of the shipped module. They are a good offline cross-check, but they fit a GPU badly and need the same shear-stress physics to look right.

Werner's 1995 model picks a random sand slab, hops it a fixed distance downwind (typically 5 cells), and deposits it with probability p\_s on sand or p\_d on bare ground, where p\_d < p\_s. A slab that does not stick hops again. Shadow zones in the lee trap slabs, and avalanches restore the angle of repose ([Kok et al. 2012 review](https://arxiv.org/abs/1201.4353)). Common variants define the shadow as anything less than 15° below a crest ([UChicago lab notes](https://sseh.uchicago.edu/doc/geos_38600_lab_3.pdf)). With a few parameters it produces barchans, transverse ridges and star dunes. Its cross-sections are more symmetric than real dunes, and the usual fix is to add wind speed-up over the topography ([Momiji et al. 2000](https://core.ac.uk/download/192059828.pdf)).

ReSCAL (Narteau et al. 2009) is the research-grade successor. It couples a 3D automaton to a lattice-gas flow model and sets its length and time scales from superimposed bedforms ([Narteau et al. 2009](https://www.ipgp.fr/~narteau/papers/P21.pdf), [Rozier and Narteau](https://www.ipgp.fr/~narteau/papers/P32.pdf)).

Why not run either here. Werner's update is random and sequential. Run in parallel, many slabs land on the same cell at once, so writes need atomics and results depend on thread order, which kills determinism. And once you add wind speed-up to fix the symmetry, you are computing the same shear field the continuum model gets from one FFT.

## Wind regime, sand supply and climate

Dune type comes mostly from two inputs, wind directionality and the amount of sand available ([Wasson and Hyde 1983, via Kok et al.](https://arxiv.org/abs/1201.4353)). Both become bake parameters, so dune type is an output of the physics, not a separate code path.

| Wind regime | Low sand supply | High sand supply |
| --- | --- | --- |
| One dominant direction | Barchans | Transverse ridges |
| Two directions | Linear dunes that elongate along the resultant sand flux ("fingering mode") | Ridges at the orientation that maximises gross transport normal to the crest ("bed instability mode") |
| Many directions | Star dunes | Star dunes |

The two bimodal orientations can be close to perpendicular, and a field switches between them when sand supply changes ([Courrech du Pont et al. 2014](https://www.ipgp.fr/~narteau/papers/P37.pdf), [Gadal et al. 2019](https://arxiv.org/abs/1901.09597)). For the high-supply case, the gross bedform-normal rule of Rubin and Hunter picks the crest angle α that maximises Σ wᵢ |sin(θᵢ − α)| over the winds θᵢ with transport weights wᵢ ([Gao et al.](https://www.ipgp.fr/~narteau/papers/P41.pdf)). The seed uses that angle.

Size has a ceiling. Giant dunes stop growing when their spacing approaches the depth of the atmospheric boundary layer, which explains observed spacings from 300 m on coasts to 3.5 km ([Andreotti et al. 2009](https://www.nature.com/articles/nature07787)). That range bounds the macro layer.

Climate becomes authoring data, not a simulation. Sand seas sit where descending subtropical air and rain shadows keep things dry, and moisture and vegetation reduce sand mobility. A climate model would only ever feed three numbers per region into this module, so author those directly:

- a wind rose (directions and transport weights) per region
- a sand supply map, which sets barchan versus transverse versus linear
- a stabilisation map (moisture, vegetation, crust) that scales down transport

## Numbers to build with

Every constant in the build prompt comes from this table. Anything marked art is a game choice, not physics.

| Quantity | Measured or modelled value | Module default | Source |
| --- | --- | --- | --- |
| Angle of repose | 32 to 35°, 34° in models | Avalanche above 34°, relax to 33° | [Kroy 2002](https://arxiv.org/abs/cond-mat/0203040), [Schwämmle 2003](https://arxiv.org/abs/cond-mat/0304695) |
| Flow separation slope | 14° (Kroy), 15° (Werner variants) | 14° shadow ray | [Kroy 2002](https://arxiv.org/abs/cond-mat/0203040) |
| Separation bubble length | Reattaches about 6 H past the brink | Caps the shadow ray | [Kroy 2002](https://arxiv.org/abs/cond-mat/0203040) |
| Shear coefficients A, B | A = 3 ± 1, B = 1.5 ± 0.5 (field); 1.96 and 0.96 (best fit) | A = 3, B = 1.5 | [Lü 2021](https://arxiv.org/abs/2106.13117) |
| Saturation length | 0.95 ± 0.2 m (Tengger) | Derived from target spacing | [Lü 2021](https://arxiv.org/abs/2106.13117) |
| Fastest-growing wavelength | ≈ 19.5 l\_sat when B/A = 0.5 | l\_sat = 0.322 λ / 2π | Derived from Lü's σ(k) |
| Wavelength at onset | 14 to 15 m (Tengger), about 20 m Earth average | Reference for the stability test | [Lü 2021](https://arxiv.org/abs/2106.13117), [Claudin 2006](https://arxiv.org/abs/cond-mat/0603656) |
| Windward slope, transverse dunes | About 10°; 6° with H/L = 0.08 ± 0.02 at Lençóis | Test band 4 to 15° | [Gao et al.](https://www.ipgp.fr/~narteau/papers/P43.pdf), [Lençóis survey](https://arxiv.org/abs/cond-mat/0410178) |
| Giant dune spacing | 300 m to 3.5 km | Macro layer 600 m to 1.2 km (art) | [Andreotti 2009](https://www.nature.com/articles/nature07787) |
| Barchan migration | 32 m/yr for a 9 m dune | Static terrain | [Sauermann et al.](https://comptes-rendus.academie-sciences.fr/physique/item/10.1016/S1631-0705%2802%2901311-7.pdf) |
| Sand flux | 18.4 m²/yr (Tengger) | Sets the time unit only | [Lü 2021](https://arxiv.org/abs/2106.13117) |
| Ripple index (wavelength / height) | 15 to 20, 18 for sand ripples | Ripple height = wavelength / 18 | [Ripple model paper](https://personal.math.ubc.ca/~njb/Research/ripples.pdf) |
| Ripple wavelength | A few cm up to metres for megaripples | 0.12 m (art) | [Ripple model paper](https://personal.math.ubc.ca/~njb/Research/ripples.pdf) |
| Werner hop length | 5 cells | Not used at runtime | [Kok 2012](https://arxiv.org/abs/1201.4353) |

## Architecture

&#91;embedded content: bake pipeline · one seed, two modes, one heightfield, two consumers\]

Both modes start from the same spectral seed and end in one heightfield. The CPU height query and the vertex shader read the same arrays with the same bilinear rule, so feet and pixels agree.

## Budgets

The per-frame budget is almost entirely the terrain draw, because nothing simulates during play. These are targets for the build to measure against, not measured numbers. "Mid" means an RTX 3070-class GPU; "low" means RTX 2060-class or a base M-series Mac. Measure on both a Windows (D3D12) and a macOS (Metal) machine.

| Item | Budget | How it is measured |
| --- | --- | --- |
| Core module (seed, FFT, physics, readback, analyser) | ≤ 10 KB minified + gzipped | tools/size.mjs |
| three.js adapter (clipmap, material, height query) | ≤ 6 KB minified + gzipped | tools/size.mjs |
| Runtime dependencies | None in core; three as a peer in the adapter | package.json |
| Shipped assets | 0 bytes; everything derives from a seed | Repo check |
| Fast-mode bake, 1024² | ≤ 150 ms mid | Wall clock to readback complete |
| Physics bake, 512² detail tile, 400 steps | ≤ 1 s mid, ≤ 2.5 s low | Same |
| Physics bake, 1024² macro, 300 steps | ≤ 3 s mid, ≤ 8 s low, then cached | Same |
| Per-frame terrain compute | 0 ms | No compute dispatches after bake |
| Terrain draw with ripples, 1440p | ≤ 1.0 ms mid, ≤ 2.0 ms low | timestamp-query where available |
| CPU heightAt(x, z) | ≤ 0.2 µs per call | 1 M call benchmark |
| Memory, macro 1024² + detail 512² | About 5 MB of Float32 on CPU, the same on GPU, plus RGBA8 masks | Arithmetic |

## Three.js integration and walking

The adapter turns baked arrays into a clipmap mesh with TSL displacement and a sand material, and exposes a CPU height function that uses the same formula as the vertex shader. That shared formula is what keeps a player's feet on the sand.

```js
import { bakeDunes } from './src/dunes.js'            // no three.js inside
import { createDuneTerrain } from './three/dunes-three.js'

const macro  = await bakeDunes({ N: 1024, cellSize: 15.625, wavelength: 800, winds: [{ dir: 70, weight: 1 }] })
const detail = await bakeDunes({ N: 512,  cellSize: 1,      wavelength: 40,  winds: [{ dir: 70, weight: 1 }] })

const terrain = createDuneTerrain({ renderer, macro, detail })
scene.add(terrain.mesh)
// per frame: terrain.update(camera)   (recentres clipmap rings, no compute)
// gameplay:  terrain.heightAt(x, z), terrain.normalAt(x, z), terrain.sampleChunk(x0, z0, size, res)
```

Rendering:

- Geometry clipmap: 6 nested ring grids of 128 × 128 quads, spacing doubling per level, snapped to the camera, with vertex morphing near each ring edge to hide cracks.
- Heights live in R32F textures read with four textureLoad taps and manual bilinear filtering. Float32 filtering is an optional WebGPU feature, so the build must not depend on it. Normals, a slip-face mask and a ripple-strength mask are baked into one RGBA8 texture with normal filtering.
- Ripples are a fragment-only normal perturbation. Crests run across the local wind projected onto the slope, wander and fork via low-frequency phase warping, vanish on slip faces (avalanche faces carry grain flows, not ripples), and fade out when they shrink below a few pixels on screen.

Walking:

- heightAt and normalAt sample the same arrays with the same bilinear and wrap rules as the shader. Ripples are excluded from collision.
- sampleChunk exports a Float32Array patch for a physics engine's heightfield collider around the player.
- Slip faces top out at 34°, under the 45° limit most character controllers use, so all sand stays walkable. Sliding on slip faces is a gameplay option the slip mask makes easy.

World scale, using a 16 km world like Overloaded's as the example:

- Macro: one 1024² bake over the whole area, 15.6 m cells, 600 m to 1.2 km spacing. At 800 m spacing l\_sat is about 41 m, 2.6 cells, which is the minimum the physics needs.
- Detail: a 512² bake at 1 m cells and 25 to 60 m spacing, tiled across the world and faded out on bedrock, flat pads and interdune flats.
- Flat pads: a flatMask input forces bedrock and no sand under towns and roads such as Khairos before the bake, so the dunes form around them.
- Cache: bake on first launch, then store the arrays under a hash of the options and module version (IndexedDB in a browser, a file through an injected hook in Electron).

## Milestones

Seven milestones, each ending at a test page you can open. M2 alone gives you usable transverse dunes, so the project pays off before the physics is done.

| # | Deliverable | Exit criteria (test numbers below) |
| --- | --- | --- |
| M1 | Scaffolding, seeded RNG, GPU FFT, spectral seed, spectrum analyser, size script | 1, 2, 3, 12 pass |
| M2 | Fast mode: downwind skew, avalanche, normals and masks, readback, heightAt | 5, 9, 11 pass; transverse dunes visible in a plain heightmap viewer |
| M3 | Physics mode: shear kernel, shadow, saturated flux, flux relaxation, bedrock, conservative update | 4, 6, 7, 8 pass |
| M4 | Wind cycles, sand supply, stabilisation and flat masks, four presets (transverse, barchan, linear, star) | 8 per preset; a gallery page of all presets |
| M5 | three.js adapter: clipmap, TSL material with ripples, height query, collider chunks, walkable demo | 10, 11 pass; walking a capsule across a 1 km field with no floating or sinking |
| M6 | Macro plus detail composition, flat pads, caching | Cross the whole macro tile with no seams; second launch skips the bake |
| M7 | Size and performance pass on both machines | 11 and 12 within budget on Windows and macOS |

## Acceptance tests

Test 4 is the one that matters most: it proves the shear kernel has the right signs and the physics reproduces the field-validated growth curve. A sign error there still produces plausible-looking bumps, so eyeballing will not catch it.

| # | Test | Pass threshold |
| --- | --- | --- |
| 1 | FFT round trip at N = 256, 512, 1024; GPU against a CPU reference DFT at 64² | Max error < 1e-4 of max magnitude |
| 2 | Analyser on the seed | Wavelength within 5%, orientation within 3° of request |
| 3 | Tileability | heightAt(x, z) equals heightAt(x + N·cell, z) exactly; gradient statistics across the seam match the interior |
| 4 | Linear stability: 1 mm noise, avalanche, shadow and slope coupling off, 50 steps, growth rate per wavenumber along the wind | Peak within 10% of predicted λ\_max; negative growth above k = B / (A l\_sat) |
| 5 | Slopes after bake | Max slope ≤ tan 34° + 0.01; transverse preset has ≥ 5% of cells between 28° and 34° |
| 6 | Asymmetry on transverse preset | Median windward slope 4 to 15°; median lee slope ≥ 25° |
| 7 | Mass conservation | Sand volume drift < 0.1% with unlimited sand, < 1% with bedrock exposed |
| 8 | Analyser on final output | Wavelength within 15% of target; orientation within 5° of the bedform-normal rule |
| 9 | Determinism | Same seed on the same machine is bit identical; Windows vs macOS RMS difference reported |
| 10 | CPU vs GPU heights at 10,000 random points | Within 1 cm |
| 11 | Performance | Every row of the budget table printed and compared |
| 12 | Size | Core ≤ 10 KB, adapter ≤ 6 KB minified + gzipped |

## Risks and open questions

The biggest risk is that the same seed bakes slightly different dunes on D3D12 and Metal. Pattern-forming physics amplifies float rounding differences over hundreds of steps, which matters if quests, props or saves reference dune positions.

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Cross-backend divergence | Props float or sink on one platform | Test 9 measures it. If large, bake the macro layer on a dev machine and ship it (about 2 MB as 16-bit), keeping runtime bakes for detail tiles only |
| Grid-scale noise or instability in physics mode | Checkerboard artefacts, blow-ups | Spectral low-pass in the shear kernel, fixed small dt chosen by test 4 and 7 |
| Detail tile repetition across a large world | Visible 512 m pattern from the air | Fade by sand supply and macro slope; optionally a second tile with a different cell size |
| Scale cheat | 800 m dunes from a model calibrated on 15 m dunes | Slope rules are scale-free; accept it and say so in the docs |
| Brinks are sharp edges | Far LOD rings smooth away crests | Morph to the slip mask, or bias LOD error near brinks |
| three.js TSL API churn | Adapter breaks on upgrade | Pin the three.js version; keep everything three-specific in one file |
| Lateral shear formula unverified | Barchan horns look off | Behind a flag, tuned visually against the barchan preset |

Open questions for you:

- Is the whole playable area sand, or desert patches between other biomes? This decides whether the macro bake covers 16 km or several smaller regions.
- Which physics engine handles character collision in Overloaded now? The collider export format depends on it.
- Should this ship as an open source module alongside open-fft-ocean, or stay inside the game? Open source raises the bar on docs and the demo page.
- Do dunes ever need to change during play, for example sand burying a road between story chapters? If yes, M6 grows a "re-bake region" API.

## Build prompt

Paste this into Claude Code in an empty folder. It stands alone, so the model does not need this doc. It tells the model to stop after every milestone, which gives you a checkpoint to look at the dunes before the next layer goes on.

```markdown
# Task: WebGPU dune terrain generator + three.js adapter

Build a small, dependency-free JavaScript module that generates walkable desert dune terrain with WebGPU compute, plus a thin three.js adapter. Work milestone by milestone. At the end of each milestone, stop, run the test page, and report the results table before continuing.

## Context
- Host: a three.js game (WebGPURenderer, TSL) shipped in Electron, so Chromium WebGPU on Windows (D3D12) and macOS (Metal). No WebGL fallback.
- Terrain is static during play. All simulation runs once per tile at load time ("bake"). Per-frame cost is drawing only.
- Players walk on it, so the CPU must have exactly the heights the GPU draws.

## Hard constraints
- Vanilla ES modules, no runtime dependencies. src/ must not import three. three/dunes-three.js may import only 'three/webgpu' and 'three/tsl'.
- Size: src/ <= 10 KB and three/ <= 6 KB, minified + gzipped, measured by tools/size.mjs (esbuild allowed as a dev dependency for measuring only). The script exits non-zero when over budget.
- No shipped textures or data files. Everything derives from a numeric seed and options.
- Units are metres. Grid N is a power of two from 256 to 1024. Domains are periodic, so every output tiles.
- Same seed + options on the same machine = bit-identical output.
- Compact WGSL: short identifiers, no block comments inside shader strings.
- Do not rely on the optional float32-filterable feature.

## Files
- src/dunes.js: public API, bake orchestration, CPU helpers
- src/gpu.js: device (use an injected GPUDevice or request one), buffers, pipelines, readback
- src/shaders.js: all WGSL as template strings
- src/analyze.js: CPU windowed 2D spectrum analyser (exported, also used by tests)
- src/rng.js: seeded PRNG (sfc32)
- three/dunes-three.js: clipmap mesh, TSL displacement and material, texture upload
- test/index.html: runs all tests in the browser, prints a pass/fail table
- test/reference.js: CPU reference FFT and physics step (dev only, never imported by src/)
- demo/index.html: walkable scene with a capsule controller, preset picker, stats overlay
- tools/size.mjs

## Public API
bakeDunes(options) -> Promise<DuneField>
DuneField: { N, cellSize, height: Float32Array(N*N), bedrock: Float32Array(N*N),
  masks: Uint8Array(N*N*4) [normal.x, normal.z, slipFace, rippleStrength],
  heightAt(x, z), normalAt(x, z), sampleChunk(x0, z0, size, res) -> Float32Array, stats }
analyzeSpectrum(height, N, cellSize, windowSize?) -> { wavelength, orientationDeg, bandwidth, spreadDeg }
createDuneTerrain({ renderer, macro, detail?, options? }) ->
  { mesh, update(camera), heightAt(x, z), normalAt(x, z), sampleChunk(...), dispose() }

Options and defaults:
- seed 1, N 512, cellSize 1, mode 'physics' | 'fast'
- wavelength 40 (target crest spacing, m), amplitude 0.06 (seed crest-to-trough height as a fraction of wavelength)
- winds [{ dir: 0, weight: 1 }] (dir = direction the wind blows toward, degrees; weight = share of transport)
- windCycle 16 (steps per wind before switching; steps per wind proportional to weight)
- sandDepth Infinity (m of mobile sand over bedrock); supplyMask null (Float32Array N*N, 0..1, multiplies sandDepth)
- stabilityMask null (0..1, scales transport down); flatMask null (0..1, 1 = flat pad at flatHeight with no sand); flatHeight 0
- steps 400, A 3, B 1.5, threshold 0.5 (tau_t / tau_0), repose 34, relax 33, separation 14,
  slopeCoupling 1, lateralShear true, skew 0.8, dt 0.2

## Algorithm

### 1. Spectral seed
1. Crest normal: for one wind, the wind direction. For several winds, pick crest angle alpha in 0..179 deg that maximises sum_i w_i * |sin(theta_i - alpha)| (gross bedform-normal rule) by scanning 1 deg steps on the CPU. The seed's wave vector points along the normal to alpha.
2. Spectrum: S(k) = exp(-(|k| - k0)^2 / (2 sigma^2)) * |cos(phi_k - phi0)|^p, k0 = 2*pi / wavelength, sigma = 0.25 * k0, p = 8. Random phases come from the seeded PRNG on the CPU and are uploaded. Zero the DC term. Build a Hermitian-symmetric spectrum so the inverse is real.
3. Inverse FFT, then scale so RMS = amplitude * wavelength / (2 * sqrt(2)).
4. Sand thickness e = max(0, sandDepth * supply + seed). Bedrock b = 0, or flatHeight with e = 0 where flatMask = 1 (blend linearly in between). Surface h = b + e.

### 2. FFT
- 2D complex FFT as a row pass then a column pass, radix-2 Stockham, one dispatch per axis using workgroup memory. N <= 1024, within the default 16384-byte maxComputeWorkgroupStorageSize. Forward and inverse share one shader with a sign uniform; the inverse normalises.
- Two real fields can share one complex transform. Physics mode uses this: the parallel and lateral shear spectra are both Hermitian, so one inverse FFT returns tau_par in .x and tau_perp in .y.

### 3. Fast mode (M2)
1. Seed as above.
2. Downwind skew: s = skew / max(|grad h . w|). Three gather iterations: h_next(x) = h_0(x - s * (h_n(x) - h_min) * w), bilinear and periodic. This steepens lee sides like a breaking wave without folding.
3. Clamp to bedrock, run the avalanche (4.7) until max slope <= tan(repose) + 0.01, build masks, read back.
Fast mode serves transverse and linear presets. Barchan and star presets need physics mode.

### 4. Physics mode (M3)
Model units: length l_sat, time l_sat^2 / Q0. Derive l_sat from the target wavelength: solve x^3 + 3x - 2B/A = 0 by Newton from x = 0.3, then l_sat = x * wavelength / (2 * pi) (about wavelength / 19.5 at default A, B). Warn if l_sat < 2 cells.
Start from the spectral seed. Each step, with current wind unit vector w and its perpendicular w_p:
4.1 Hh = FFT(h).
4.2 Shear. kp = k.w, kq = k.w_p. Kpar = (A*kp^2 + i*B*kp*|kp|) / |k|; Kperp = A*kp*kq / |k| (only if lateralShear); K(0) = 0. Multiply both by the low-pass exp(-(|k|/kc)^8), kc = 0.5 * Nyquist. One inverse FFT of Kpar*Hh + i*Kperp*Hh gives tau_par and tau_perp. tau = max(0, 1 + tau_par). Flux direction d = normalize((1 + tau_par) * w + tau_perp * w_p).
4.3 Shadow (flow separation), recomputed every 4 steps: march upwind along -w up to min(128, 6 * local relief / cell) samples. A cell is shadowed if any upwind sample at distance s has h_up - s * tan(separation) > h. Shadowed cells get tau = 0.
4.4 Saturated flux: qsat = max(0, tau - threshold) / (1 - threshold) * (1 - stability).
4.5 Flux relaxation with bedrock, K = ceil(4 * l_sat / cell) ping-pong sweeps: qu = bilinear sample of q at x - cell * d; q = (qu + (cell / l_sat) * qsat) / (1 + cell / l_sat). Where e <= 1e-3 m, q = min(q, qu) (no pickup from bare bedrock).
4.6 Update: F = q * (d - slopeCoupling * grad h). dh = -dt * div F with conservative finite differences on the periodic grid, so sum(dh) = 0 before clamping. h = max(h + dh, b).
4.7 Avalanche, two passes per iteration over the 8 neighbours. Pass A: for each lower neighbour j, excess_j = drop_j - tan(relax) * dist_j, counted only where drop_j > tan(repose) * dist_j. If any count, total outflow = 0.5 * max_j(excess_j), shared among those neighbours in proportion to excess_j and capped at the cell's sand thickness e. Pass B: each cell adds inflows read from its neighbours' outflow buffers and subtracts its own. 2 iterations per step, then up to 32 at the end of the bake until max slope <= tan(repose) + 0.01.
4.8 dt is a fixed option; tests 4 and 7 decide the safe value.
After the last step: normals; slipFace mask (slope > tan(repose - 4 deg), facing downwind); rippleStrength (1 on windward sand, 0 on slip faces, bedrock and flat pads); read back through a MAP_READ staging buffer.

### 5. Presets (M4)
Starting values. Tune until test 8 and the gallery look right, then record the final values in the preset file.
- transverse: one wind, sandDepth Infinity
- barchan: one wind, sandDepth 1.5, supplyMask from low-frequency seeded noise
- linear: two winds 120 deg apart, weights 1 and 0.8, sandDepth 3
- star: four winds 90 deg apart, similar weights, sandDepth Infinity

### 6. three.js adapter (M5)
- Geometry clipmap: 6 ring levels of 128 x 128 quads, spacing doubling per level, snapped to the camera, vertex morphing in the outer quarter of each ring.
- Displacement in a TSL positionNode. Heights are R32F DataTextures with NearestFilter, read with four textureLoad taps, manual bilinear and periodic wrap. Masks are one RGBA8 texture with linear filtering.
- Height(x, z) = macro(x, z) + gain(x, z) * detail(x, z); gain fades detail out on bedrock, flat pads and macro slip faces. CPU heightAt implements the identical formula.
- Material: MeshStandardNodeMaterial. Ripples are a fragment-only normal perturbation: wavelength 0.12 m, height wavelength / 18, crests perpendicular to the local wind projected onto the surface, slightly asymmetric profile, phase warped by low-frequency noise so crests wander and fork, multiplied by rippleStrength, faded out when one ripple spans under about 4 pixels (use fwidth).
- No compute dispatches after the bake.

### 7. Composition and caching (M6)
- Macro: N 1024 over the whole sand area (16 km gives 15.625 m cells), wavelength 600 to 1200 m. Detail: N 512 at 1 m cells, wavelength 25 to 60 m, tiled.
- Cache baked arrays under a hash of options + module version: IndexedDB in a browser, or injected load/save functions for Electron.

## Tests (test/index.html, run at every milestone)
1. FFT round trip at N 256, 512, 1024, and GPU vs CPU reference DFT at 64^2: max error < 1e-4 of max magnitude.
2. analyzeSpectrum on the seed: wavelength within 5%, orientation within 3 deg.
3. Tileability: heightAt(x, z) == heightAt(x + N * cell, z); gradient statistics across the seam match the interior.
4. Linear stability: physics mode on 1 mm white noise with avalanche, shadow and slopeCoupling off, 50 steps. Measure each wavenumber's growth rate along the wind from FFT amplitudes. Peak within 10% of lambda_max from sigma(k) = k^2 (B - A k l_sat) / (1 + (k l_sat)^2); growth negative for k > B / (A l_sat).
5. Slopes: max slope <= tan 34 deg + 0.01; transverse preset has >= 5% of cells between 28 and 34 deg.
6. Asymmetry (transverse preset): median windward slope 4 to 15 deg, median lee slope >= 25 deg.
7. Mass: sand volume drift < 0.1% with unlimited sand, < 1% with bedrock exposed.
8. analyzeSpectrum on the final output: wavelength within 15% of target, orientation within 5 deg of the bedform-normal rule.
9. Determinism: two bakes with the same seed are bit identical. Print, do not fail on, the RMS difference between a Windows and a macOS bake when both files are present.
10. CPU vs GPU: evaluate the TSL height node at 10,000 random points in a compute pass and compare with heightAt: within 1 cm.
11. Performance: print bake time per preset and mode, terrain GPU time (timestamp-query if available) and heightAt cost per call against: fast 1024^2 <= 150 ms; physics 512^2 x 400 steps <= 1 s; physics 1024^2 x 300 steps <= 3 s; terrain draw <= 1 ms at 1440p on an RTX 3070-class GPU; heightAt <= 0.2 us.
12. Size: tools/size.mjs passes.

## Milestones (stop after each and report the test table)
- M1: scaffolding, RNG, FFT, seed, analyser, size script (tests 1, 2, 3, 12)
- M2: fast mode, avalanche, masks, readback, heightAt (5, 9, 11)
- M3: physics mode (4, 6, 7, 8)
- M4: wind cycles, masks, presets, gallery page with a screenshot per preset (8 per preset)
- M5: three.js adapter and walkable demo (10, 11)
- M6: macro plus detail composition, flat pads, caching
- M7: size and performance pass on Windows and macOS

## Do not
- Add a cellular-automaton model to src/.
- Run compute per frame for terrain.
- Change a physical constant without saying why in your report; each one has a source.
- Add runtime dependencies or ship data files.

## References (read the equations here if anything is unclear)
- Kroy, Sauermann, Herrmann 2002, Minimal model for aeolian sand dunes: https://arxiv.org/abs/cond-mat/0203040
- Lu et al. 2021, Direct validation of dune instability theory: https://arxiv.org/abs/2106.13117
- Schwammle, Herrmann 2003, barchan model with lateral shear stress: https://arxiv.org/abs/cond-mat/0304695
- Courrech du Pont et al. 2014, Two modes for dune orientation: https://www.ipgp.fr/~narteau/papers/P37.pdf
- Kok et al. 2012, The physics of wind-blown sand and dust: https://arxiv.org/abs/1201.4353
```

## Sources

- [Kroy, Sauermann and Herrmann 2002, Minimal model for aeolian sand dunes](https://arxiv.org/abs/cond-mat/0203040)
- [Lü et al. 2021, Direct validation of dune instability theory](https://arxiv.org/abs/2106.13117)
- [Schwämmle and Herrmann 2003, A model of barchan dunes including lateral shear stress](https://arxiv.org/abs/cond-mat/0304695)
- [Kok, Parteli, Michaels and Karam 2012, The physics of wind-blown sand and dust](https://arxiv.org/abs/1201.4353)
- [Claudin and Andreotti 2006, A scaling law for aeolian dunes on Mars, Venus, Earth](https://arxiv.org/abs/cond-mat/0603656)
- [Andreotti et al. 2009, Giant aeolian dune size determined by the depth of the atmospheric boundary layer](https://www.nature.com/articles/nature07787)
- [Courrech du Pont, Narteau and Gao 2014, Two modes for dune orientation](https://www.ipgp.fr/~narteau/papers/P37.pdf)
- [Gao et al., dune orientation phase diagrams and the bedform-normal rule](https://www.ipgp.fr/~narteau/papers/P41.pdf)
- [Gadal et al. 2019, Incipient bedforms in a bidirectional wind regime](https://arxiv.org/abs/1901.09597)
- [Gao et al., steady-state transverse dune fields](https://www.ipgp.fr/~narteau/papers/P43.pdf)
- [Profile measurement of a transverse dune field in the Lençóis Maranhenses](https://arxiv.org/abs/cond-mat/0410178)
- [Sauermann et al., barchan measurements including Laâyoune](https://comptes-rendus.academie-sciences.fr/physique/item/10.1016/S1631-0705%2802%2901311-7.pdf)
- [Momiji et al. 2000, Simulation of the effect of wind speedup in transverse dune fields](https://core.ac.uk/download/192059828.pdf)
- [UChicago GEOS 38600 lab on Werner's model](https://sseh.uchicago.edu/doc/geos_38600_lab_3.pdf)
- [Narteau et al. 2009, Setting the length and time scales of a cellular automaton dune model](https://www.ipgp.fr/~narteau/papers/P21.pdf)
- [Rozier and Narteau, A real-space cellular automaton laboratory](https://www.ipgp.fr/~narteau/papers/P32.pdf)
- [Lefebvre et al. 2011, Bedform characterization through 2D spectral analysis](https://epic2-clone.awi.de/25619/8/SP64_781-785_A.Lefebvre-a.pdf)
- [Wang et al., A combined method to calculate superimposed 2-D dune morphological parameters](https://bohrium.dp.tech/paper/arxiv/61c8ecfe5244ab9dcb8a61cf)
- [Fourier filtering of aerial dune photographs](https://goobi.tib.eu/viewer/fulltext/842148353/212)
- [Boemke et al., Dune field morphology and evolution with Sentinel-1 SAR](https://publications.rwth-aachen.de/record/957986/files/957986.pdf)
- [Aeolian sand ripple model, ripple index](https://personal.math.ubc.ca/~njb/Research/ripples.pdf)
- [three.js WebGPURenderer manual](https://threejs.org/manual/en/webgpurenderer.html)
