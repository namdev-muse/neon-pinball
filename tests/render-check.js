// Neon Pinball v0.1.0 — headless browser render check.
// Serves the game dir over local HTTP, loads it in a headless browser,
// and asserts the M1 core by hook and by eye:
//   - the menu renders over a LIVE 3D demo (the decision bot plays
//     table 1 behind the menu), with no version/engine text
//     anywhere the player can see, one clear primary Play action,
//     and 3 table cards
//   - Play starts table 1 with the HUD; Launch sends the ball up
//     the lane ON SCREEN (screen-space asserted) and lights the
//     teaching target
//   - a flipper tap visibly bats the ball back up-table on screen
//     (screen-space asserted — Drift M2 lesson)
//   - named denied cues: launching while the ball is in play names
//     the reason (Tide lesson), never silence
//   - the autopilot (decision bot, 4x sim) clears table 1 and
//     table 3 in the real browser; the complete screen shows
//     score + parts + rank; the best score is saved; table 2 unlocks
//   - pause focuses Resume; Enter resumes
//   - ?table=2 / ?table=3 jump straight into those tables (the
//     playtest path); table 3 is the last table (All Tables Clear)
//   - feel state returns to rest; shake/flash/music toggles work; the
//     FPS guard steps the DPR cap down on a 2x-DPI page
//   - portrait layout fits with the HUD visible
//   - zero console errors and zero page errors
//
// Run: node tests/render-check.js (chromium headless shell; Three.js is
// fulfilled from a local curl cache via page.route so the check does
// not depend on CDN reachability from the browser — the shipped game
// still loads Three.js from the CDN, same setup as neon-glide).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';

const GAME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS_DIR = path.join(os.tmpdir(), 'neon-pinball-render-check');
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
const THREE_CACHE = path.join(os.tmpdir(), 'neon-pinball-three-0.160.0.module.js');

async function fetchThreeModule() {
  try {
    const st = fs.statSync(THREE_CACHE);
    if (st.size > 100000) return THREE_CACHE;
  } catch { /* not cached yet */ }
  await new Promise((resolve, reject) => {
    execFile('curl', ['-s', '-o', THREE_CACHE, THREE_URL], (err) => (err ? reject(err) : resolve()));
  });
  const st = fs.statSync(THREE_CACHE);
  if (st.size < 100000) throw new Error('downloaded Three.js module is unexpectedly small');
  return THREE_CACHE;
}

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
function findHeadlessShell() {
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const entry of fs.readdirSync(base)) {
      const candidate = path.join(base, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch { /* cache dir missing */ }
  return null;
}
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [
    '../node_modules/playwright-core',
    '../../neon-tumble/node_modules/playwright-core',
    '../../neon-surge/node_modules/playwright-core',
    '../../neon-hexfall/node_modules/playwright-core',
  ];
  for (const c of candidates) {
    try { return require(fileURLToPath(new URL(c, import.meta.url))); } catch { /* try next */ }
  }
  throw new Error('playwright-core not found (looked in neon-pinball, neon-tumble, neon-surge and neon-hexfall node_modules)');
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.join(GAME_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(GAME_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const { chromium } = loadPlaywright();
const errors = [];
const failures = [];
function check(name, cond, extra) {
  if (cond) console.log('  PASS ' + name);
  else { failures.push(name); console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

let browser;
try {
  const cached = await fetchThreeModule();
  const executablePath = findHeadlessShell();
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
  });
  fs.mkdirSync(SHOTS_DIR, { recursive: true });

  async function newPage(context, tag) {
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`${tag} console: ${msg.text()}`); });
    page.on('pageerror', (err) => errors.push(`${tag} pageerror: ${String(err)}`));
    await page.route(THREE_URL, (route) => route.fulfill({ path: cached }));
    return page;
  }

  // --- menu ---------------------------------------------------------------
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const page = await newPage(context, 'menu');
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => window.__pinball, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  const menuText = await page.evaluate(() => document.body.innerText);
  check('menu shows the game title', /NEON\s*PINBALL/i.test(menuText));
  check('menu has one clear primary Play action', await page.evaluate(() => {
    const b = document.getElementById('btn-play');
    return b && !b.classList.contains('hidden') && b.textContent.includes('Play');
  }));
  check('no version text on the player-facing menu', !/v0\.1\.0|0\.1\.0/.test(menuText), menuText.slice(0, 200));
  check('no engine text on the player-facing menu', !/three\.js|canvas 2d|webgl/i.test(menuText));
  check('menu lists 3 tables', await page.evaluate(() => window.__pinball.tables.length === 3));
  const demo1 = await page.evaluate(() => window.__pinball.info());
  check('live demo ball exists behind the menu', demo1.phase === 'menu' && demo1.ball !== null, JSON.stringify(demo1));
  await page.waitForTimeout(4000);
  const demo2 = await page.evaluate(() => window.__pinball.info());
  check('live demo plays behind the menu (ball moves / demo steps)',
    demo1.ball.x !== demo2.ball.x || demo1.ball.y !== demo2.ball.y || demo1.demoStep !== demo2.demoStep,
    `(${demo1.ball.x.toFixed(2)},${demo1.ball.y.toFixed(2)},step ${demo1.demoStep}) -> (${demo2.ball.x.toFixed(2)},${demo2.ball.y.toFixed(2)},step ${demo2.demoStep})`);
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'menu-1280x720.png') });
  console.log('render-check: menu shot captured');

  // --- table select ---------------------------------------------------------
  await page.click('#btn-tables');
  await page.waitForFunction(() => !document.getElementById('tables').classList.contains('hidden'), null, { timeout: 5000 });
  check('table select shows 3 table cards', await page.evaluate(() => document.querySelectorAll('#table-grid .track-card').length === 3));
  check('table 1 unlocked, tables 2-3 locked on a fresh save', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#table-grid .track-card')];
    return !cards[0].disabled && cards.slice(1).every((c) => c.disabled);
  }));
  check('locked cards show no rank badge', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#table-grid .track-card')];
    return cards.slice(1).every((c) => !c.querySelector('.tc-rank') && c.textContent.includes('Locked'));
  }));
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'tables-1280x720.png') });
  await page.click('#btn-tables-back');
  await page.waitForFunction(() => window.__pinball.state.phase === 'menu', null, { timeout: 5000 });

  // --- play: launch on screen + teaching target + flipper bat -----------------
  await page.click('#btn-play');
  await page.waitForFunction(() => window.__pinball.state.phase === 'playing', null, { timeout: 5000 });
  check('Play starts table 1', await page.evaluate(() => window.__pinball.state.tableId === 1));
  check('HUD is visible while playing', await page.evaluate(() => !document.getElementById('hud').classList.contains('hidden')));
  check('flipper controls are visible while playing', await page.evaluate(() => !document.getElementById('touch-controls').classList.contains('hidden')));
  const audio = await page.evaluate(() => window.__pinball.audio());
  check('music loop runs after Play (audio live, scheduler on)', audio.hasAudio && audio.musicOn && audio.musicPlaying, JSON.stringify(audio));
  await page.waitForTimeout(800); // ready beat
  const before = await page.evaluate(() => window.__pinball.info());
  check('ball starts on the plunger (ready)', before.runPhase === 'ready', JSON.stringify(before));
  await page.evaluate(() => window.__pinball.launch());
  await page.waitForTimeout(900);
  const afterLaunch = await page.evaluate(() => window.__pinball.info());
  check('screen space: launching moves the ball ON SCREEN',
    Math.hypot(afterLaunch.ballScreen.x - before.ballScreen.x, afterLaunch.ballScreen.y - before.ballScreen.y) > 20,
    `(${before.ballScreen.x.toFixed(0)},${before.ballScreen.y.toFixed(0)}) -> (${afterLaunch.ballScreen.x.toFixed(0)},${afterLaunch.ballScreen.y.toFixed(0)})`);
  // Headless sim time runs slower than wall time (frame dt is
  // clamped), so wait for the lane target to light rather than
  // assuming 900ms of wall time covers the launch flight.
  await page.waitForFunction(() => window.__pinball.info().lit >= 1, null, { timeout: 30000 }).catch(() => {});
  const litInfo = await page.evaluate(() => window.__pinball.info());
  check('launch lights the teaching target', litInfo.lit >= 1, JSON.stringify(litInfo));
  check('HUD targets counter follows', await page.evaluate(() =>
    document.getElementById('hud-targets').textContent.includes('Targets 1/5')),
    await page.evaluate(() => document.getElementById('hud-targets').textContent));
  check('launch bundle fired (launch counter)', await page.evaluate(() => window.__pinball.feel().fxCounts.launch >= 1));
  check('target bundle fired (target counter)', await page.evaluate(() => window.__pinball.feel().fxCounts.target >= 1));
  check('music lifts with the first target (lift >= 1)', await page.evaluate(() => window.__pinball.audio().lift >= 1),
    await page.evaluate(() => JSON.stringify(window.__pinball.audio())));
  // Denied cue: launch again while the ball is in play.
  await page.evaluate(() => window.__pinball.launch());
  check('launch-in-play is denied by name (toast, never silence)', await page.evaluate(() =>
    window.__pinball.info().lastDenied === 'inplay' &&
    document.getElementById('hud-toast').textContent.includes('already in play')));
  check('denied bundle fired (denied counter)', await page.evaluate(() => window.__pinball.feel().fxCounts.denied >= 1));
  // Flipper bat: wait for the ball to descend into a flipper zone, flip,
  // and assert the ball is batted back up ON SCREEN.
  await page.evaluate(() => window.__pinball.startTable(1));
  await page.waitForTimeout(700);
  await page.evaluate(() => window.__pinball.launch());
  let batOk = false;
  let batDetail = '';
  for (let attempt = 0; attempt < 5 && !batOk; attempt++) {
    try {
      // Flip while the ball is still above the flipper plane
      // (y < pivot+0.45) so the swing can actually bat it; a
      // bumper bounce alone must not satisfy this check — the
      // bat FX counter has to move.
      await page.waitForFunction(() => {
        const i = window.__pinball.info();
        return i.runPhase === 'playing' && i.ball.vy > 1 && i.ball.y > 12.5 && i.ball.y < 15.0;
      }, null, { timeout: 30000 });
      const pre = await page.evaluate(() => window.__pinball.info());
      const side = pre.ball.x < 0 ? 'left' : 'right';
      await page.evaluate((s) => window.__pinball.flip(s), side);
      await page.waitForFunction(() => window.__pinball.feel().fxCounts.bat >= 1, null, { timeout: 5000 });
      await page.waitForFunction(() => window.__pinball.info().ball.vy < -2, null, { timeout: 5000 });
      const post = await page.evaluate(() => window.__pinball.info());
      batOk = post.ball.vy < -2 && post.ballScreen.y < pre.ballScreen.y + 40;
      batDetail = `side=${side} vy ${pre.ball.vy.toFixed(1)} -> ${post.ball.vy.toFixed(1)} screenY ${pre.ballScreen.y.toFixed(0)} -> ${post.ballScreen.y.toFixed(0)}`;
    } catch (e) {
      batDetail = 'attempt ' + attempt + ': ' + e.message;
      const phase = await page.evaluate(() => window.__pinball.info().runPhase);
      if (phase === 'ready') await page.evaluate(() => window.__pinball.launch());
    }
  }
  check('screen space: flipper tap bats the ball back up-table', batOk, batDetail);
  check('bat bundle fired (bat counter)', await page.evaluate(() => window.__pinball.feel().fxCounts.bat >= 1));
  check('ball trail particles are alive after the bat', await page.evaluate(() => window.__pinball.feel().particlesAlive > 0),
    await page.evaluate(() => String(window.__pinball.feel().particlesAlive)));
  // Autopilot clear from a fresh table 1.
  await page.evaluate(() => window.__pinball.startTable(1));
  await page.evaluate(() => window.__pinball.autopilot(true));
  await page.waitForTimeout(3000);
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'gameplay-1280x720.png') });
  console.log('render-check: gameplay shot captured');
  await page.waitForFunction(() => window.__pinball.state.phase === 'complete', null, { timeout: 240000 });
  const final = await page.evaluate(() => window.__pinball.state.run);
  check('autopilot (decision bot) clears table 1 in the real browser', final.phase === 'won' && final.table.id === 1, JSON.stringify({ phase: final.phase, score: final.score }));
  check('complete screen shows the score', await page.evaluate(() => /Score \d/.test(document.getElementById('complete-score').textContent)));
  check('complete screen names the score parts', await page.evaluate(() =>
    /Play \d+ \+ Balls \d+ \+ Time \d+ = \d+/.test(document.getElementById('complete-parts').textContent)),
    await page.evaluate(() => document.getElementById('complete-parts').textContent));
  check('complete screen shows the clear rank badge', await page.evaluate(() =>
    /^RANK [SAB]$/.test(document.getElementById('complete-rank').textContent.trim())));
  check('clear bundle fired (clear counter)', await page.evaluate(() => window.__pinball.feel().fxCounts.clear >= 1));
  check('best score is saved after the clear', await page.evaluate(() => {
    const s = window.__pinball.save;
    return s.best && s.best[1] && s.best[1].score > 0;
  }));
  check('clearing table 1 unlocks table 2', await page.evaluate(() => window.__pinball.save.unlocked >= 2));
  check('rank is saved per table (best.rank set)', await page.evaluate(() =>
    ['S', 'A', 'B'].includes(window.__pinball.save.best[1].rank)));
  await page.evaluate(() => window.__pinball.autopilot(false));
  await page.keyboard.press('r');
  await page.waitForFunction(() => window.__pinball.state.phase === 'playing' && window.__pinball.info().runPhase === 'ready', null, { timeout: 5000 });
  check('R restarts the table from the complete screen', true);
  await page.evaluate(() => window.__pinball.quitToMenu());
  await page.waitForFunction(() => window.__pinball.state.phase === 'menu', null, { timeout: 5000 });
  // Trauma decays on clamped frame dt, so at headless frame rates
  // it needs longer than a fixed 2.5s of wall time to settle.
  await page.waitForFunction(() => {
    const f = window.__pinball.feel();
    return f.trauma === 0 && f.flashT === 0;
  }, null, { timeout: 30000 }).catch(() => {});
  const feelRest = await page.evaluate(() => window.__pinball.feel());
  check('feel state returns to rest (trauma 0, timeScale 1, flash 0)',
    feelRest.trauma === 0 && feelRest.timeScale === 1 && feelRest.flashT === 0,
    JSON.stringify(feelRest));
  check('table card shows the saved rank badge', await page.evaluate(() => {
    const card = document.querySelector('#table-select .track-card');
    const badge = card && card.querySelector('.tc-rank');
    return badge && /^RANK [SAB]$/.test(badge.textContent.trim()) && /rank-[SAB]/.test(badge.className);
  }));
  await context.close();

  // --- pause + ?table=2 playtest path -----------------------------------------
  const context2 = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const page2 = await newPage(context2, 'pause');
  await page2.goto(`http://127.0.0.1:${port}/?table=2`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page2.waitForFunction(() => window.__pinball, null, { timeout: 30000 });
  await page2.waitForFunction(() => window.__pinball.state.phase === 'playing', null, { timeout: 5000 });
  check('?table=2 jumps straight into table 2', await page2.evaluate(() => window.__pinball.state.tableId === 2));
  await page2.evaluate(() => window.__pinball.pause());
  await page2.waitForFunction(() => window.__pinball.state.phase === 'paused', null, { timeout: 5000 });
  check('pause shows the pause screen with Resume focused', await page2.evaluate(() => document.activeElement && document.activeElement.id === 'btn-resume'));
  await page2.keyboard.press('Enter');
  await page2.waitForFunction(() => window.__pinball.state.phase === 'playing', null, { timeout: 5000 });
  check('Enter resumes the run', true);
  // HUD resets on restart (no stale max — Tide lesson).
  await page2.evaluate(() => window.__pinball.startTable(2));
  check('HUD resets on restart (targets 0, full balls, gate locked)',
    await page2.evaluate(() =>
      document.getElementById('hud-targets').textContent.includes('Targets 0/4') &&
      document.getElementById('hud-gate').textContent.includes('locked') &&
      document.querySelectorAll('#hud-balls-pips .ball-pip:not(.spent)').length === 3),
    await page2.evaluate(() => document.getElementById('hud-targets').textContent + ' / ' + document.getElementById('hud-gate').textContent));
  await context2.close();

  // --- ?table=3 last-table playtest path ---------------------------------------
  const context3 = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const page3 = await newPage(context3, 'table3');
  await page3.goto(`http://127.0.0.1:${port}/?table=3`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page3.waitForFunction(() => window.__pinball, null, { timeout: 30000 });
  await page3.waitForFunction(() => window.__pinball.state.phase === 'playing', null, { timeout: 5000 });
  check('?table=3 jumps straight into table 3', await page3.evaluate(() => window.__pinball.state.tableId === 3));
  const c3 = await page3.evaluate(() => window.__pinball.info());
  check('table 3 has 5 targets', c3.total === 5, JSON.stringify(c3));
  await page3.evaluate(() => window.__pinball.autopilot(true));
  await page3.waitForFunction(() => window.__pinball.state.phase === 'complete', null, { timeout: 300000 });
  check('autopilot clears table 3 (all targets lit + gate sunk)', await page3.evaluate(() => window.__pinball.state.run.phase === 'won'));
  check('last-table complete screen hides Next, titles All Tables Clear', await page3.evaluate(() =>
    document.getElementById('btn-next').classList.contains('hidden') &&
    document.getElementById('complete-title').textContent === 'All Tables Clear'));
  await page3.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'table3-1280x720.png') });
  console.log('render-check: table 3 shot captured');
  await context3.close();

  // --- toggles + FPS guard -------------------------------------------------------
  const contextG = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const pageG = await newPage(contextG, 'fps-guard');
  await pageG.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pageG.waitForFunction(() => window.__pinball, null, { timeout: 30000 });
  await pageG.evaluate(() => window.__pinball.setFlash(false));
  check('flash toggle turns flashing off (persisted)', await pageG.evaluate(() => window.__pinball.feel().flashEnabled === false && window.__pinball.save.settings.flash === false));
  await pageG.evaluate(() => window.__pinball.setFlash(true));
  await pageG.evaluate(() => window.__pinball.setMusic(false));
  check('music toggle stops the loop', await pageG.evaluate(() => window.__pinball.audio().musicPlaying === false));
  await pageG.evaluate(() => window.__pinball.setMusic(true));
  await pageG.evaluate(() => window.__pinball.setShake(0));
  check('shake slider at 0 gates the shake (amplitude 0)', await pageG.evaluate(() => {
    const f = window.__pinball.feel();
    return f.shakeSetting === 0 && f.shakeAmp === 0;
  }));
  await pageG.evaluate(() => window.__pinball.setShake(1));
  check('shake slider restores to 100%', await pageG.evaluate(() => window.__pinball.feel().shakeSetting === 1));
  await pageG.evaluate(() => window.__pinball.setTextSize('large'));
  check('large text applies the text-large body class and persists',
    await pageG.evaluate(() => document.body.classList.contains('text-large') && window.__pinball.save.settings.textSize === 'large'));
  await pageG.evaluate(() => window.__pinball.setContrast(true));
  check('high contrast applies the high-contrast body class and persists',
    await pageG.evaluate(() => document.body.classList.contains('high-contrast') && window.__pinball.save.settings.contrast === true));
  await pageG.evaluate(() => { window.__pinball.setTextSize('normal'); window.__pinball.setContrast(false); });
  check('accessibility toggles switch back off',
    await pageG.evaluate(() => !document.body.classList.contains('text-large') && !document.body.classList.contains('high-contrast')));
  await pageG.waitForTimeout(1200);
  check('perf readout names fps and render scale',
    await pageG.evaluate(() => /\d+ fps · render scale [\d.]+x/.test(document.getElementById('perf-line').textContent)),
    await pageG.evaluate(() => document.getElementById('perf-line').textContent));
  check('fps hook reports the guard state',
    await pageG.evaluate(() => { const f = window.__pinball.fps(); return typeof f.fps === 'number' && f.dprCap <= 2 && f.dprCap >= 1; }));
  const backingBefore = await pageG.evaluate(() => {
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    window.dispatchEvent(new Event('resize'));
    return document.querySelector('#game-container canvas').width;
  });
  const capBefore = await pageG.evaluate(() => window.__pinball.dprCap);
  check('high-DPI backing store matches the current DPR cap', backingBefore === Math.round(1280 * capBefore), `canvas width=${backingBefore} cap=${capBefore}`);
  await pageG.evaluate(() => { window.__pinball.triggerFpsGuard(); window.__pinball.triggerFpsGuard(); });
  check('FPS guard drops the DPR cap to 1', await pageG.evaluate(() => window.__pinball.dprCap === 1));
  const backingAfter = await pageG.evaluate(() => document.querySelector('#game-container canvas').width);
  check('canvas backing store shrinks to 1x after the guard', backingAfter === 1280, `canvas width=${backingAfter}`);
  check('fps hook names the active FPS guard', await pageG.evaluate(() => window.__pinball.fps().guardActive === true));
  await contextG.close();

  // --- portrait framing ------------------------------------------------------------
  const contextP = await browser.newContext({ viewport: { width: 540, height: 1170 }, timezoneId: 'Asia/Bangkok' });
  const pageP = await newPage(contextP, 'portrait');
  await pageP.goto(`http://127.0.0.1:${port}/?table=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pageP.waitForFunction(() => window.__pinball && window.__pinball.state.phase === 'playing', null, { timeout: 30000 });
  check('portrait HUD is visible (no clipped HUD)',
    await pageP.evaluate(() => {
      const hud = document.getElementById('hud');
      const r = hud.getBoundingClientRect();
      return !hud.classList.contains('hidden') && r.width > 0 && r.top >= 0;
    }));
  const portraitSpan = await pageP.evaluate(() => window.__pinball.info().tableSpanFrac);
  check('portrait table fills the width (span frac 0.7-1.02)',
    portraitSpan > 0.7 && portraitSpan < 1.02, `frac=${portraitSpan}`);
  await pageP.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'portrait-gameplay.png') });
  console.log('render-check: portrait shot captured');
  await contextP.close();

  if (errors.length > 0) {
    console.error('render-check: console/page errors:');
    for (const e of errors) console.error('  ' + e);
    failures.push(`${errors.length} console/page error(s)`);
  }
} catch (err) {
  console.error('render-check: FAIL —', err.message);
  failures.push(err.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.close();
}

if (failures.length > 0) { console.error(`render-check: ${failures.length} failure(s)`); process.exit(1); }
console.log(`render-check: PASS — shots in ${SHOTS_DIR} — INSPECT BY EYE (menu, tables, gameplay, table 3, portrait)`);
