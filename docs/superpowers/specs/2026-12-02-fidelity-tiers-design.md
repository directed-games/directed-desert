# Fidelity tiers: design

2026-12-02. Status: approved by the owner ("ok yeah, lets try it, if it doesnt work, we will tweak"). Plan: `docs/superpowers/plans/2026-12-02-fidelity-tiers.md`.

## Why

The demo runs at 25 to 40 fps in a large window on the owner's M1 Max, "too slow for a fast action
3/4th over the shoulder shooter". A game that uses the package has the same problem and no single
control for it. The owner asked for a fidelity slider with five steps (low, mid, high, super,
super-duper) and for whatever helps older GPUs.

## Goals

- One control, five tiers, that trades look for frame rate.
- The demo opens at `super`, and `super` is today's look exactly. The person picks from there
  (the owner's decision: "open at super > user picks").
- A game gets the same tiers from the package, not by copying numbers out of the demo.

## Not goals

- No automatic tier choice and no dynamic resolution. (The kit has an autoscaler; it is a later step.)
- No new rendering technique. Every lever below already exists.
- No change to the bake or to `src/`.

## What would make it a failure

- `super` looking any different from today (the look is locked).
- A tier below `super` that the owner has not seen side by side with `super`.
- The size budgets broken (core and adapter, 16 KiB gzip each).

## What was measured (M1 Max, Chrome, 2268 x 1473 canvas, frame cap off)

| Setting | Frame time |
|---|---|
| Today's look | 15.8 ms |
| The same at render scale 1 (no upscaling) | 22.6 ms |
| Kit preset `low` (render scale 0.5, other things changed too) | 12.2 ms |
| Terrain mesh grid 256 with 12 levels | 3.5 ms less |
| No MSAA | 2.9 ms less |
| Shadows off | 1.6 ms less |
| Plants, rocks, wind, fog, haze off | no change |

Today's look already draws at 0.67 of the canvas and upscales with the kit's FSR 1 (the kit's `high`
preset: `renderScale: 0.67`, read back from the running demo as `{ scale: 0.67, fsr: true }`). FSR 1 is
spatial, so it does not bring back the skyline flicker that temporal anti-aliasing caused.

Cost follows pixels. The demo caps the pixel ratio at 1.5 with no cap on the total, so a 2250 x 1311
window became a 3375 x 1966 canvas (6.6 million pixels) and 25 ms a frame.

**Correction after the build (same day):** every number above was measured on battery with macOS Low
Power Mode on, which makes the GPU about 1.6 times slower. On mains power today's look takes 10.1 ms at
2268 x 1473, not 15.8 ms. The built tiers, measured on mains power in a 2250 x 1311 window at a pixel
ratio of 1.6: `low` 2.9 ms, `mid` 5.6 ms, `high` 9.8 ms, `super` 15.6 ms, `super-duper` 27.6 ms. All
targets are met with the starting values below, so none was tuned.

## The levers

1. **Render scale** (the kit's FSR 1). The wrapper has no option for it today; the kit reads `scale`
   from its query.
2. **Pixel budget**: a cap on canvas pixels, set through the renderer's pixel ratio.
3. **Shadows**: the existing `shadowQuality` scale in `lighting/directed.js`, which already has these
   tier names (off, low, mid, high, super, super-duper).
4. **Anti-aliasing**: the kit's `aa` setting (4x MSAA today).
5. **Terrain mesh**: the adapter's `grid` and `levels`.

## Tiers

`super` is fixed. The other rows are starting values: the build measures each one and tunes it, and the
owner approves each look from a side by side.

| Tier | Render scale | Canvas pixels | Shadows | Anti-aliasing | Terrain mesh |
|---|---|---|---|---|---|
| `super-duper` | 1 (no upscaling) | ratio up to 2, no cap | `super-duper` | 4x MSAA | today's |
| `super` (default) | 0.67 + FSR | ratio up to 1.5, no cap (today) | `super` | 4x MSAA | today's |
| `high` | 0.67 + FSR | capped at 3.3 million | `high` | 4x MSAA | today's |
| `mid` | 0.59 + FSR | capped at 2.5 million | `mid` | 4x MSAA | half as fine (the demo's erg: grid 256, 12 levels) |
| `low` | 0.5 + FSR | capped at 1.5 million | `low` | SMAA, no MSAA (the kit has no FXAA without MSAA) | half as fine |

Targets on the M1 Max in the 2250 x 1311 window: `high` holds 60 fps, `mid` 90, `low` 120. For an
older GPU the same tiers apply; which tier holds 60 there is found by running the demo on one (the
owner's Windows machine is the first candidate).

## Approaches considered

1. **Demo only**: the table lives in `demo/index.html`. Smallest, but a game gets nothing.
2. **A package export that the demo uses** (chosen by the owner). One table, used by both.
3. **Upscaling as a separate, later step**: dropped as a separate step. The owner pointed out that the
   kit's FSR already covers the whole frame, and the measurement showed it is already on. Render scale
   is one of the levers of approach 2.

## Design

- **`three/dune-quality.js`**, exported as `directed-desert/quality`. No imports, data and two small
  functions:
  - `FIDELITY`: the tier names in order.
  - `fidelity(tier)`: the settings for a tier, in three parts that match where they are used:
    `{ pixels: { ratio, budget }, terrain: { coarse }, lighting: { shadowQuality, renderScale, settings } }`.
    An unknown tier gives `super`.
  - `pixelRatioFor(tier, width, height, devicePixelRatio)`: the pixel ratio that keeps the canvas
    inside the tier's budget.
  - `terrainFor(tier, { grid, levels })`: the mesh to use. A coarse tier halves a grid of 256 or more
    and adds a level (the same reach); a mesh that is already coarse is left alone. The tier does not
    carry fixed mesh numbers because the adapter's default grid is 128 and the demo's erg uses 512.
- **`lighting/directed.js`**: a new option `renderScale` (0.25 to 1), passed to the kit as `scale` in
  the query it already builds. Left out, the kit's own value stands, so nothing changes for callers
  today.
- **Demo**: a "Fidelity" slider above the existing "Shadows" slider, and `fidelity=` in the URL. Moving
  it sets the pixel ratio at once, rebuilds the lighting (as the Shadows slider does now), and rebuilds
  the terrain only when the mesh setting changed. The demo bakes on every world build today (15 to
  20 s), so it must keep the last bake and reuse it when preset, mode and seed are unchanged. It also moves
  the Shadows slider to the tier's value; the Shadows slider still works alone afterwards. The HUD
  gains the canvas size in pixels, so a slow report can be read off the screen.
- **Docs and types**: `types/quality.d.ts`, the `renderScale` option in `types/lighting.d.ts`, an
  `INTEGRATION.md` section ("Pick a fidelity tier"), a README line, and the `TODO.md` item closed.
- **Checks**: `npm run size`; each tier measured with the frame cap off at two canvas sizes; a frame of
  `super` before and after compared pixel for pixel (it must not change); one side-by-side picture of
  the five tiers at the same view and hour for the owner.

## Left to the builder

- The exact values of every tier except `super`, within the table's intent.
- How the demo decides that a terrain rebuild is needed.
- Whether `low` uses SMAA or no anti-aliasing, from the side by side.

## Calls made here that the owner has not seen yet

- `super-duper` means native resolution with no upscaling. On the M1 Max it costs about 43% more than
  `super` (22.6 ms against 15.8 ms).
- The Fidelity slider also moves the Shadows slider.
- The HUD shows the canvas size.
