# TODO

The owner called the project finished on 2026-12-02. Everything on the earlier lists is done and recorded in [CLAUDE.md](CLAUDE.md), with how each thing was found and measured. What follows was left open on purpose, so that nobody takes it for forgotten work.

## Bugs and optimizations

- **A performance slider.** On the owner's Mac the demo runs at about 25-30 fps, too slow for a fast-action, three-quarter over-the-shoulder shooter. Add one control (and a URL parameter) that trades look for frame rate in steps, for example by scaling the pixel ratio (now capped at 1.5), the shadow quality preset, the mesh grid and levels (512 / 11 is part of the locked look, so the lower steps must be opt-in), scatter amounts, glints, fog and god rays, and heat haze. Measure each step on that Mac with the GPU timer, comparing back to back, and keep the top step identical to the locked look.

## Open, not planned

- **Sound.** Wind and hissing sand. (A note from the study of Codevember day 19: built from clicks it sounds like gravel; band-passed noise that flutters is right.)
- **Night under the `basic` lighting kit.** Only the `directed` kit has moonlight, stars and heat haze; the basic kit's light stops at dusk. Its Shadows slider in the demo also does nothing. A branch that added both was not merged (see below).
- **Sand clumps as a default.** Built and off (`clumps`, demo slider "Sand clumps"). It changes the locked look, so the default is the owner's to set after a side by side.
- **Statistical grain.** Only if clumps and glints leave the close range too clean; test it under 4x MSAA first.
- **TRAA against 4x MSAA.** Not re-tested since the kit gained a velocity pass. The fix for shimmering far twigs needs a multisampled target, so a switch to TRAA or FXAA costs that.
- **A lee shelter for the sand streaming on the ground.** It stops at a crest by the local slope only; flat ground behind a big dune still streams.
- **A cross-fade between plant levels of detail.** A level switch changes a few twigs on one or two plants; nobody has asked for more.
- **The remaining brink teeth.** Brinks that run against the mesh diagonal still show small teeth in a long lens. A 1024 grid halves them for about 0.65 ms of GPU time.
- **Shimmer of far leaves.** Tried twice (see "Far shrubs shimmering" in CLAUDE.md); needs a new idea or a temporal filter.
- **Shrubs choosing low ground**, and the walker's feet sinking a few centimetres into a sand bank.
- **Ripples that creep downwind.** Real ripples move about a centimetre a minute even in a strong wind, which nobody would see; faster would be false.

## Decided against

- **Gust-driven plant sway, a gust pulse for the lighting kit's dust, and a CPU copy of the gust field** (branch `polish-m2`, reviewed and declined by the owner on 2026-12-02). The sway and the kit's dust stay as the wind slider sets them.
- **A half-dead juniper** among the trees (removed at the owner's request, 2026-12-01).
- **Photo-or-render quizzes** (ended by the owner, 2026-12-01). `npm run blind` still builds one for anyone who wants it.
- **Painted footprint spots** on the sand: they read as polka dots, twice. Prints are relief only.
- **What wind and heat do to the walker.** That belongs to the game, not to this library.
