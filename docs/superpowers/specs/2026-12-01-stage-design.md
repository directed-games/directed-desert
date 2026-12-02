# Stage: lighting plugin, live demo controls, live colour, match-shots

Dec 1, 2026. Piece 1 of 4 in the realism work (Stage, Surface, Landscape, Sand).

## Intent

`Prompt.md` got a minimal baseline working. The goal now is a desert that looks like the Sahara
reference photos (Erg Chebbi: orange sand, deep blue sky, hard shadows, big smooth star dunes), for a
AAA game. Before the dunes themselves change, the demo has to become a place where realism can be
judged: real lighting, the ability to re-bake and recolour in place, and repeatable shots to compare
against the photos. Every later piece is judged on this stage.

## Goals

1. Lighting comes from [directed-lighting](https://github.com/directed-games/directed-lighting) through
   a plugin that can be removed or replaced with another lighting kit by swapping one file.
2. The walkable demo can switch preset and mode (physics, fast), change seed, and re-bake without
   losing the player or camera position.
3. The dune base colour can be changed live, with no shader rebuild.
4. A match-shot tool renders fixed views and puts them beside the reference photos.

## Non-goals

- Any change to bake output (smooth dune tops, star dunes, multi-scale). Those are Surface and Landscape.
- Sand shading changes beyond colour (ripples, sparkle, normals precision). That is Sand and Surface.
- Long-range terrain shadows beyond the lighting kit's shadow map.

## Anti-goals

- `src/` or `three/dunes-three.js` importing directed-lighting, or needing any lighting kit to render.
- Any terrain compute per frame.
- Reference photos committed to the repo (they are personal photos with people in them).

## Constraints

- No build step. The demo is plain ES modules with an importmap onto `node_modules`.
- three stays at 0.187.0, which is what directed-lighting 0.3.0 requires.
- `tools/size.mjs` guards stay: `package.json` has no `dependencies`; `three/dunes-three.js` imports only
  `three/webgpu` and `three/tsl`; `src/` imports no package.
- The size budgets may be raised (the owner has said so), but this piece should not need it: the core is
  untouched and the adapter has about 2.9 KB free.
- CPU/GPU height parity (test 10) and determinism (test 9) must not change. Bake output does not change,
  so `VERSION` is not bumped.
- All existing acceptance tests keep passing.

## Approaches considered

1. **Lighting contract with one file per kit (chosen).** Each kit is a module with the same small
   interface. The terrain stays a standard three node material lit by whatever is in the scene.
   Replacing the kit means writing one small file. Chosen because the owner asked for a plugin anyone
   can rip out and replace.
2. **Wire directed-lighting straight into `demo/index.html`.** Less code, but replacing it means editing
   the demo throughout.
3. **Pass a lighting kit into `createDuneTerrain`.** Couples the terrain to lighting, and anyone with
   their own kit pays for it.

## Design

### Lighting contract

New top-level folder `lighting/`, shipped as optional package exports (`directed-desert/lighting/basic`,
`directed-desert/lighting/directed`) so the game can reuse them. Each module exports:

```js
// Optional. A kit that needs specific device limits creates the renderer itself.
export async function createRenderer(options) -> THREE.WebGPURenderer   // already init()-ed

export function createLighting({ renderer, scene, camera, options }) -> {
  name,                    // 'basic' | 'directed' | ...
  sunDirection,            // THREE.Vector3, unit, pointing toward the sun, kept current by update()
  hour,                    // number, getter
  setHour(h),              // 0..24; moves the sun
  update(dt, target),      // once per frame after the camera moved; target = player position (shadow centre)
  render(),                // draws the frame (replaces renderer.render(scene, camera))
  dispose(),               // removes everything the kit added and restores the scene
}
```

The contract is documented in `lighting/README.md` with a "write your own" skeleton.

- **`lighting/basic.js`**: today's demo lighting moved into the contract (directional sun with a shadow
  map centred on `target`, hemisphere fill, background colour and fog). `setHour` moves the sun on a
  simple arc. It imports only `three/webgpu`. It proves the contract is swappable and is the fallback
  when directed-lighting is not installed.
- **`lighting/directed.js`**: wraps `createDirectedLighting(renderer, scene, camera, ...)`.
  - `createRenderer` delegates to the kit's `createRenderer()`.
  - Coexist mode, `sun` left at its default (the kit adds its own sun, since the demo adds no lights of
    its own under this plugin), `autoShadows: false` (the terrain sets its own shadow flags: only the
    three nearest clipmap rings cast), `debug: true` so `npx directed-lighting check` can find the rig.
  - Look and hour (author's call): the default is no look, so the kit's neutral grade is what colours
    are judged under. `options.look` (demo: `?look=desert-cinema`) applies a kit look theme. A look
    theme sets its own hour, so when an hour is also given the plugin applies the look first and then
    sets the hour: an explicit hour always wins.
  - The terrain is never passed to `rig.addLevel` (it is vertex-displaced, so a merged shadow proxy
    would be flat).
  - `update(dt, target)` calls `rig.update(dt, { target })`; `render()` calls `rig.render()`;
    `sunDirection` copies `rig.sky.sunDir`; `dispose()` calls `rig.dispose()`.
  - The raw `rig` is also exposed on the returned object for kit-specific use.

Packaging: `directed-lighting` is a devDependency installed from GitHub pinned to commit
`67a60d258eb33915ed08e568e1baa8017a6eb370` (it is not on npm), and an optional peer dependency. `lighting`
is added to `files` and `exports` in `package.json`.

### Demo (`demo/index.html`)

- Lighting is chosen with `?lighting=directed|basic`, default `directed`, loaded with a dynamic import
  of `../lighting/<name>.js`. If the directed module fails to load, the demo falls back to `basic` and
  says so in the HUD. The importmap gains `directed-lighting` and `three/addons/`.
- The demo no longer creates lights, fog, background or tone mapping itself; the plugin owns them. The
  frame loop becomes: move player and camera, `terrain.update(camera)`, `lighting.update(dt, player)`,
  `lighting.render()`.
- HUD additions: seed (number), sand colour (colour input), time of day (slider driving `setHour`), and
  a lighting name readout. Preset, mode and Re-bake stay. A key (`B`) toggles the kit's before/after
  when the directed plugin is active.
- Re-bake keeps the player's x/z and the camera yaw, pitch and distance; only the player's height is
  re-sampled. The old terrain is disposed after the new one is in the scene.
- URL parameters make a view reproducible: `preset`, `mode`, `seed`, `lighting`, `look`, `hour`, `color`,
  `hud=0` (hides the HUD and the capsule), and two camera forms (author's call):
  - `cam=x,z,yaw,pitch,dist`: the normal orbit camera around the player at x,z, with today's clamps.
  - `view=x,y,z,yaw,pitch,fov`: a free camera for shots. `y` is height above the terrain at x,z, yaw and
    pitch are in degrees, `fov` is vertical degrees (telephoto shots use a small fov). No clamps, the
    capsule is hidden, and the clipmap and shadow centre follow this camera. `window.__DEMO_READY` is set after
  the first frames as today, and again after each re-bake.

### Live colour (`three/dunes-three.js`)

- `sandColor`, `slipColor` and `bedrockColor` become uniforms instead of constants compiled into the
  shader.
- New method `terrain.setColors({ sand, slip, bedrock })`. Each is optional and takes an `[r, g, b]`
  array in linear 0..1, a `THREE.Color`, or a hex number.
- When `slip` has never been set explicitly (at creation or later), it follows the sand colour using
  today's per-channel ratios (slip ÷ sand = 0.82, 0.80, 0.77), so one control recolours the whole dune
  coherently and the default look is unchanged.
- The default sand colour moves from khaki to an orange matched to the reference photos. Calibrate it
  under the directed plugin with no look applied, around midday (hour 12 to 13), against the midday
  photos (`Screenshot 2026-12-01 114639.png`, `114709.png`, `114913.png`), then check it still reads as
  sand under `basic`. Record the value in the code.
- `types/three.d.ts` and the README are updated.

### Match-shots (`tools/match-shots.mjs`, `npm run shots`)

- A shot list in `tools/shots.json`: each entry has a name, the demo URL parameters above (preset,
  seed, hour, cam, lighting), and optionally the file name of the reference photo it imitates.
- The tool serves the repo, opens each shot headlessly (same CDP approach as
  `tools/capture-gallery.mjs`, 1600×900), waits for `__DEMO_READY`, and saves `.cache/shots/<name>.png`.
- It then writes `.cache/shots/index.html`, a contact sheet with each render beside its reference photo.
  References are read from a folder given by `--refs <dir>` or `DD_REFS`; with no folder the sheet shows
  renders only. Photos are referenced by path, never copied into the repo.
- It also saves the top-down hillshade of the four presets as one image, as the shape yardstick for
  the next pieces.
- The owner's 15 reference photos are in a folder on their machine (`C:\Users\jgreb\Desktop\desert` at
  the time of writing); pass it with `--refs`. Five starting shots, each paired with one photo by file
  name:
  - wide dune sea at golden hour: `tent-n-dune_390982910_o.jpg`
  - midday slip face close-up: `Screenshot 2026-12-01 114709.png`
  - ripples at sunset from ground level: `palo-and-the-sun_390948523_o.jpg`
  - telephoto dune sea in haze: `Screenshot 2026-12-01 114949.png`
  - eye-level walk view: `Screenshot 2026-12-01 114639.png`

  Camera poses are approximate; they need to be stable, not exact. All shots use the directed plugin
  with no look, so later pieces are compared under one neutral setup.
- The existing gallery capture currently times out headlessly on this machine (the walkable demo
  captures fine). Spend a bounded effort diagnosing it. If headless Chrome cannot run a page (for
  example the kit's post pipeline needs device limits headless mode lacks), a `--headed` capture is an
  acceptable way for `npm run shots` to work (author's call); say which mode ended up being needed.

### Verification

- `npm run size` and `npm run test:webgpu` pass.
- `npx directed-lighting check --url "<demo url>?dl-debug=1"` (or `rig.check()` read over CDP) reports
  `ok: true`; warnings are fixed or explained. Expect to examine `world-scale` and `sky-radius` (camera
  far is 5000).
- With `?lighting=basic` the demo works with `node_modules/directed-lighting` absent.
- Screenshots of both plugins on the transverse preset, and the contact sheet, are shown to the owner.

## Known risks, to resolve during the build

- The kit's default post pipeline (TRAA, AO, SSGI) has not been run against a camera-snapped clipmap
  with vertex displacement. If it ghosts or shimmers, the plugin first disables the offending effect
  through the kit's options, and falls back to `post: 'none'` only if needed. Report which.
- Sun shadows through the terrain's `positionNode` work under plain three today; confirm they still do
  under the kit's shadow setup.
- The kit's sun shadow reach is limited, so distant dunes will not shadow each other. Accepted for this
  piece.

## Left to the builder

- Internal structure of the HUD code and the shot tool.
- The simple sun arc in `basic.js`.
- Exact camera poses and hours for the five shots.
- The orange default, by eye against the photos.
- Whether the capture helpers are shared via a small module in `tools/`.
