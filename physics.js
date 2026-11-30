// Neon Pinball v0.1.0 — pure simulation core (no DOM, no Three.js).
//
// A 3D neon pinball game: a glowing ball rolls on a tilted neon
// table. The ONE mechanic: flipper timing. Tap Launch (a discrete
// tap, never a hold) to send the ball up the launch lane; tap the
// Left / Right flippers to bat the ball back into play. Light every
// energy target (core) by hitting it with the ball, then sink the
// ball through the lit gate to clear the table. Drain the ball
// between/behind the flippers and you lose a ball; lose all balls
// and the table fails.
//
// Tap-only playability is a design constraint (Tide/Cycle lessons):
// ball speed is capped, flippers are large, and a launch ball-save
// grace (first drain within 8s of a launch, once per ball) returns
// the ball without costing one — so discrete taps can genuinely
// keep a ball alive. There is no auto-flip, no aim assist and no
// trajectory oracle: the ball's trail is live feedback of where
// the ball IS, never a preview of where it will go.
//
// Coordinates: table units, x in [-5, 5] (west..east), y in
// [0, 16] (top of table .. drain). Gravity pulls +y (down-slope).
// The launch lane is the strip x > 4.15 on the east side.
//
// Deterministic: tables are hand-built from fixed definitions and
// the only randomness is a seeded launch-speed jitter, so identical
// (table, seed, inputs) always produce identical runs.

export const VERSION = '0.1.0';

// ---------------------------------------------------------------- helpers
export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function maskCount(mask) {
  let n = 0;
  let m = mask;
  while (m) { n += m & 1; m >>= 1; }
  return n;
}

// ---------------------------------------------------------------- constants
export const TABLE_W = 10;          // x in [-5, 5]
export const TABLE_H = 16;          // y in [0, 16]
export const BALL_R = 0.35;
export const GRAVITY = 6.0;         // down-slope accel (units/s^2) — gentle, tap-friendly
export const MAX_SPEED = 17;        // hard ball-speed cap
export const LAUNCH_SPEED = 15.5;   // base launch speed (+ seeded jitter)
export const WALL_RESTITUTION = 0.72;
export const BUMPER_R = 0.55;
export const BUMPER_MIN_SPEED = 5.5;
export const TARGET_R = 0.6;
export const GATE_R = 0.85;
export const POST_R = 0.18;
export const BALL_SAVE_WINDOW = 5;  // seconds after launch
export const FLIPPER_LEN = 1.45;
export const FLIPPER_R = 0.17;
export const FLIPPER_PIVOT_X = 2.2;
export const FLIPPER_PIVOT_Y = 14.7;
export const FLIP_UP_TIME = 0.09;   // swing up duration
export const FLIP_HOLD_TIME = 0.06; // hold at top
export const FLIP_RETURN_TIME = 0.24;
export const STEP_DT = 1 / 240;     // fixed physics substep

export const SCORE = {
  bumper: 100,
  target: 500,
  gate: 1000,
  ballBonus: 500,   // per ball remaining at clear
  timeBonusPerSec: 10,
};

// Flipper rest/up angles (radians from +x axis, y down). Left
// flipper rests pointing down-right toward the drain gap and
// swings up-right; the right flipper mirrors it. The rest slope
// means a resting ball always rolls off toward the gap — no
// stuck-ball dead state.
const DEG = Math.PI / 180;
export const FLIPPERS = {
  left: { pivot: { x: -FLIPPER_PIVOT_X, y: FLIPPER_PIVOT_Y }, rest: 28 * DEG, up: -32 * DEG },
  right: { pivot: { x: FLIPPER_PIVOT_X, y: FLIPPER_PIVOT_Y }, rest: 180 * DEG - 28 * DEG, up: 180 * DEG + 32 * DEG },
};

export function flipperAngle(side, swingT) {
  // swingT: seconds since the tap; <0 means at rest.
  const f = FLIPPERS[side];
  if (swingT < 0) return f.rest;
  if (swingT < FLIP_UP_TIME) {
    const k = swingT / FLIP_UP_TIME;
    return f.rest + (f.up - f.rest) * k;
  }
  if (swingT < FLIP_UP_TIME + FLIP_HOLD_TIME) return f.up;
  const rt = swingT - FLIP_UP_TIME - FLIP_HOLD_TIME;
  if (rt < FLIP_RETURN_TIME) {
    const k = rt / FLIP_RETURN_TIME;
    return f.up + (f.rest - f.up) * k;
  }
  return f.rest;
}
export function flipperTip(side, swingT) {
  const f = FLIPPERS[side];
  const a = flipperAngle(side, swingT);
  return { x: f.pivot.x + Math.cos(a) * FLIPPER_LEN, y: f.pivot.y + Math.sin(a) * FLIPPER_LEN };
}
export function flipperSwinging(swingT) {
  return swingT >= 0 && swingT < FLIP_UP_TIME + FLIP_HOLD_TIME;
}
// The bat window is tighter than the swing: only a ball met during
// the up-swing (plus a breath of hold) gets kicked. A flip timed
// early or late meets a slow flipper and the ball rolls off —
// timing is the skill, flailing is not.
export function flipperBatting(swingT) {
  return swingT >= 0 && swingT < FLIP_UP_TIME + 0.02;
}
// A flipper can fire again only once it is most of the way back
// down. Mashing cannot keep it permanently batting: taps during
// the return are acknowledged (flip event) but do not re-fire.
export function flipperReady(swingT) {
  return swingT < 0 || swingT >= FLIP_UP_TIME + FLIP_HOLD_TIME + FLIP_RETURN_TIME * 0.75;
}

// ---------------------------------------------------------------- tables
// Shared shell: outer walls, top arc, launch-lane divider and the
// inlane guides that funnel the ball onto the flippers. Each table
// adds its own bumpers (solid, score), targets (sensors to light),
// gate (sensor, locked until every target is lit), posts (solid,
// no score) and extra wall segments.
function shellWalls() {
  return [
    // west + east outer walls
    { x1: -5, y1: 0.8, x2: -5, y2: 16 },
    { x1: 5, y1: 0.8, x2: 5, y2: 16 },
    // top arc (3 segments) — deflects the launched ball into play
    { x1: -5, y1: 0.8, x2: -3.4, y2: 0.15 },
    { x1: -3.4, y1: 0.15, x2: 0, y2: 0 },
    { x1: 0, y1: 0, x2: 3.4, y2: 0.15 },
    { x1: 3.4, y1: 0.15, x2: 5, y2: 0.8 },
    // launch-lane divider (east strip x > 4.15) + lane floor so a
    // returned ball settles on the plunger instead of falling out
    { x1: 4.15, y1: 2.4, x2: 4.15, y2: 15.55 },
    { x1: 4.15, y1: 15.55, x2: 5, y2: 15.55 },
    // inlane guides funneling the ball onto the flippers
    { x1: -5, y1: 12.1, x2: -2.8, y2: 14.3 },
    { x1: 4.15, y1: 12.1, x2: 2.8, y2: 14.3 },
    // short return guides behind the flippers (drain shoulders)
    { x1: -5, y1: 14.6, x2: -3.4, y2: 15.6 },
    { x1: 4.15, y1: 14.6, x2: 3.4, y2: 15.6 },
  ];
}

function parseTable(def) {
  const walls = shellWalls().concat(def.walls || []);
  const targets = (def.targets || []).map((t, i) => ({ x: t.x, y: t.y, index: i }));
  return { ...def, walls, targets };
}

export const TABLES = [
  parseTable({
    id: 1,
    name: 'First Launch',
    hint: 'Tap Launch, then tap the flippers to bat the ball back up. Light every target, then sink the gate.',
    accent: '#22e6ff',
    balls: 3,
    parScore: 6000,
    parTime: 180,
    bumpers: [
      { x: -2.4, y: 5.6 }, { x: 1.4, y: 6.4 },
    ],
    targets: [
      { x: 4.57, y: 3.2 },  // launch-lane rollover: the first launch lights it (teaching target)
      { x: 3.1, y: 5.2 },  // east-high — takes a cross-table left shot (or deep right)
      { x: 2.3, y: 9.2 },
      { x: -3.4, y: 6.0 },  // west bank — takes a same-side left shot
      { x: 1.9, y: 11.2 },  // low east — takes a same-side right shot
    ],
    gate: { x: -0.8, y: 2.2 },
    posts: [{ x: -3.9, y: 10.8 }, { x: 3.8, y: 8.2 }],
    walls: [
      // gate pocket: a cup open only from below — sink it with an
      // up-table shot, never on a lucky downward drift
      { x1: -1.7, y1: 1.2, x2: -1.7, y2: 3.4 },
      { x1: 0.1, y1: 1.2, x2: 0.1, y2: 3.4 },
    ],
  }),
  parseTable({
    id: 2,
    name: 'Bumper Garden',
    hint: 'The garden bounces wild. Ride the bumpers, pick off the ring of targets, then thread the gate.',
    accent: '#ff3df0',
    balls: 3,
    parScore: 9000,
    parTime: 240,
    bumpers: [
      { x: -3.9, y: 5.4 }, { x: 1.5, y: 4.6 },
      { x: -2.9, y: 7.8 }, { x: 1.5, y: 7.4 },
      { x: 0.6, y: 6.4 },
    ],
    targets: [
      { x: -3.0, y: 2.8 }, { x: 1.9, y: 11.2 },
      { x: -2.5, y: 10.0 }, { x: 2.0, y: 10.2 },
    ],
    gate: { x: -0.8, y: 1.8 },
    posts: [{ x: -4.2, y: 6.2 }, { x: 3.4, y: 8.8 }],
    walls: [
      { x1: -4.4, y1: 11.6, x2: -3.0, y2: 12.3 },
      { x1: 3.6, y1: 11.6, x2: 2.6, y2: 12.3 },
      // gate pocket (cup open from below) above the garden — a
      // mid-flipper shot threads between the bumpers into it
      { x1: -1.8, y1: 0.8, x2: -1.8, y2: 3.0 },
      { x1: 0.2, y1: 0.8, x2: 0.2, y2: 3.0 },
    ],
  }),
  parseTable({
    id: 3,
    name: 'Split Current',
    hint: 'A spine splits the upper table. Cross the current to light both banks, then sink the crown gate.',
    accent: '#b26bff',
    balls: 3,
    parScore: 12000,
    parTime: 300,
    bumpers: [
      { x: -3.4, y: 8.2 }, { x: 1.4, y: 6.2 }, { x: 0.3, y: 9.6 },
    ],
    targets: [
      { x: -3.5, y: 3.0 }, { x: -1.8, y: 7.8 },
      { x: 3.0, y: 3.4 }, { x: 1.6, y: 8.2 },
      { x: -2.4, y: 10.9 },  // low-west — takes a deep left shot, out of centre traffic
    ],
    gate: { x: -0.8, y: 1.5 },
    posts: [{ x: -1.7, y: 4.8 }, { x: 3.6, y: 5.2 }],
    walls: [
      // gate pocket (cup open from below) at the crown, west of
      // the spine's top — a mid-flipper left shot sinks it. (Never
      // put a pocket on the east bank: it blocks the launch exit.)
      { x1: -1.8, y1: 0.5, x2: -1.8, y2: 2.7 },
      { x1: 0.2, y1: 0.5, x2: 0.2, y2: 2.7 },
      // the spine: splits the upper field into two banks (starts
      // below the gate-pocket mouth so the crown shot stays open)
      { x1: 0, y1: 3.4, x2: 0, y2: 7.6 },
      // angled deflectors above the inlanes
      { x1: -4.6, y1: 10.6, x2: -3.0, y2: 11.2 },
      { x1: 3.8, y1: 10.6, x2: 2.2, y2: 11.2 },
    ],
  }),
];

export function tableById(id) {
  return TABLES.find((t) => t.id === id) || null;
}

// ---------------------------------------------------------------- run state
export function createRun(table, seed = 1) {
  return {
    table,
    phase: 'ready', // 'ready' (ball on plunger) | 'playing' | 'won' | 'lost'
    ball: { x: 4.57, y: 15.15, vx: 0, vy: 0 },
    ballsLeft: table.balls,
    ballsUsed: 0,
    score: 0,
    scoreParts: null,
    litMask: 0,
    time: 0,
    launchAt: -Infinity, // sim time of the current launch
    savesLeft: 1,         // ball-save grace: one saved drain per ball
    savesUsed: 0,
    flippers: { left: { swingT: -1, batted: false }, right: { swingT: -1, batted: false } },
    bumperCool: table.bumpers.map(() => 0),
    gateCool: 0,
    targetCool: 0,
    events: [],
    deniedReason: 'none',
    failReason: null,
    seed: seed >>> 0,
    rng: mulberry32(seed >>> 0),
    acc: 0,
    stuckT: 0,
    cleanShot: false, // true from a bat/launch until any wall/bumper/post touch
  };
}

export function startRun(id, seed = 1) {
  const table = tableById(id);
  if (!table) return null;
  return createRun(table, seed);
}

export function targetsLit(run) { return maskCount(run.litMask); }
export function allLit(run) { return targetsLit(run) === run.table.targets.length; }
export function liveScore(run) { return run ? run.score : 0; }

function pushEvent(run, type, x, y, extra = {}) {
  run.events.push({ type, x, y, ...extra });
}

function capSpeed(ball) {
  const sp = Math.hypot(ball.vx, ball.vy);
  if (sp > MAX_SPEED) {
    ball.vx = (ball.vx / sp) * MAX_SPEED;
    ball.vy = (ball.vy / sp) * MAX_SPEED;
  }
}

// ---------------------------------------------------------------- inputs
// Every input either acts or names its denial — never silence.
export function launch(run) {
  if (!run) return 'over';
  if (run.phase === 'won' || run.phase === 'lost') {
    run.deniedReason = 'over';
    pushEvent(run, 'denied', run.ball.x, run.ball.y, { reason: 'over' });
    return 'over';
  }
  if (run.phase === 'playing') {
    run.deniedReason = 'inplay';
    pushEvent(run, 'denied', run.ball.x, run.ball.y, { reason: 'inplay' });
    return 'inplay';
  }
  if (run.ballsLeft <= 0) {
    run.deniedReason = 'noballs';
    pushEvent(run, 'denied', run.ball.x, run.ball.y, { reason: 'noballs' });
    return 'noballs';
  }
  const jitter = 0.97 + run.rng() * 0.06; // seeded launch variation
  run.ball.x = 4.57;
  run.ball.y = 15.15;
  run.ball.vx = 0;
  run.ball.vy = -LAUNCH_SPEED * jitter;
  run.phase = 'playing';
  run.launchAt = run.time;
  // savesLeft is per BALL, not per launch: relaunching after a
  // ball-save does not earn a fresh save (reset in drain() when a
  // ball is actually lost).
  run.cleanShot = true;
  run.deniedReason = 'none';
  pushEvent(run, 'launch', run.ball.x, run.ball.y);
  return 'launched';
}

export function flip(run, side) {
  if (!run || (side !== 'left' && side !== 'right')) return 'over';
  if (run.phase === 'won' || run.phase === 'lost') {
    run.deniedReason = 'over';
    pushEvent(run, 'denied', run.ball.x, run.ball.y, { reason: 'over' });
    return 'over';
  }
  const f = run.flippers[side];
  // A tap always animates the flipper (even with the ball still in
  // the launch lane). A tap mid-swing restarts the swing only once
  // the flipper is on its way back; during up/hold it extends the
  // hold a touch — feedback either way, never silence.
  // A flipper must mostly return before it can fire again: a tap
  // during the first half of the return is acknowledged (the flip
  // event fires below) but does not re-fire the swing — mashing
  // both flippers cannot keep them permanently batting.
  if (flipperReady(f.swingT)) {
    f.swingT = 0;
    f.batted = false;
  }
  // A tap while the flipper is mid-swing or returning does not
  // alter the swing (no window extension) — it is acknowledged
  // by the flip event below, never silence.
  run.deniedReason = 'none';
  pushEvent(run, 'flip', FLIPPERS[side].pivot.x, FLIPPERS[side].pivot.y, { side });
  return 'flipped';
}

// ---------------------------------------------------------------- collisions
function collideSegment(ball, seg, radius, restitution) {
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((ball.x - seg.x1) * dx + (ball.y - seg.y1) * dy) / len2 : 0;
  t = clamp(t, 0, 1);
  const cx = seg.x1 + dx * t;
  const cy = seg.y1 + dy * t;
  let nx = ball.x - cx;
  let ny = ball.y - cy;
  const dist = Math.hypot(nx, ny);
  const minDist = BALL_R + radius;
  if (dist >= minDist || dist === 0) return null;
  nx /= dist; ny /= dist;
  // push out
  ball.x = cx + nx * minDist;
  ball.y = cy + ny * minDist;
  const vn = ball.vx * nx + ball.vy * ny;
  if (vn < 0) {
    ball.vx -= (1 + restitution) * vn * nx;
    ball.vy -= (1 + restitution) * vn * ny;
  }
  return { nx, ny, t, cx, cy };
}

function collideCircle(ball, cx, cy, radius, restitution, minSpeed = 0) {
  let nx = ball.x - cx;
  let ny = ball.y - cy;
  const dist = Math.hypot(nx, ny);
  const minDist = BALL_R + radius;
  if (dist >= minDist || dist === 0) return null;
  nx /= dist; ny /= dist;
  ball.x = cx + nx * minDist;
  ball.y = cy + ny * minDist;
  const vn = ball.vx * nx + ball.vy * ny;
  if (vn < 0) {
    ball.vx -= (1 + restitution) * vn * nx;
    ball.vy -= (1 + restitution) * vn * ny;
  }
  if (minSpeed > 0) {
    const sp = Math.hypot(ball.vx, ball.vy);
    if (sp < minSpeed) {
      ball.vx = nx * minSpeed;
      ball.vy = ny * minSpeed;
    }
  }
  return { nx, ny };
}

function collideFlipper(run, side) {
  const f = FLIPPERS[side];
  const ball = run.ball;
  const swingT = run.flippers[side].swingT;
  const tip = flipperTip(side, swingT);
  // Bat check first, by sweep zone rather than segment normal: a
  // rotating segment's discrete normal is unreliable (the rising
  // flipper can sweep past the ball and leave it "below" the line),
  // so a batting flipper bats any ball inside its sweep zone on
  // the playfield side of the pivot — once per swing.
  if (flipperBatting(swingT) && !run.flippers[side].batted && ball.y < f.pivot.y + 0.45) {
    const dx = tip.x - f.pivot.x;
    const dy = tip.y - f.pivot.y;
    const len2 = dx * dx + dy * dy;
    const t = clamp(((ball.x - f.pivot.x) * dx + (ball.y - f.pivot.y) * dy) / len2, 0, 1);
    const cx = f.pivot.x + dx * t;
    const cy = f.pivot.y + dy * t;
    const dist = Math.hypot(ball.x - cx, ball.y - cy);
    if (dist < BALL_R + FLIPPER_R + 0.18) {
      run.flippers[side].batted = true;
      // The shot leaves along a direction set by WHERE the ball
      // met the flipper (t: 0 at the pivot, 1 at the tip). Near
      // the pivot the shot crosses the table; near the tip it goes
      // straight up the same side — the classic pinball aim model,
      // and the reason flip TIMING is the skill. A slice of the
      // incoming velocity survives for feel. No assist, no
      // auto-flip: the player's own timed tap does the work.
      const speed = 11.5 + 3.5 * t;
      const spread = (30 - 40 * t) * DEG; // +30deg cross .. -10deg same-side
      const dir = side === 'left' ? 1 : -1;
      const keepX = ball.vx * 0.2;
      ball.vx = dir * Math.sin(spread) * speed + keepX;
      ball.vy = -Math.cos(spread) * speed;
      capSpeed(ball);
      run.cleanShot = true;
      pushEvent(run, 'bat', ball.x, ball.y, { side });
      return;
    }
  }
  // Resting / returning flipper: plain segment collision (very
  // low restitution — an untimed flipper deadens the ball and
  // lets it roll off toward the drain; only a timed swing saves
  // it, so mashing cannot keep the ball alive by luck).
  const seg = { x1: f.pivot.x, y1: f.pivot.y, x2: tip.x, y2: tip.y };
  collideSegment(ball, seg, FLIPPER_R, 0.08);
}

// ---------------------------------------------------------------- step
function finishClear(run) {
  run.phase = 'won';
  const ballBonus = run.ballsLeft * SCORE.ballBonus;
  const timeBonus = Math.max(0, Math.round((run.table.parTime - run.time) * SCORE.timeBonusPerSec));
  run.scoreParts = {
    play: run.score,
    balls: ballBonus,
    time: timeBonus,
  };
  run.score += ballBonus + timeBonus;
  pushEvent(run, 'clear', run.table.gate.x, run.table.gate.y, { score: run.score });
}

function drain(run) {
  const inWindow = run.time - run.launchAt <= BALL_SAVE_WINDOW;
  if (inWindow && run.savesLeft > 0) {
    run.savesLeft--;
    run.savesUsed++;
    run.phase = 'ready';
    run.ball.x = 4.57; run.ball.y = 15.15; run.ball.vx = 0; run.ball.vy = 0;
    pushEvent(run, 'ballsave', 0, 15.5);
    return;
  }
  run.ballsLeft--;
  run.ballsUsed++;
  run.savesLeft = 1; // the next ball gets its own ball-save grace
  pushEvent(run, 'drain', run.ball.x, run.ball.y, { ballsLeft: run.ballsLeft });
  if (run.ballsLeft <= 0) {
    run.phase = 'lost';
    run.failReason = 'drained';
    run.scoreParts = { play: run.score, balls: 0, time: 0 };
    pushEvent(run, 'gameover', run.ball.x, run.ball.y);
  } else {
    run.phase = 'ready';
    run.ball.x = 4.57; run.ball.y = 15.15; run.ball.vx = 0; run.ball.vy = 0;
  }
}

function substep(run, dt) {
  const ball = run.ball;
  // flipper swing clocks
  for (const side of ['left', 'right']) {
    const f = run.flippers[side];
    if (f.swingT >= 0) {
      f.swingT += dt;
      if (f.swingT >= FLIP_UP_TIME + FLIP_HOLD_TIME + FLIP_RETURN_TIME) f.swingT = -1;
    }
  }
  if (run.phase !== 'playing') return;
  run.time += dt;
  for (let i = 0; i < run.bumperCool.length; i++) {
    if (run.bumperCool[i] > 0) run.bumperCool[i] -= dt;
  }
  if (run.gateCool > 0) run.gateCool -= dt;
  if (run.targetCool > 0) run.targetCool -= dt;

  // integrate
  ball.vy += GRAVITY * dt;
  capSpeed(ball);
  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt;

  // walls (any touch ends the clean shot)
  for (const w of run.table.walls) {
    if (collideSegment(ball, w, 0.06, WALL_RESTITUTION)) run.cleanShot = false;
  }
  // posts
  for (const p of run.table.posts) {
    if (collideCircle(ball, p.x, p.y, POST_R, 0.9)) run.cleanShot = false;
  }
  // bumpers (active: bounce + boost + score)
  run.table.bumpers.forEach((b, i) => {
    const hit = collideCircle(ball, b.x, b.y, BUMPER_R, 0.92, BUMPER_MIN_SPEED);
    if (hit) run.cleanShot = false;
    if (hit && run.bumperCool[i] <= 0) {
      run.bumperCool[i] = 0.08;
      run.score += SCORE.bumper;
      pushEvent(run, 'bumper', b.x, b.y, { index: i });
    }
  });
  // flippers
  collideFlipper(run, 'left');
  collideFlipper(run, 'right');
  capSpeed(ball);

  // targets (sensors — a target lights only on a CLEAN up-table
  // shot: straight off a flipper (or the launch) with no wall /
  // bumper / post touches since. A ball rolling down over the
  // pad, or bouncing in off a bumper, does not count — aim is
  // the skill, chaos is not. Unclean passes name the reason.
  for (const t of run.table.targets) {
    if (run.litMask & (1 << t.index)) continue;
    const d = Math.hypot(ball.x - t.x, ball.y - t.y);
    if (d < BALL_R + TARGET_R && ball.vy < -0.5) {
      if (run.cleanShot) {
        run.litMask |= (1 << t.index);
        run.score += SCORE.target;
        pushEvent(run, 'target', t.x, t.y, { index: t.index, lit: targetsLit(run) });
      } else if (run.targetCool <= 0) {
        run.targetCool = 1.0;
        pushEvent(run, 'targetunclean', t.x, t.y, { index: t.index });
      }
    }
  }
  // gate (sensor — locked until every target is lit)
  {
    const g = run.table.gate;
    const d = Math.hypot(ball.x - g.x, ball.y - g.y);
    if (d < BALL_R + GATE_R) {
      // Sinking the gate takes a real shot: the ball must be
      // travelling up-table into the gate at speed on a CLEAN
      // shot (straight off a flipper or the launch, no wall /
      // bumper / post touches since) — not drifting down through
      // it or dribbling in off a lucky bounce. Aimed shots sink
      // it; chaos doesn't.
      if (allLit(run) && ball.vy < -2.5 && run.cleanShot) {
        run.score += SCORE.gate;
        finishClear(run);
        return;
      }
      if (!allLit(run) && run.gateCool <= 0) {
        run.gateCool = 1.0;
        pushEvent(run, 'gatelocked', g.x, g.y, { lit: targetsLit(run), total: run.table.targets.length });
      } else if (allLit(run) && !run.cleanShot && run.gateCool <= 0) {
        run.gateCool = 1.0;
        pushEvent(run, 'gateunclean', g.x, g.y);
      }
    }
  }
  // launch-lane catch: a ball that falls back into the lane and
  // settles at the plunger returns to 'ready' with no ball lost.
  if (ball.x > 4.15 && ball.y > 14.6 && Math.hypot(ball.vx, ball.vy) < 2.5) {
    run.phase = 'ready';
    ball.x = 4.57; ball.y = 15.15; ball.vx = 0; ball.vy = 0;
    pushEvent(run, 'lanereturn', ball.x, ball.y);
    return;
  }
  // stuck-ball rescue: if the ball stays within a small radius
  // for >3s (wedged between features, resting in a pocket), give
  // it a firm downhill shove toward open table so no run can
  // stall forever. Position-based, so a jittering wedge counts.
  if (!run.stuckAnchor) run.stuckAnchor = { x: ball.x, y: ball.y };
  if (Math.hypot(ball.x - run.stuckAnchor.x, ball.y - run.stuckAnchor.y) > 0.3) {
    run.stuckAnchor.x = ball.x;
    run.stuckAnchor.y = ball.y;
    run.stuckT = 0;
  } else {
    run.stuckT += dt;
    if (run.stuckT > 3) {
      ball.vx = ball.x > 0 ? -2.2 : 2.2;
      ball.vy = 3.2;
      run.stuckT = 0;
      run.stuckAnchor.x = ball.x;
      run.stuckAnchor.y = ball.y;
      pushEvent(run, 'stuckrescue', ball.x, ball.y);
    }
  }
  // drain (the y > 17.5 clause is a safety net: no ball may ever
  // fall out of the world without costing a ball)
  if ((ball.y > 16.3 && ball.x < 4.15) || ball.y > 17.5) drain(run);
}

export function step(run, dt) {
  if (!run) return;
  run.acc += Math.min(dt, 0.25);
  while (run.acc >= STEP_DT) {
    substep(run, STEP_DT);
    run.acc -= STEP_DT;
    if (run.phase === 'won' || run.phase === 'lost') { run.acc = 0; break; }
  }
}

export function rankFor(run) {
  if (!run || run.phase !== 'won') return null;
  if (run.score >= run.table.parScore && run.time <= run.table.parTime) return 'S';
  if (run.score >= run.table.parScore * 0.7) return 'A';
  return 'B';
}

// ---------------------------------------------------------------- save
export function defaultSave() {
  return {
    version: 1,
    unlocked: 1,
    best: {},
    settings: {
      volume: 60,
      shake: 100,
      music: true,
      sfx: true,
      muted: false,
      flash: true,
      textSize: 'normal',
      contrast: false,
    },
  };
}

export function serializeSave(save) {
  return JSON.stringify(save);
}

export function parseSave(text) {
  const base = defaultSave();
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') return base;
    if (typeof data.unlocked === 'number') base.unlocked = clamp(Math.floor(data.unlocked), 1, TABLES.length);
    if (data.best && typeof data.best === 'object') {
      for (const [k, v] of Object.entries(data.best)) {
        if (v && typeof v.score === 'number') {
          base.best[k] = { score: v.score, time: typeof v.time === 'number' ? v.time : 0, rank: ['S', 'A', 'B'].includes(v.rank) ? v.rank : null };
        }
      }
    }
    if (data.settings && typeof data.settings === 'object') {
      Object.assign(base.settings, data.settings);
    }
    return base;
  } catch {
    return base;
  }
}

export function recordBest(save, tableId, result) {
  const prev = save.best[tableId];
  if (!prev || result.score > prev.score) {
    save.best[tableId] = { score: result.score, time: result.time || 0, rank: result.rank || null };
  }
  if (result.won) {
    save.unlocked = Math.max(save.unlocked, Math.min(TABLES.length, tableId + 1));
  }
  return save;
}

export function isTableUnlocked(save, tableId) {
  return tableId <= (save.unlocked || 1);
}

// ---------------------------------------------------------------- feedback tiers
export const FEEDBACK_TIERS = {
  small: { trauma: [0.10, 0.20], hitStop: 0 },
  medium: { trauma: [0.30, 0.50], hitStop: 0.05 },
  large: { trauma: [0.70, 1.00], hitStop: 0.12 },
};
export const FEEDBACK_LAYERS = ['sound', 'particles', 'shake', 'flash', 'pop', 'hitstop'];
export const FEEDBACK = {
  launch: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'launch', particles: 10, flash: 0 },
  flip: { tier: 'small', trauma: 0.10, hitStop: 0, sfx: 'flip', particles: 0, flash: 0 },
  bat: { tier: 'medium', trauma: 0.32, hitStop: 0.04, sfx: 'bat', particles: 14, flash: 0 },
  bumper: { tier: 'small', trauma: 0.16, hitStop: 0, sfx: 'bumper', particles: 12, flash: 0 },
  target: { tier: 'medium', trauma: 0.36, hitStop: 0.05, sfx: 'target', particles: 22, flash: 0.25 },
  gatelocked: { tier: 'small', trauma: 0.14, hitStop: 0, sfx: 'denied', particles: 6, flash: 0 },
  gateunclean: { tier: 'small', trauma: 0.14, hitStop: 0, sfx: 'denied', particles: 6, flash: 0 },
  targetunclean: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'denied', particles: 5, flash: 0 },
  lanereturn: { tier: 'small', trauma: 0.10, hitStop: 0, sfx: 'flip', particles: 4, flash: 0 },
  stuckrescue: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'denied', particles: 6, flash: 0 },
  ballsave: { tier: 'medium', trauma: 0.34, hitStop: 0.05, sfx: 'target', particles: 18, flash: 0.2 },
  drain: { tier: 'medium', trauma: 0.40, hitStop: 0.05, sfx: 'drain', particles: 16, flash: 0.15 },
  clear: { tier: 'large', trauma: 0.80, hitStop: 0.12, sfx: 'clear', particles: 60, flash: 0.5 },
  gameover: { tier: 'large', trauma: 0.70, hitStop: 0.10, sfx: 'gameover', particles: 30, flash: 0.3 },
  denied: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'denied', particles: 4, flash: 0 },
};
