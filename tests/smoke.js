// Neon Pinball v0.1.0 — smoke tests for the pure sim (physics.js).
// Run: node tests/smoke.js
import {
  VERSION, TABLES, tableById, createRun, startRun, launch, flip, step,
  targetsLit, allLit, liveScore, rankFor, SCORE,
  defaultSave, serializeSave, parseSave, recordBest, isTableUnlocked,
  FEEDBACK, FEEDBACK_TIERS, FEEDBACK_LAYERS,
  FLIPPERS, flipperTip, flipperAngle, flipperBatting,
} from '../physics.js';

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name); }
  else { failed++; console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

function runSteps(run, seconds) {
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps; i++) step(run, 1 / 60);
  run.events.length = 0;
}

console.log('smoke: Neon Pinball ' + VERSION);
check('version is 0.1.0', VERSION === '0.1.0', VERSION);
check('3 tables defined', TABLES.length === 3);
check('table pars strictly increasing', TABLES.every((t, i) => i === 0 || t.parScore > TABLES[i - 1].parScore),
  TABLES.map((t) => t.parScore).join(','));

for (const t of TABLES) {
  check(`table ${t.id} ${t.name}: has targets, bumpers, gate, balls`, t.targets.length >= 4 && t.bumpers.length >= 2 && t.gate && t.balls >= 3);
  const run = createRun(t, 1);
  check(`table ${t.id}: starting state is ready, NOT won (no-input loses)`, run.phase === 'ready' && targetsLit(run) === 0);
  check(`table ${t.id}: ball starts on the plunger`, run.ball.x > 4.15 && run.ball.y > 14);
}
check('tableById finds table 2', tableById(2) && tableById(2).id === 2);
check('tableById returns null for a bad id', tableById(99) === null);
check('startRun rejects unknown table', startRun(999) === null);
check('table 1 teaches via a lane rollover target (not extra balls)',
  TABLES[0].targets[0].x > 4.15 && TABLES.every((t) => t.balls >= 3));

// --- teaching table: first target on the natural launch line -------------
{
  const run = startRun(1, 1);
  const out = launch(run);
  check('launch succeeds from ready', out === 'launched' && run.phase === 'playing');
  runSteps(run, 1.5);
  check('first launch lights the teaching target', targetsLit(run) >= 1, `lit=${targetsLit(run)}`);
  check('launch scores the target value', run.score >= SCORE.target, `score=${run.score}`);
}

// --- launch / flip denied reasons are named, never silence ----------------
{
  const run = startRun(1, 1);
  launch(run);
  const out = launch(run);
  check('launch while ball in play is denied by name', out === 'inplay' && run.deniedReason === 'inplay');
  const f = flip(run, 'left');
  check('flipper tap animates even with ball in the launch lane', f === 'flipped' && run.flippers.left.swingT >= 0);
  runSteps(run, 0.05);
  check('flipper angle moves off rest during swing', flipperAngle('left', run.flippers.left.swingT) !== FLIPPERS.left.rest);
  const bad = flip(run, 'middle');
  check('invalid flipper side is denied', bad === 'over');
}
{
  const run = startRun(1, 1);
  run.ballsLeft = 0;
  const out = launch(run);
  check('launch with no balls left is denied by name', out === 'noballs' && run.deniedReason === 'noballs');
}

// --- bumper bounce + score --------------------------------------------------
{
  const run = startRun(1, 1);
  run.phase = 'playing';
  const b = run.table.bumpers[0];
  run.ball.x = b.x; run.ball.y = b.y - 1.2; run.ball.vx = 0; run.ball.vy = 6;
  runSteps(run, 0.4);
  check('bumper bounce reverses the ball', run.ball.vy < 0 || run.ball.y < b.y - 0.5, `vy=${run.ball.vy.toFixed(2)} y=${run.ball.y.toFixed(2)}`);
  check('bumper hit scores', run.score >= SCORE.bumper, `score=${run.score}`);
  check('bumper touch ends the clean shot', run.cleanShot === false);
}

// --- target lighting: clean shots only --------------------------------------
{
  const run = startRun(1, 1);
  run.phase = 'playing';
  const t = run.table.targets[1];
  // clean up-table pass lights it
  run.ball.x = t.x; run.ball.y = t.y + 0.8; run.ball.vx = 0; run.ball.vy = -6;
  run.cleanShot = true;
  runSteps(run, 0.2);
  check('clean up-table shot lights the target', (run.litMask & (1 << t.index)) !== 0);
  check('target scores', run.score >= SCORE.target, `score=${run.score}`);
}
{
  const run = startRun(1, 1);
  run.phase = 'playing';
  const t = run.table.targets[1];
  // unclean pass (after a bumper touch) does NOT light it
  run.ball.x = t.x; run.ball.y = t.y + 0.8; run.ball.vx = 0; run.ball.vy = -6;
  run.cleanShot = false;
  runSteps(run, 0.2);
  check('unclean pass does NOT light the target', (run.litMask & (1 << t.index)) === 0);
}
{
  const run = startRun(1, 1);
  run.phase = 'playing';
  const t = run.table.targets[1];
  // downward pass does not light it either
  run.ball.x = t.x; run.ball.y = t.y - 0.8; run.ball.vx = 0; run.ball.vy = 6;
  run.cleanShot = true;
  runSteps(run, 0.2);
  check('downward pass does NOT light the target', (run.litMask & (1 << t.index)) === 0);
}

// --- gate: locked until all targets lit, clean shot required ----------------
{
  const run = startRun(1, 1);
  run.phase = 'playing';
  const g = run.table.gate;
  run.ball.x = g.x; run.ball.y = g.y + 1.0; run.ball.vx = 0; run.ball.vy = -8;
  run.cleanShot = true;
  runSteps(run, 0.3);
  check('gate without all targets lit does NOT clear', run.phase === 'playing');
}
{
  const run = startRun(1, 1);
  run.phase = 'playing';
  run.litMask = (1 << run.table.targets.length) - 1;
  const g = run.table.gate;
  run.ball.x = g.x; run.ball.y = g.y + 1.0; run.ball.vx = 0; run.ball.vy = -8;
  run.cleanShot = false;
  runSteps(run, 0.3);
  check('unclean gate entry does NOT clear', run.phase === 'playing');
}
{
  const run = startRun(1, 1);
  run.phase = 'playing';
  run.litMask = (1 << run.table.targets.length) - 1;
  const g = run.table.gate;
  run.ball.x = g.x; run.ball.y = g.y + 1.0; run.ball.vx = 0; run.ball.vy = -8;
  run.cleanShot = true;
  runSteps(run, 0.3);
  check('clean gate entry with all targets lit clears the table', run.phase === 'won', `phase=${run.phase}`);
  check('clear names its score parts', run.scoreParts && run.scoreParts.play >= SCORE.gate);
  check('score parts sum to the score',
    run.scoreParts.play + run.scoreParts.balls + run.scoreParts.time === run.score,
    JSON.stringify(run.scoreParts) + ' vs ' + run.score);
  check('clear banks a balls-remaining bonus', run.scoreParts.balls === run.ballsLeft * SCORE.ballBonus);
  check('won run ranks S/A/B', ['S', 'A', 'B'].includes(rankFor(run)));
  const after = flip(run, 'left');
  check('flipping after the run ends is denied (named reason)', after === 'over' && run.deniedReason === 'over');
}

// --- drain costs a ball; ball-save grace ------------------------------------
{
  const run = startRun(1, 1);
  launch(run);
  runSteps(run, 1); // ball in play, still inside the save window
  // force a drain: drop the ball through the centre gap
  run.ball.x = 0; run.ball.y = 15.8; run.ball.vx = 0; run.ball.vy = 6;
  const ballsBefore = run.ballsLeft;
  runSteps(run, 0.5);
  check('drain inside the save window returns the ball (no ball lost)',
    run.phase === 'ready' && run.ballsLeft === ballsBefore && run.savesUsed === 1,
    `phase=${run.phase} balls=${run.ballsLeft} saves=${run.savesUsed}`);
  // second drain on the same ball costs it
  launch(run);
  runSteps(run, 0.5);
  run.ball.x = 0; run.ball.y = 15.8; run.ball.vx = 0; run.ball.vy = 6;
  runSteps(run, 0.5);
  check('second drain costs a ball', run.ballsLeft === ballsBefore - 1, `balls=${run.ballsLeft}`);
}
{
  // drain after the save window costs a ball
  const run = startRun(2, 1);
  launch(run);
  run.time = 30; // past the 8s window (launchAt is 0)
  run.ball.x = 0; run.ball.y = 15.8; run.ball.vx = 0; run.ball.vy = 6;
  const before = run.ballsLeft;
  runSteps(run, 0.5);
  check('drain after the save window costs a ball', run.ballsLeft === before - 1);
}
{
  // losing every ball fails the table
  const run = startRun(2, 1);
  run.ballsLeft = 1;
  launch(run);
  run.time = 30;
  run.ball.x = 0; run.ball.y = 15.8; run.ball.vx = 0; run.ball.vy = 6;
  runSteps(run, 0.5);
  check('losing the last ball fails the table', run.phase === 'lost' && run.failReason === 'drained');
}

// --- flipper bat: a timed tap sends the ball back up -------------------------
{
  const run = startRun(1, 1);
  run.phase = 'playing';
  // ball rolling on the left flipper
  const f = FLIPPERS.left;
  const tip = flipperTip('left', -1);
  run.ball.x = (f.pivot.x + tip.x) / 2;
  run.ball.y = (f.pivot.y + tip.y) / 2 - 0.52;
  run.ball.vx = 0.5; run.ball.vy = 0.5;
  flip(run, 'left');
  runSteps(run, 0.3);
  check('timed flipper tap bats the ball up-table', run.ball.vy < -3, `vy=${run.ball.vy.toFixed(2)}`);
  check('bat starts a clean shot', run.cleanShot === true || run.ball.y < 12);
  check('flipper batting window is the up-swing', flipperBatting(0.05) === true && flipperBatting(0.3) === false);
}

// --- ball speed cap + determinism --------------------------------------------
{
  const run = startRun(1, 5);
  run.phase = 'playing';
  run.ball.vx = 40; run.ball.vy = 40;
  runSteps(run, 0.1);
  check('ball speed is capped', Math.hypot(run.ball.vx, run.ball.vy) <= 17.01, `speed=${Math.hypot(run.ball.vx, run.ball.vy).toFixed(2)}`);
}
{
  const a = startRun(2, 42);
  const b = startRun(2, 42);
  launch(a); launch(b);
  runSteps(a, 3); runSteps(b, 3);
  check('sim is deterministic for identical (table, seed, inputs)',
    a.ball.x === b.ball.x && a.ball.y === b.ball.y && a.score === b.score,
    `a=(${a.ball.x.toFixed(3)},${a.ball.y.toFixed(3)}) b=(${b.ball.x.toFixed(3)},${b.ball.y.toFixed(3)})`);
}

// --- save round-trip + unlock bookkeeping -------------------------------------
{
  const save = defaultSave();
  check('default save unlocks table 1 only', isTableUnlocked(save, 1) && !isTableUnlocked(save, 2));
  recordBest(save, 1, { won: true, score: 9000, time: 120, rank: 'A' });
  check('recordBest banks the best score + rank', save.best[1].score === 9000 && save.best[1].rank === 'A');
  check('recordBest unlocks table 2 on a clear', isTableUnlocked(save, 2));
  recordBest(save, 1, { won: false, score: 100, time: 10, rank: null });
  check('a worse score never erases the best', save.best[1].score === 9000);
  const rt = parseSave(serializeSave(save));
  check('save round-trips through JSON', rt.best[1].score === 9000 && rt.unlocked === 2 && rt.best[1].rank === 'A');
  check('parseSave survives garbage', parseSave('not json').unlocked === 1);
  check('parseSave tolerates a missing settings block', parseSave('{"unlocked":2}').settings.volume === 60);
}
{
  check('liveScore starts at 0 and tolerates null', liveScore(startRun(1, 1)) === 0 && liveScore(null) === 0);
  check('rank null when not won', rankFor(startRun(1, 1)) === null);
}
{
  check('feedback bundles cover every event',
    ['launch', 'flip', 'bat', 'bumper', 'target', 'gatelocked', 'gateunclean', 'targetunclean', 'lanereturn', 'ballsave', 'drain', 'clear', 'gameover', 'denied'].every((k) => FEEDBACK[k]));
  check('feedback tiers are ordered small<medium<large',
    FEEDBACK_TIERS.small.trauma[1] < FEEDBACK_TIERS.medium.trauma[0] && FEEDBACK_TIERS.medium.trauma[1] < FEEDBACK_TIERS.large.trauma[0]);
  check('feedback layers named', FEEDBACK_LAYERS.length >= 5);
}

console.log(`smoke: ${passed}/${passed + failed} passed`);
if (failed > 0) process.exit(1);
