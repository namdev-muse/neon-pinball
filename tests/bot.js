// Neon Pinball v0.1.0 — bot harness (anti-slop gates).
// Run: node tests/bot.js
//
// Gates:
//  - Decision bot (reads ball pos/vel + lit mask through the public
//    sim state, flips through launch()/flip() with real timed
//    decisions — ballistic aim from the public shot constants)
//    clears all 3 tables.
//  - No-input bot (launch only, never flips) drains every ball
//    without clearing any table.
//  - Random-flip bot (random side every ~0.5s, 20 seeds per table)
//    clears 0/20 on every table: flipper timing is the skill,
//    flailing is not.
//  - Spam-one-flipper bots (same flipper every 0.25s) fail every
//    table: one flipper cannot cover both banks + the gate.
//  - Spam-both-flippers is reported for honesty (not a hard gate):
//    constant mashing survives a while but must not clear reliably.
import {
  TABLES, startRun, launch, flip, step, targetsLit, allLit, mulberry32,
  FLIPPERS, flipperTip, flipperReady, clamp, GRAVITY,
} from '../physics.js';

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('  PASS ' + name);
  else { failed++; console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

// ---------------------------------------------------------------- decision bot
function segDist(px, py, w) {
  const dx = w.x2 - w.x1;
  const dy = w.y2 - w.y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : clamp(((px - w.x1) * dx + (py - w.y1) * dy) / len2, 0, 1);
  return Math.hypot(px - (w.x1 + dx * t), py - (w.y1 + dy * t));
}
function contactT(run, side) {
  const f = FLIPPERS[side];
  const tip = flipperTip(side, run.flippers[side].swingT);
  const dx = tip.x - f.pivot.x;
  const dy = tip.y - f.pivot.y;
  const len2 = dx * dx + dy * dy;
  return clamp(((run.ball.x - f.pivot.x) * dx + (run.ball.y - f.pivot.y) * dy) / len2, 0, 1);
}
function bestT(run, side, aim) {
  const ball = run.ball;
  const dir = side === 'left' ? 1 : -1;
  let best = 0.5;
  let bestD = Infinity;
  for (let t = 0.05; t <= 0.951; t += 0.025) {
    const speed = 11.5 + 3.5 * t;
    const spread = (30 - 40 * t) * Math.PI / 180;
    const vx = dir * Math.sin(spread) * speed + ball.vx * 0.2;
    const vy = -Math.cos(spread) * speed;
    let x = ball.x; let y = ball.y; let vy2 = vy;
    let d = Infinity;
    let blocked = false;
    for (let i = 0; i < 90; i++) {
      const dt = 1 / 60;
      vy2 += GRAVITY * dt;
      x += vx * dt;
      y += vy2 * dt;
      const dd = Math.hypot(x - aim.x, y - aim.y);
      if (dd < d) d = dd;
      if (d > 0.9) {
        for (const b of run.table.bumpers) {
          if (Math.hypot(x - b.x, y - b.y) < 1.0) { blocked = true; break; }
        }
        if (!blocked) {
          for (const p of run.table.posts) {
            if (Math.hypot(x - p.x, y - p.y) < 0.62) { blocked = true; break; }
          }
        }
      }
      // Wall clips count too — a shot that grazes a pocket wall
      // on its way in arrives unclean. (Checked even near the aim
      // point, since pocket walls sit right next to the gate.)
      if (!blocked && dd > 0.6) {
        for (const w of run.table.walls) {
          if (segDist(x, y, w) < 0.6) { blocked = true; break; }
        }
      }
      if (y > ball.y + 2) break;
    }
    if (blocked) d += 5;
    if (d < bestD) { bestD = d; best = t; }
  }
  return { t: best, dist: bestD };
}
const AIM_OFFSETS = [0, -0.35, 0.35, -0.18, 0.18, -0.5, 0.5];

// Clone a run for lookahead simulation (table is read-only and
// shared; the rng is re-seeded — it only jitters launches).
function cloneRun(run) {
  return {
    ...run,
    ball: { ...run.ball },
    flippers: { left: { ...run.flippers.left }, right: { ...run.flippers.right } },
    bumperCool: [...run.bumperCool],
    events: [],
    scoreParts: run.scoreParts ? { ...run.scoreParts } : null,
    rng: mulberry32(run.seed),
  };
}

// Exact-physics flip timing: try flip delays on a cloned run and
// score each by (bats at all, ball survives, closest CLEAN
// approach to the aim). Returns the best delay in seconds, or -1
// when no candidate bats (caller falls back to a survival flip).
// This replaces fragile heuristic timing with search over the
// same physics the game runs — the bot still acts only through
// launch()/flip() on the real run.
function lookaheadFlip(run, side, aim) {
  const DELAYS = [0, 0.02, 0.04, 0.06, 0.08, 0.10, 0.13, 0.16, 0.20];
  let bestDelay = -1;
  let bestScore = -Infinity;
  for (const delay of DELAYS) {
    const c = cloneRun(run);
    const waitSteps = Math.round(delay * 60);
    for (let i = 0; i < waitSteps; i++) step(c, 1 / 60);
    if (c.phase !== 'playing') continue;
    flip(c, side);
    let batted = false;
    let drained = false;
    let minD = Infinity;
    let minClean = true;
    for (let i = 0; i < 80; i++) {
      step(c, 1 / 60);
      for (const e of c.events) {
        if (e.type === 'bat') batted = true;
        if (e.type === 'drain' || e.type === 'gameover') drained = true;
      }
      c.events.length = 0;
      const d = Math.hypot(c.ball.x - aim.x, c.ball.y - aim.y);
      if (d < minD) { minD = d; minClean = c.cleanShot; }
      if (drained) break;
      // Early exit: ball already passed the aim going up, or is
      // falling back below the flippers — closest approach is set.
      if (batted && c.ball.vy < 0 && c.ball.y < aim.y - 2) break;
      if (batted && c.ball.vy > 2 && c.ball.y > 15.5) break;
    }
    if (!batted) continue;
    let score = -minD;
    if (!minClean) score -= 3;
    if (drained) score -= 10;
    if (score > bestScore) { bestScore = score; bestDelay = delay; }
  }
  return bestDelay;
}

function decisionBot(run, maxTime = 600) {
  const DT = 1 / 60;
  let flips = 0;
  let lastFlipAt = -1;
  let gateAttempts = 0;
  while (run.phase !== 'won' && run.phase !== 'lost' && run.time < maxTime) {
    if (run.phase === 'ready') launch(run);
    const b = run.ball;
    if (run.phase === 'playing' && run.time - lastFlipAt > 0.12) {
      const side = b.x < -0.1 ? 'left' : b.x > 0.1 ? 'right' : (b.vx <= 0 ? 'left' : 'right');
      // Aim selection: nearest unlit target by ballistic model, or
      // the gate (holding each aim offset for 3 flips before
      // shifting, so survival flips don't cycle the aim away).
      let aim = { x: 0, y: 8 };
      if (allLit(run)) {
        aim = { x: run.table.gate.x + AIM_OFFSETS[Math.floor(gateAttempts / 3) % AIM_OFFSETS.length], y: run.table.gate.y };
      } else {
        let bestD = Infinity;
        for (const t of run.table.targets) {
          if (run.litMask & (1 << t.index)) continue;
          const r = bestT(run, side, t);
          if (r.dist < bestD) { bestD = r.dist; aim = t; }
        }
      }
      // Flip timing by exact-physics lookahead when the ball is in
      // the flipper zone and the flipper can fire. Only fire when
      // the flipper has mostly returned — a tap during the return
      // is acknowledged but does not re-fire.
      const ready = flipperReady(run.flippers[side].swingT);
      const inZone = b.y > 12.6 && b.y < 16.2;
      let shouldFlip = false;
      if (ready && inZone) {
        const delay = lookaheadFlip(run, side, aim);
        if (delay === 0) {
          shouldFlip = true;
        } else if (delay === -1) {
          // No candidate bats: survival flip if the ball is about
          // to drain past this flipper.
          const t = contactT(run, side);
          const f = FLIPPERS[side];
          const surfY = f.pivot.y + Math.abs(b.x - f.pivot.x) * Math.tan(28 * Math.PI / 180);
          const distToSurface = (surfY - 0.52) - b.y;
          shouldFlip = b.y > 15.3 || (distToSurface < 0.55 && b.y > 13.8 && t > 0.72);
        }
      }
      if (shouldFlip) {
        flip(run, side);
        flips++;
        lastFlipAt = run.time;
        if (allLit(run)) gateAttempts++;
      }
    }
    step(run, DT);
    run.events.length = 0;
  }
  return { phase: run.phase, time: run.time, score: run.score, ballsLeft: run.ballsLeft, lit: targetsLit(run), flips };
}

// ---------------------------------------------------------------- dumb bots
function dumbBot(kind, tableId, seed, maxTime = 300) {
  const run = startRun(tableId, seed);
  const DT = 1 / 60;
  const rng = mulberry32(seed * 7919 + tableId);
  let tick = 0;
  while (run.phase !== 'won' && run.phase !== 'lost' && run.time < maxTime) {
    if (run.phase === 'ready') launch(run);
    if (run.phase === 'playing') {
      if (kind === 'random' && tick % 30 === 0 && rng() < 0.7) flip(run, rng() < 0.5 ? 'left' : 'right');
      if (kind === 'spamL' && tick % 15 === 0) flip(run, 'left');
      if (kind === 'spamR' && tick % 15 === 0) flip(run, 'right');
      if (kind === 'spamBoth' && tick % 15 === 0) { flip(run, 'left'); flip(run, 'right'); }
    }
    step(run, DT);
    run.events.length = 0;
    tick++;
  }
  return run;
}

// ---------------------------------------------------------------- gates
for (const table of TABLES) {
  for (const seed of [1, 7, 42]) {
    const r = decisionBot(startRun(table.id, seed));
    check(`table ${table.id} ${table.name} seed ${seed}: decision bot clears`,
      r.phase === 'won',
      `phase=${r.phase} time=${r.time.toFixed(1)} lit=${r.lit}/${table.targets.length} ballsLeft=${r.ballsLeft}`);
    if (r.phase === 'won') {
      console.log(`    (cleared in ${r.time.toFixed(1)}s, score ${r.score}, ${r.flips} flips, ${r.ballsLeft} balls left)`);
    }
  }
}

for (const table of TABLES) {
  const idle = dumbBot('none', table.id, 1);
  check(`table ${table.id}: no-input bot drains all balls without clearing`,
    idle.phase === 'lost', `phase=${idle.phase} ballsLeft=${idle.ballsLeft}`);
}

for (const table of TABLES) {
  let wins = 0;
  const SEEDS = 20;
  for (let s = 0; s < SEEDS; s++) {
    const run = dumbBot('random', table.id, 100 + s * 13);
    if (run.phase === 'won') wins++;
  }
  check(`table ${table.id}: random-flip bot clears 0/${SEEDS}`, wins === 0, `wins=${wins}`);
}

for (const kind of ['spamL', 'spamR']) {
  for (const table of TABLES) {
    let wins = 0;
    const SEEDS = 10;
    for (let s = 0; s < SEEDS; s++) {
      const run = dumbBot(kind, table.id, 100 + s * 13);
      if (run.phase === 'won') wins++;
    }
    check(`table ${table.id}: ${kind} bot fails every run (0/${SEEDS} clears)`, wins === 0, `wins=${wins}`);
  }
}

// Reported, not gated: constant both-flipper mashing.
for (const table of TABLES) {
  let wins = 0;
  const SEEDS = 10;
  for (let s = 0; s < SEEDS; s++) {
    const run = dumbBot('spamBoth', table.id, 100 + s * 13);
    if (run.phase === 'won') wins++;
  }
  console.log(`  INFO table ${table.id}: spamBoth bot cleared ${wins}/${SEEDS} (reported, not gated)`);
}

if (failed > 0) { console.error(`bot: ${failed} failure(s)`); process.exit(1); }
console.log('bot: all gates pass');
