# TODO

Scatter add-ons agreed with the owner on 2026-12-01. Each is an optional module like the grass (`three/dune-plants.js`): placed from a position hash so the same object is always in the same spot, importing only `three/webgpu` and `three/tsl`, and casting into the scene shadow map.

- [x] 1. **Rocks.** First version in `three/dune-rocks.js` (`directed-desert/rocks`): five procedural shapes, pebble to boulder, on the bare floor, sunk a little, casting shadows; the demo puts the `rock_boulder_cracked` scan on them. Still to do: a sand skirt piled against each rock, rocks at dune feet, more angular shapes, and a contact shadow (the shadow map stops at 300 m).
- [x] 2. **Bushes.** First version in `three/dune-flora.js` (`createDuneBushes`): four grown shapes (broom, tangled, low dead wood, bare thorn), in stands where the floor is within 0.9 m. Still to do: a sand mound at the base, bark texture, and a close look at the leafy shapes.
- [x] 3. **Dead trees.** First version in `three/dune-flora.js` (`createDuneTrees`): three dark, crooked, leafless shapes on the bare floor, visible to 600 m. Still to do: bark texture, exposed roots, shadows beyond the 150 m shadow-map range.
- [x] 4. **Grass upgrade.** Seven kinds of clump, green to cured straw, and a fringe of grass round every pan (`fringe`).
- [x] 5. **Placement rules (first version).** Grass fringes the pans and thins on the hard floor; stones gather along the foot of the dunes (`foot`); sand banks behind stones and hummocks under shrubs. Still open: shrubs choosing low ground.
- [ ] 5b. **Original placement note.** One shared scatter: clay pans get rocks, shrubs and trees; dune flanks get grass; slip faces stay empty.

## Optimisation for whoever integrates this

- [ ] 6. **Sun-shadow map for the dunes.** The terrain finds its own shadows by stepping across the heightfield toward the sun in each pixel (`farShadow` in `three/dunes-three.js`). That is self-contained and works with any lighting kit, but a stride can step over a thin crest (bright specks inside shadows at low sun) and it costs about 30 height lookups per pixel. The better way, if your project can spare a small GPU pass whenever the sun moves: compute once per sun position, for every texel of the macro heightfield, how high the shadow of everything up-sun reaches (`S(x) = max over t of H(x + sunDir*t) - sunRise*t`; ten doubling passes over a 1024x1024 float target do it exactly), then test `S > height` with one lookup per pixel. It needs only the sun direction the terrain already receives through `setSun`, so it does not depend on the lighting kit; it was left out of the drop-in because it needs a render pass of its own and a float render target. Keep the short local march for the small dunes.

## Open after the 2026-12-01 pass

- [x] Foliage: leaves are now pointed, folded blades; leafy shrubs carry more, smaller ones.
- [x] Bright specks: they were sand-grain glints ignoring light level and shadow; fixed.
- [x] (removed 2026-12-02) Grass ground-shadow decals (`shadowMat` in `three/dune-plants.js`) were drawn at the world origin (a positionNode on an InstancedMesh replaces the instance transform), so they have never been visible. Either delete them or move them to an instanced attribute as the trees' far shadows do.
- [ ] Night under the `basic` lighting kit (only the `directed` kit has moonlight, stars and heat haze).
- [x] All four amount sliders at maximum ran at about 28 fps; 60 fps (2.5 ms of GPU) after the 2026-12-02 performance pass.

## Open after the 2026-12-02 performance pass

Look differences from the tag `baseline-pre-perf` (details, measurements and reproduction URLs in `CLAUDE.md`, "Look differences from that pass").

- [x] Small-dune shadows ended at 2.6 km; back to 5 to 12 km (`586c5a6`).
- [x] Scatter detail levels went by raw distance; now by size on screen, first shrub step at 38 m (`586c5a6`).
- [x] Horizon map rebuilt only past 0.36 degrees of sun movement; now on any change (`586c5a6`).
- [x] Low sun, far view: crest shadows showed as rows of dark dashes. Cause: the demo's mesh had gone from `grid 512, levels 11` to `grid 256, levels 12`; restored (`7c0e4ef`).
- [x] Volumetric fog and god rays: the owner chose on. On by default again, with `options.volumetrics` on the directed kit and a Fog + god rays button in the demo. They cost about 1.8 ms looking into a low sun and nothing measurable otherwise.
- [ ] Shadows slider does nothing under the basic lighting kit.
- [ ] `contact` in the shadow presets is a no-op (the kit needs `ao` on and an occlusion scene); say so in the preset or drop it.
- [ ] README and types: `count` on the scatter add-ons now means drawn, not placed.
