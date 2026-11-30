# Neon Pinball

A 3D neon pinball game built with Three.js. Launch the ball onto a tilted neon table, tap the flippers to bat it back up, light every energy target with clean shots, then sink the lit gate before your balls drain. Flipper timing is the skill.

**Status: v0.1.0 — M1 core (local; repo + live playtest at the 18:00 milestone run).** This tree is the local M1 build: the GitHub repo, GitHub Pages deploy and the real-browser FUN playtest happen at the first milestone run of the sprint. No human hand has played it yet — the FUN verdict so far rests on the bot harness and screenshot eye-checks.

![Menu](docs/screenshots/menu-1280x720.png)
![Gameplay](docs/screenshots/gameplay-1280x720.png)

## How to play

- **Launch** (Space / Enter / LAUNCH button): send the ball up the launch lane. The lane target lights on the way up.
- **Flippers** (Z / ← for left, / / → for right, or the on-screen FLIP buttons): bat the ball back up-table. Where the ball meets the flipper aims the shot — near the pivot crosses the table, near the tip goes straight up the same side.
- **Targets** light only on **clean shots**: straight off a flipper (or the launch) with no wall, bumper or post touches on the way. Bounce in off a bumper and the target stays dark — the game tells you why.
- **Gate**: once every target is lit, the gate opens. Sink the ball up into the gate pocket with a clean shot to clear the table.
- **Drain**: lose the ball between the flippers and you lose a ball. Drain within 5 seconds of a launch and the ball-save returns it — once per ball.
- Score: bumpers 100, targets 500, gate 1000, plus 500 per ball remaining and a time bonus on the clear. Best score and rank (S/A/B) are saved per table; clearing unlocks the next.

## Tables (M1)

| # | Table | Targets | Balls | Par score | Identity |
|---|-------|---------|-------|-----------|----------|
| 1 | First Launch | 5 | 3 | 6000 | Teaching table — lane target on the launch line, ball-save grace |
| 2 | Bumper Garden | 4 | 3 | 9000 | Five-bumper garden; the gate shot threads between the bumpers |
| 3 | Split Current | 5 | 3 | 12000 | A spine splits the upper table into two banks; crown gate |

## Design rules

- **One mechanic: flipper timing.** Discrete taps only, never holds — so tap-only playtest tooling can genuinely play it.
- **No assist**: no auto-flip, no aim assist, no trajectory oracle. The ball trail shows where the ball *is*, never where it will go.
- **Every denied input names its reason** (launch in play, no balls left, table over) — never silence.
- Ball speed is capped, flippers are large, and the launch ball-save grace covers the first seconds — tap-only playability is a design constraint, not a hope.

## Tech

- Three.js 0.160.0 via import map (pinned CDN module), no build step, static files.
- `physics.js` is a pure, deterministic simulation core (fixed 1/240s substeps, seeded launch jitter, no DOM/Three.js). `game.js` is the presentation layer (rendering, input, audio, feel, screen stack).
- Web Audio synth SFX + generative music that lifts as targets light. Accessibility toggles: shake %, reduce flashing, text size, high contrast, plus a performance readout and an FPS guard.

## Tests

```sh
npm test            # smoke + bot gates
npm run smoke       # sim rules (60 checks)
npm run bot         # anti-slop gates: decision bot clears all 3 tables;
                    # no-input / random-flip / spam-one-flipper bots fail
npm run render-check  # headless Chromium: menu, launch + bat on screen,
                      # autopilot clears, FPS guard, portrait, zero errors
npm run screenshots   # size sweep 1280x720 / 2560x1080 / 1080x2340
npm run serve         # local server on port 8945
```

## Playtest path (not in the player UI)

- `?table=N` jumps straight into table N; `?unlock=1` unlocks all tables; `?seed=N` fixes the launch seed.

## License

MIT — see [LICENSE](LICENSE).
