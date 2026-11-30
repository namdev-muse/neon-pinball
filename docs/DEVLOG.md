# Neon Pinball — devlog

## v0.1.0 — M1 core (2026-11-30, local build)

First build of Neon Pinball, game #20 in the sprint chain (second 3D game of the current loop). Built locally by the Neon Glide finale run; the GitHub repo, Pages deploy and live FUN playtest land at the 18:00 milestone run.

**The game**: 3D neon pinball on a tilted table. Tap Launch to send the ball up the lane; tap the flippers to bat it back up. Light every energy target with clean shots (straight off a flipper, no wall/bumper touches), then sink the lit gate. Drain = lose a ball; 5-second ball-save grace once per ball.

**What's in M1**:
- Pure deterministic sim (`physics.js`): fixed 1/240s substeps, gravity down-slope, circle/segment collisions, capped ball speed, seeded launch jitter.
- Flipper model: rotating segment with a tight bat window; shot direction set by contact point (pivot = cross-table, tip = same-side) — flip timing is the aim.
- Clean-shot rule for targets and gate, with named cues when a shot arrives unclean.
- 3 hand-crafted tables (First Launch / Bumper Garden / Split Current), pars 6000/9000/12000.
- Live 3D menu with the decision bot playing table 1 behind it (attract mode), screen stack, HUD (score/targets/balls/gate), touch flipper buttons.
- Feedback bundles per event (sound/particles/shake/flash/pop), Web Audio synth SFX + generative music lifting with targets lit, accessibility toggles, FPS guard.
- Tests: smoke (60 checks), bot anti-slop gates, headless render check, size-sweep screenshots.

**Honest limits**: no human hand has played this yet. The FUN verdict rests on the decision bot clearing all 3 tables headlessly plus screenshot eye-checks until the 18:00 live playtest. Known tuning risks for that playtest: flipper bat window vs browser input latency, and whether the clean-shot rule reads clearly to a first-time player.
