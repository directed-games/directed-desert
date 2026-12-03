# Fidelity Tiers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One fidelity control with five tiers (low, mid, high, super, super-duper) that trades look for frame rate, as a package export that the demo's new slider uses.

**Architecture:** A data-only module, `three/dune-quality.js`, holds the tier table and three small functions. The lighting wrapper gains one option, `renderScale`, that reaches the kit's existing FSR 1 upscaler. The demo reads the table and applies its three parts: canvas pixels, lighting, terrain mesh.

**Tech Stack:** Plain ES modules, three 0.187.0, directed-lighting pinned at `255c958`, headless Chrome over CDP (`tools/cdp.mjs`), Node's own test runner (`node --test`). No build step.

**Spec:** `docs/superpowers/specs/2026-12-02-fidelity-tiers-design.md`. Read it and `CLAUDE.md` before starting any task.

## Global Constraints

- `super` is today's look exactly. It is the default everywhere a tier is left out or not recognised.
- `src/` is not modified. The bake does not change.
- `three/dune-quality.js` imports nothing. No file under `three/` or `src/` imports from `lighting/`.
- Size budgets hold: core and adapter at most 16384 B gzip each (`npm run size`).
- `types/*.d.ts` are hand-written and must match the public API; `INTEGRATION.md` is updated when the public API changes.
- The frame-time numbers are measured with Chrome's frame cap off (`--disable-frame-rate-limit --disable-gpu-vsync`). The WebGPU timestamp query is not usable on Apple GPUs.
- No commits: the owner asks for each commit. Never add an attribution line for an AI tool to anything written to git or GitHub.
- Renders and measurements go under `.cache/fidelity/` (gitignored).

## Review Focus

1. A tier name the table does not have (`fidelity=ultra`, `SuperDuper`, `4`, empty): the demo and `fidelity()` must give `super` or the nearest valid tier, never throw. Pinned in Task 1.
2. A window resize after a tier is chosen: the canvas must stay inside the tier's pixel budget. Pinned in Task 4.
3. A small window or a low device pixel ratio: the pixel budget must never raise the ratio above the display's, nor drop it below 0.5. Pinned in Task 1.
4. Moving the Fidelity slider while a bake or rebuild is running: the last choice wins and the world is not built twice at once. Pinned in Task 4.
5. A preset whose mesh is already coarse (grid 128): `mid` and `low` must leave it alone. Pinned in Task 1.

---

### Task 1: The tier table (`directed-desert/quality`)

**Files:**
- Create: `three/dune-quality.js`, `types/quality.d.ts`, `test/quality.test.mjs`
- Modify: `package.json` (an `exports` entry beside `./warmup`, and a `test:unit` script)

**Interfaces:**
- Produces:
  - `FIDELITY: readonly ['low', 'mid', 'high', 'super', 'super-duper']`
  - `resolveFidelity(q: string | number | null | undefined): Fidelity`
  - `fidelity(tier?: string | number): FidelitySettings` where
    `FidelitySettings = { tier, label, pixels: { ratio: number, budget: number }, terrain: { coarse: boolean }, lighting: { shadowQuality: string, renderScale: number, settings: { aa: string } } }`
  - `pixelRatioFor(tier, width: number, height: number, devicePixelRatio: number): number`
  - `terrainFor(tier, mesh: { grid: number, levels: number }): { grid: number, levels: number }`

The table (the spec's starting values; `super` is fixed):

| tier | label | ratio | budget (pixels) | coarse | shadowQuality | renderScale | aa |
|---|---|---|---|---|---|---|---|
| `low` | Low | 1.5 | 1 500 000 | true | `low` | 0.5 | `smaa` |
| `mid` | Mid | 1.5 | 2 500 000 | true | `mid` | 0.59 | `4-msaa` |
| `high` | High | 1.5 | 3 300 000 | false | `high` | 0.67 | `4-msaa` |
| `super` | Super | 1.5 | `Infinity` | false | `super` | 0.67 | `4-msaa` |
| `super-duper` | Super Duper | 2 | `Infinity` | false | `super-duper` | 1 | `4-msaa` |

(The kit has no FXAA without MSAA, so `low` starts at SMAA; its ids are `none`, `4-msaa`, `fxaa-4-msaa`, `smaa`.)

- [ ] **Step 1: Write the failing tests** in `test/quality.test.mjs` (`node:test`, `node:assert/strict`):

```js
test('names resolve as the shadow scale does, and anything else is super', () => {
  assert.deepEqual(FIDELITY, ['low', 'mid', 'high', 'super', 'super-duper']);
  for (const [q, want] of [['low', 'low'], ['MID', 'mid'], ['Super Duper', 'super-duper'], ['super_duper', 'super-duper'],
    ['superduper', 'super-duper'], [0, 'low'], ['4', 'super-duper'], [9, 'super-duper'], [-3, 'low'],
    ['ultra', 'super'], ['', 'super'], [null, 'super'], [undefined, 'super'], [NaN, 'super']]) assert.equal(resolveFidelity(q), want, String(q));
});
test('super is today: no pixel budget, ratio 1.5, scale 0.67, 4x MSAA, super shadows, full mesh', () => {
  assert.deepEqual(fidelity(), { tier: 'super', label: 'Super', pixels: { ratio: 1.5, budget: Infinity }, terrain: { coarse: false },
    lighting: { shadowQuality: 'super', renderScale: 0.67, settings: { aa: '4-msaa' } } });
  assert.deepEqual(fidelity('ultra'), fidelity('super'));
});
test('each step down costs no more than the one above', () => {
  const t = FIDELITY.map((n) => fidelity(n));
  for (let i = 1; i < t.length; i++) {
    assert.ok(t[i - 1].pixels.budget <= t[i].pixels.budget);
    assert.ok(t[i - 1].lighting.renderScale <= t[i].lighting.renderScale);
  }
});
test('fidelity() hands out a copy', () => { fidelity('low').pixels.budget = 1; assert.equal(fidelity('low').pixels.budget, 1500000); });
test('the pixel ratio keeps the canvas inside the budget and never passes the display', () => {
  assert.equal(pixelRatioFor('super', 2250, 1311, 1.6), 1.5);          // today
  assert.equal(pixelRatioFor('super-duper', 2250, 1311, 1.6), 1.6);
  assert.equal(pixelRatioFor('super', 1280, 800, 1), 1);
  const r = pixelRatioFor('high', 2250, 1311, 1.6);
  assert.ok(2250 * 1311 * r * r <= 3300000 * 1.001 && r > 1.05);
  assert.equal(pixelRatioFor('low', 5120, 2880, 2), 0.5);              // the floor
  assert.equal(pixelRatioFor('low', 800, 600, 1), 1);
  assert.equal(pixelRatioFor('low', 0, 0, 2), 1.5);                    // nothing to divide by
});
test('a coarse tier halves a fine mesh and adds a level; a coarse mesh is left alone', () => {
  assert.deepEqual(terrainFor('low', { grid: 512, levels: 11 }), { grid: 256, levels: 12 });
  assert.deepEqual(terrainFor('mid', { grid: 128, levels: 7 }), { grid: 128, levels: 7 });
  assert.deepEqual(terrainFor('high', { grid: 512, levels: 11 }), { grid: 512, levels: 11 });
});
```

- [ ] **Step 2: Run them to see them fail.** Add `"test:unit": "node --test test/"` to `package.json` scripts. Run `npm run test:unit`. Expected: fails, module not found.
- [ ] **Step 3: Write `three/dune-quality.js`** with the five exports above. `resolveFidelity` follows `resolveShadowQuality` in `lighting/directed.js` (trim, lower case, spaces and underscores to `-`, numbers clamped to the index range) and also accepts `superduper`. `pixelRatioFor` is `min(devicePixelRatio, ratio, sqrt(budget / (width * height)))`, not below 0.5. Header comment: what the tiers are for and the measured frame times from the spec.
- [ ] **Step 4: Run the tests.** `npm run test:unit`. Expected: 6 pass.
- [ ] **Step 5: Types and export.** `types/quality.d.ts` for the five exports (`Fidelity` as the union of the five names). `package.json`: `"./quality": { "types": "./types/quality.d.ts", "import": "./three/dune-quality.js" }`. Run `npm run size`. Expected: both PASS.

### Task 2: `renderScale` in the lighting wrapper

**Files:**
- Modify: `lighting/directed.js` (`createLighting`: the options destructuring and the `query:` line), `types/lighting.d.ts`, `tools/cdp.mjs`
- Create: `tools/fidelity.mjs`

**Interfaces:**
- Produces: `createLighting({ ..., options: { renderScale?: number } })`. A finite number is clamped to 0.25..1 and sent to the kit as `scale` in the query the wrapper already builds; left out, the query is unchanged. `lighting.rig.upscale` then reads `{ scale, fsr: scale < 1 }`.
- Produces: `launch({ ..., flags?: string[], deviceScaleFactor?: number })` in `tools/cdp.mjs` (extra Chrome flags; the emulated pixel ratio, default 1). Defaults leave every current caller unchanged.
- Produces: `tools/fidelity.mjs`, a command line tool with sub-commands, used by Tasks 2 to 5: `node tools/fidelity.mjs check | measure | shots | baseline | compare`.

The demo already passes `kit=<json>` from the URL into the lighting options, so the option can be tested before the slider exists.

- [ ] **Step 1: Capture the `super` baseline before any lighting code changes.** Add `flags` and `deviceScaleFactor` to `launch`. Write `tools/fidelity.mjs baseline`: open `/demo/index.html?lighting=directed&hour=15.5&day=0&hud=0&wind=0&view=1180,1.7,1320,30,-5,55` at 1600 x 1000, wait for `window.__DEMO_READY`, wait 3 s, save three screenshots 2 s apart to `.cache/fidelity/baseline-{0,1,2}.png`. Look at one: it must show dunes, sky and at least one cast shadow; change the view if it does not, and keep the same URL in `compare`. Run it now.
- [ ] **Step 2: Write the failing check.** `tools/fidelity.mjs check` opens the demo with `&kit={"renderScale":0.5}` (URL-encoded) and with no `kit`, reads `JSON.stringify(window.__DEMO.lighting.rig.upscale)`, and asserts `scale === 0.5 && fsr === true` for the first and `scale === 0.67 && fsr === true` for the second; also `kit={"renderScale":7}` gives `scale === 1`, `fsr === false`, and `kit={"renderScale":"x"}` gives 0.67. Exit code 1 on any failure, one line per assertion. Run: `node tools/fidelity.mjs check`. Expected: the 0.5 assertion fails (reads 0.67).
- [ ] **Step 3: Implement** the option in `createLighting`. `renderScale` must be taken out of `kitOptions` so it is not passed to the kit as an unknown option.
- [ ] **Step 4: Run the check.** Expected: all pass. Console of the page has no errors (`browser.logs`).
- [ ] **Step 5: `super` did not change.** Write `tools/fidelity.mjs compare`: take three screenshots as `baseline` does, decode the PNGs (`decodePng(buffer): { width, height, data }` for 8-bit RGB or RGBA, not interlaced, with `node:zlib`), and print the mean absolute channel difference between baseline pairs (the noise of the moving sand and grass) and between each new frame and the baselines. Pass when the new-to-baseline mean is at most 1.5 times the largest baseline-to-baseline mean. Run it. Expected: PASS.
- [ ] **Step 6: Types.** `renderScale?: number` in `LightingOptions` in `types/lighting.d.ts`, with a comment: 0.25 to 1, below 1 the kit upscales with FSR 1, left out the kit's own 0.67.

### Task 3: The demo applies a tier

**Files:**
- Modify: `demo/index.html`

**Interfaces:**
- Consumes: `FIDELITY`, `resolveFidelity`, `fidelity`, `pixelRatioFor`, `terrainFor` from `../three/dune-quality.js`; `renderScale` from Task 2.
- Produces: URL parameter `fidelity=<tier or index>`; a slider `id="fidelity"` (range 0 to 4, default 3) with output `id="fidelityOut"`; `window.__DEMO.state().fidelity` (the tier name) and `.canvas` (`[width, height]` in pixels); `window.__DEMO.setFidelity(tier)` returning a promise that resolves when the world is ready again.

- [ ] **Step 1: Extend the check to fail first.** In `tools/fidelity.mjs check`, for each tier open `&fidelity=<tier>` at 2250 x 1311 with `deviceScaleFactor: 1.6` and assert: `state().fidelity` is the tier; `rig.upscale.scale` equals the table's `renderScale`; `state().shadows` equals the table's `shadowQuality`; `canvas[0] * canvas[1] <= budget * 1.01`; for `super` the canvas is `[3375, 1967]` within 1 pixel (today). Also `fidelity=ultra` reads `super`. Run. Expected: fails, `state().fidelity` is undefined.
- [ ] **Step 2: Markup.** A "Fidelity" slider directly above the "Shadows" label (same `label.slider` markup and tooltip pattern). Tooltip text: "One control for speed against look, from Low to Super Duper: how many pixels are drawn, how sharp the shadows are, and how fine the ground mesh is. Super is the full look."
- [ ] **Step 3: Apply a tier at start.** Read `fidelity=`; set the pixel ratio with `pixelRatioFor` where `Math.min(devicePixelRatio, 1.5)` is now; put `renderScale` and `settings` from the tier into `lightOpts` (the URL's `kit=` still wins, as now); set `shadowIdx` from the tier unless `shadows=` is in the URL; pass `terrainFor(tier, { grid, levels })` into `createDuneTerrain` in `buildWorld`.
- [ ] **Step 4: Reuse the bake.** `buildWorld` bakes every time it runs (15 to 20 s). Keep the last `{ field, detail, lastBakeMs }` with a key made of preset, mode, seed and the `macro` and `detail` URL values; when the key is unchanged, skip `bakeDunes`. The Re-bake button must still bake (it clears the key first).
- [ ] **Step 5: Change a tier live.** On the slider's `change`: set the pixel ratio and size; move the Shadows slider and `shadowIdx` to the tier's value; `rebuildLighting()` and `applyObjectShadows()`; if `terrainFor` now gives a different mesh than the one in use, `rebake()` (which reuses the bake). `input` updates only the label. `setFidelity` does the same and returns the `rebake()` promise or a resolved one.
- [ ] **Step 6: HUD.** Add the canvas size to the first HUD line: `| 3375x1967 (6.6 MP)`.
- [ ] **Step 7: Run the check.** `node tools/fidelity.mjs check`. Expected: all pass, no console errors. Then `node tools/fidelity.mjs compare`. Expected: PASS (`super` is still today's frame).

### Task 4: Resize and busy handling

**Files:**
- Modify: `demo/index.html` (the `resize` listener; the slider's `change` handler), `tools/fidelity.mjs`

- [ ] **Step 1: Failing checks.** In `check`: (a) open `&fidelity=high` at 1280 x 800, then `Emulation.setDeviceMetricsOverride` to 2250 x 1311 at 1.6 and dispatch `resize`; assert the canvas is inside 3 300 000 pixels. (b) open `&fidelity=super`, call `__DEMO.setFidelity('low')` and at once `__DEMO.setFidelity('mid')`, wait for `__DEMO_READY`; assert `state().fidelity === 'mid'`, `state().terrains === 1`, and the mesh in use is the one `mid` asks for. Run. Expected: (a) fails.
- [ ] **Step 2: Implement.** The `resize` listener recomputes the pixel ratio from the current tier before `setSize`. Tier changes go through the existing `rebake()` queue (`baking`, `queued`), reading the tier at build time, so the last choice wins.
- [ ] **Step 3: Run the check.** Expected: all pass.

### Task 5: Measure, tune, and the side by side

**Files:**
- Modify: `tools/fidelity.mjs`, `three/dune-quality.js` (values only), `test/quality.test.mjs` (the same values)

- [ ] **Step 1: `measure`.** With flags `--disable-frame-rate-limit --disable-gpu-vsync`, for each tier at 2250 x 1311 (ratio 1.6) and 1512 x 982 (ratio 2): open `&fidelity=<tier>&hour=15.5&day=0`, wait 5 s, record `requestAnimationFrame` intervals for 6 s, print the median and 95th percentile frame time and the canvas size. Write the table to `.cache/fidelity/measure.json`.
- [ ] **Step 2: Run it** and compare with the spec's targets on the M1 Max at 2250 x 1311: `high` at most 16.7 ms, `mid` at most 11.1 ms, `low` at most 8.3 ms, and each tier no slower than the one above it.
- [ ] **Step 3: Tune.** Where a tier misses, change its `budget` first, then `renderScale` (not below 0.5), in `three/dune-quality.js` and in the tests' literal values. `super` is not touched. Re-run `npm run test:unit` and `measure`. If `low` still misses with a 1 000 000 budget and scale 0.5, stop and report the measured numbers; do not remove plants, fog or haze (they cost nothing measurable and are part of the look).
- [ ] **Step 4: `shots`.** For each tier save a screenshot of the `baseline` view at 2250 x 1311 (ratio 1.6) to `.cache/fidelity/<tier>.png`, and write `.cache/fidelity/index.html`: the five pictures in a row with the tier name, canvas size and measured frame time under each, and a second row of the same crop at 100% (a 600 x 400 region around the skyline). Open the page and look: no tier may show a broken frame, a black sky or missing shadows it should have.

### Task 6: Docs and close

**Files:**
- Modify: `INTEGRATION.md`, `README.md`, `TODO.md`, `CLAUDE.md`, `docs/superpowers/specs/2026-12-02-fidelity-tiers-design.md`

- [ ] **Step 1: `INTEGRATION.md`.** A row for `directed-desert/quality` in the entry-point table, and a section "Pick a fidelity tier" with one example that applies all three parts in a game (pixel ratio on resize, lighting options, terrain mesh) and the measured table from Task 5 with the machine named.
- [ ] **Step 2: `README.md`.** One bullet under "What's Inside"; `fidelity=` among the demo's URL parameters if they are listed.
- [ ] **Step 3: `TODO.md`.** Remove the performance-slider item; add "Fidelity tiers on an older GPU: not measured yet" under the open items.
- [ ] **Step 4: `CLAUDE.md`.** A dated note: what the tiers are, that today's look is render scale 0.67 with FSR 1, the measured table, how it was measured, and what was tuned.
- [ ] **Step 5: The spec.** Replace the starting values in its tier table with the final ones.
- [ ] **Step 6: Everything passes.** `npm run test:unit`, `npm run size`, `node tools/fidelity.mjs check`, `node tools/fidelity.mjs compare`, `npm run test:webgpu` (test 11 is known to fail on the M1 Max on its own thresholds; the other 13 must pass).
