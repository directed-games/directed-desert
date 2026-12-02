# TODO

Scatter add-ons agreed with the owner on 2026-12-01. Each is an optional module like the grass (`three/dune-plants.js`): placed from a position hash so the same object is always in the same spot, importing only `three/webgpu` and `three/tsl`, and casting into the scene shadow map.

- [x] 1. **Rocks.** First version in `three/dune-rocks.js` (`directed-desert/rocks`): five procedural shapes, pebble to boulder, on the bare floor, sunk a little, casting shadows; the demo puts the `rock_boulder_cracked` scan on them. Still to do: a sand skirt piled against each rock, rocks at dune feet, more angular shapes, and a contact shadow (the shadow map stops at 300 m).
- [x] 2. **Bushes.** First version in `three/dune-flora.js` (`createDuneBushes`): four grown shapes (broom, tangled, low dead wood, bare thorn), in stands where the floor is within 0.9 m. Still to do: a sand mound at the base, bark texture, and a close look at the leafy shapes.
- [x] 3. **Dead trees.** First version in `three/dune-flora.js` (`createDuneTrees`): three dark, crooked, leafless shapes on the bare floor, visible to 600 m. Still to do: bark texture, exposed roots, shadows beyond the 150 m shadow-map range.
- [x] 4. **Grass upgrade.** Seven kinds of clump, green to cured straw, and a fringe of grass round every pan (`fringe`).
- [x] 5. **Placement rules (first version).** Grass fringes the pans and thins on the hard floor; stones gather along the foot of the dunes (`foot`); sand banks behind stones and hummocks under shrubs. Still open: shrubs choosing low ground.
- [ ] 5b. **Original placement note.** One shared scatter: clay pans get rocks, shrubs and trees; dune flanks get grass; slip faces stay empty.

## Milestone: wind (owner, 2026-12-02)

His reason: Tuareg wear the tagelmust because of sun, heat, and sand on the wind, so a desert without wind is missing one of its defining conditions. A larger piece of work, to be planned as a milestone, not slipped in.

- [x] Sand blowing off the crests (spindrift): `three/dune-wind.js` (`directed-desert/wind`), demo slider Wind and `wind=`. A plume at every brink, found on the CPU from the heights, drawn as a small volume (the first two tries, strips turned to the eye, read as eyelashes and flags from the ground). Threads travelling downwind and the forward-scattering glow are after day 19's falling-sand streams. `userData.worldVelocity = 'zero'` keeps it clean under TRAA. Open: plumes fade out when the eye is inside them (a box has no near faces from inside; a 0.4 m back-face flip caused 5k–10k px 1-frame pops on 2 cm steps and was reverted); faint steps where a crest runs nearly along the wind.
- [x] Saltation near the ground: a thin moving veil a hand's breadth over the sand, densest on windward slopes. In `three/dune-wind.js` (option `ground`, `setGround`): drawn on the terrain by wrapping its material's colour node, so it costs the adapter no bytes and is lit and shadowed as the sand is. Uses a 3-tap upwind shelter check (~14° separation bubble) so flat ground in the wind shadow behind big dunes stays calm.
- [x] One wind for everything: a single direction, strength, and live gust field (`wind.gustAt(x, z)`) driving the spindrift, the ground streamers, the dust at the walker's steps, the grass, shrub and tree sway, how fast footprints fill in, and the lighting kit's own dust and haze (`lighting.setWind(dir, strength, gust)`). Open: sound (ElevenLabs, planned last).
- [x] Wind strength as a control: calm, breeze, strong wind, gale, sandstorm (visibility falling, the sun going pale). The demo's slider runs 0 to 3 and opens at 1 (owner, 2026-12-02); past a gale it raises the kit's sandstorm, full at 3. At night the storm also hides the stars and dims and warms the moonlight (the desert's kit wrapper does that; the kit's storm does not reach either).
- [x] The trail and the old footprints fill in faster in wind: `terrain.setTrailLife(start, end)`; the demo shortens it above the default breeze (a minute or two, half that in a strong wind, ten to twenty seconds in a gale) and smooths the old pits away between a strong wind and a gale.
- [x] Dust kicked up at each of the walker's steps, carried downwind (day 19, `ball.js`: 64 instanced puffs). `wind.step(x, y, z)` every frame: a ring of 48 soft discs, one a stride, on loose sand and only when there is wind. Sand-coloured dust over sand is faint by nature; it shows against shadow and against the light.
- [ ] Ripples that creep: the ripple phase advancing slowly downwind in strong wind. Not done, and perhaps not worth doing: real ripples move a centimetre or so a minute even in a strong wind, which nobody would see, and faster would be false. The streaming sand over them is what reads as motion.
- [ ] Sound: wind and hissing sand (day 19's note: built from clicks it sounds like gravel; band-passed noise that flutters is right).
- [ ] What it does to the walker belongs to Overloaded (the game this desert goes into), not to this library.

## Optimisation for whoever integrates this

- [x] 6. **Sun-shadow map for the dunes.** Implemented as the jump-flood horizon map (`horizA`/`horizB`, `1 + log2(N)` compute passes in `three/dunes-three.js`, 1 hardware-bilinear lookup per pixel for big dunes + 8-step local detail march for small dunes), paced by ground shadow travel (`7a2aa39`, merged `4d10d79`).

## Open after the 2026-12-01 pass

- [x] Foliage: leaves are now pointed, folded blades; leafy shrubs carry more, smaller ones.
- [x] Bright specks: they were sand-grain glints ignoring light level and shadow; fixed.
- [x] (removed 2026-12-02) Grass ground-shadow decals (`shadowMat` in `three/dune-plants.js`) were drawn at the world origin (a positionNode on an InstancedMesh replaces the instance transform), so they have never been visible. Either delete them or move them to an instanced attribute as the trees' far shadows do.
- [x] Night under the `basic` lighting kit (`lighting/basic.js`: smooth dusk/dawn twilight, cool moonlight, procedural starfield, `night` & `dark` properties).
- [x] All four amount sliders at maximum ran at about 28 fps; 60 fps (2.5 ms of GPU) after the 2026-12-02 performance pass.

## Open after the 2026-12-02 performance pass

Look differences from the tag `baseline-pre-perf` (details, measurements and reproduction URLs in `CLAUDE.md`, "Look differences from that pass").

- [x] Small-dune shadows ended at 2.6 km; back to 5 to 12 km (`586c5a6`).
- [x] Scatter detail levels went by raw distance; now by size on screen, first shrub step at 38 m (`586c5a6`).
- [x] Horizon map rebuilt only past 0.36 degrees of sun movement; now on any change (`586c5a6`).
- [x] Low sun, far view: crest shadows showed as rows of dark dashes. Cause: the demo's mesh had gone from `grid 512, levels 11` to `grid 256, levels 12`; restored (`7c0e4ef`).
- [x] Volumetric fog and god rays: the owner chose on. On by default again, with `options.volumetrics` on the directed kit and a Fog + god rays button in the demo. They cost about 1.8 ms looking into a low sun and nothing measurable otherwise.
- [x] Shadows slider works under the `basic` lighting kit too (`lighting/basic.js` honours `options.shadowQuality` `off`..`super-duper`).
- [x] `contact` in the shadow presets set to `'off'` in `high`, `super`, and `super-duper` (`7a2aa39`, merged `4d10d79`; eliminates 3 empty-scene full-res passes activated by the `directed-lighting` bump).
- [x] Phase 1 CPU/upload perf pass (`7a2aa39`) & live **Heat haze: ON/OFF** toggle (`ab6be6d`, `?haze=0`, merged `4d10d79`): `m.visible = count > 0` + `addUpdateRange` cuts peak per-frame buffer uploads `27.3 MB -> <0.63 MB`, `trailTex` dirty-row `writeTexture` (`576 KB -> 34 KB`), and shadow-travel-paced `bakeHorizon()`.
- [x] Flicker & LOD polish (`14ed710`–`31b6e8c`): brink-aligned mesh diagonal (`splitFlip`), dither-free small-dune march, steady 5×5 tent shadow filter (`lighting/shadow-filter.js`), far-twig `alphaToCoverage` anti-shimmer, and consistent plant shapes across LOD 0–2.
- [x] Types: `count` on the scatter add-ons now means drawn, not placed. (The README never described `count`.)

## Sand lifts from Codevember 2026 day 19 (2026-12-02)

- [x] Glints counted over the pixel's footprint, replacing the point-sampled sparkle. Reworked the same day after the owner's review: cut by every shadow, soft dots in the sand's tint, no edges to the field. The owner's second look set the strengths: 90% by day, 150% at night (demo sliders "Glints by day" and "Glints by night").
- [x] The walker's trail pressed into the sand, and the shade at the walker's feet.
- [x] Demo control window in the directed-lighting panel's style, with a (?) note on every control and a day that runs by itself and can be stopped (owner, 2026-12-02).
- [ ] Clumps: built, off by default (demo slider "Sand clumps", `clumps=`). The owner compares it with the locked look and decides the default.
- [ ] Statistical grain: only if clumps and glints leave the close range too clean; test under 4x MSAA first.
- [x] Lighting-kit follow-ups from the same study (`directed-lighting` `bc53bef` / `0a4082a` / `c4dde89`, pinned in `813515f`): physical air-mass sun (`sunModel`), decoupled `SSSNode`, SSGI/VXGI clamping + cosine AO + direct-sun mask, `createWorldVelocity()` + `WorldVelocitySelectorNode`, TRAA before bloom, depth-weighted exposure meter + highlight headroom cap, unified `setWind()` + `setSandstorm()`.
- [x] Re-tested TRAA vs 4× MSAA in `directed-desert` with `userData.worldVelocity` tags on terrain (`'still'`), horizon (`'sky'`), scatter (`'still'`), glare & wind (`'zero'`): TRAA cuts turning shimmer 3× (`2655` vs `8032` px) and GPU `-18%` (`1.50` vs `1.83 ms`), while 4× MSAA stays `0` still-camera flicker vs TRAA's `589`; keeping 4× MSAA default with full TRAA opt-in support (`kit={"settings":{"aa":"traa"}}`).
