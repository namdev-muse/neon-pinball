// Neon Pinball v0.1.0 — Three.js presentation layer.
// Pure sim lives in physics.js (no DOM, no Three.js). This file owns
// rendering, input, audio, game feel and the screen stack.
import * as THREE from 'three';
import {
  VERSION, TABLES, tableById, createRun, startRun, launch, flip, step,
  targetsLit, allLit, liveScore, rankFor, recordBest, isTableUnlocked,
  defaultSave, parseSave, serializeSave,
  FEEDBACK, clamp, FLIPPERS, FLIPPER_LEN, flipperTip, flipperAngle, flipperReady, mulberry32,
  GRAVITY, SCORE,
} from './physics.js';

const SAVE_KEY = 'neon-pinball-save-v1';
const $ = (id) => document.getElementById(id);

let save;
try {
  save = parseSave(localStorage.getItem(SAVE_KEY) || '');
} catch {
  save = defaultSave();
}
function persistSave() {
  try { localStorage.setItem(SAVE_KEY, serializeSave(save)); } catch { /* private mode */ }
}
const settings = save.settings;

const params = new URLSearchParams(location.search);
const urlTable = Number(params.get('table') || 0);
const urlUnlock = params.get('unlock') === '1';
const urlSeed = Number(params.get('seed') || 0);

// ------------------------------------------------------------------ state
const state = {
  phase: 'menu', // 'menu' | 'playing' | 'paused' | 'complete' | 'gameover'
  screenStack: ['menu'],
  tableId: 1,
  run: null,
  demoRun: null,
  demoStep: 0,
  timeScale: 1,
  hitStopUntil: 0,
  trauma: 0,
  flashT: 0,
  lastDenied: null,
  autopilot: false,
  readyTimer: 0,
  selectedTable: 1,
  seedCounter: 1,
};
const fxCounts = { launch: 0, flip: 0, bat: 0, bumper: 0, target: 0, gatelocked: 0, gateunclean: 0, targetunclean: 0, lanereturn: 0, stuckrescue: 0, ballsave: 0, drain: 0, clear: 0, gameover: 0, denied: 0 };

function currentTable() {
  const run = activeRun();
  return run ? run.table : tableById(1);
}
function activeRun() {
  return state.phase === 'menu' ? state.demoRun : state.run;
}
function nextSeed() {
  state.seedCounter += 1;
  return (urlSeed > 0 ? urlSeed : 1000 + state.seedCounter * 37) >>> 0;
}

// ------------------------------------------------------------------ audio
let audioCtx = null;
let masterGain = null;
let musicOn = settings.music !== false;
let musicPlaying = false;
let musicTimer = null;
let nextNoteTime = 0;
let musicStep = 0;

function ensureAudio() {
  if (audioCtx) { if (audioCtx.state === 'suspended') audioCtx.resume(); return; }
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = (settings.volume ?? 60) / 100 * 0.9;
    masterGain.connect(audioCtx.destination);
  } catch { audioCtx = null; }
}
function tone(freq, dur, type = 'sine', gain = 0.2, slideTo = null, delay = 0) {
  if (!audioCtx || settings.sfx === false || settings.muted) return;
  const t0 = audioCtx.currentTime + delay;
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(g); g.connect(masterGain);
  osc.start(t0); osc.stop(t0 + dur + 0.02);
}
function playSfx(name) {
  if (!audioCtx) return;
  switch (name) {
    case 'launch': tone(220, 0.22, 'sawtooth', 0.12, 660); break;
    case 'flip': tone(180, 0.06, 'square', 0.08, 120); break;
    case 'bat': tone(320, 0.1, 'square', 0.16, 520); tone(90, 0.12, 'sine', 0.2, 50); break;
    case 'bumper': tone(660 + Math.random() * 120, 0.09, 'triangle', 0.16, 990); break;
    case 'target': tone(880, 0.16, 'sine', 0.2); tone(1320, 0.22, 'sine', 0.14, null, 0.05); break;
    case 'denied': tone(140, 0.14, 'square', 0.12, 90); break;
    case 'drain': tone(420, 0.35, 'sawtooth', 0.14, 70); break;
    case 'clear': [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, 'triangle', 0.18, null, i * 0.09)); break;
    case 'gameover': [392, 311, 233, 155].forEach((f, i) => tone(f, 0.26, 'triangle', 0.16, null, i * 0.12)); break;
    default: break;
  }
}
const SCALE = [0, 3, 5, 7, 10, 12, 15];
function musicLift() {
  const run = activeRun();
  if (!run) return 0;
  return Math.min(4, targetsLit(run));
}
function scheduleMusic() {
  if (!audioCtx || !musicPlaying) return;
  const lift = musicLift();
  while (nextNoteTime < audioCtx.currentTime + 0.25) {
    const beat = 60 / 112;
    const stepIdx = musicStep % 16;
    const root = 110; // A2
    if (stepIdx % 4 === 0) {
      const t0 = nextNoteTime;
      const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = lift >= 2 && stepIdx === 8 ? root * 2 : root;
      g.gain.setValueAtTime(0.10, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + beat * 1.8);
      osc.connect(g); g.connect(masterGain);
      osc.start(t0); osc.stop(t0 + beat * 1.9);
    }
    if (stepIdx === 0) {
      const padNotes = lift >= 1 ? [0, 3, 7, 10] : [0, 3, 7];
      for (const semis of padNotes) {
        const t0 = nextNoteTime;
        const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = root * 2 * Math.pow(2, semis / 12);
        g.gain.setValueAtTime(0.035, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + beat * 8);
        osc.connect(g); g.connect(masterGain);
        osc.start(t0); osc.stop(t0 + beat * 8.1);
      }
    }
    const density = stepIdx % Math.max(1, 5 - lift) === 0;
    if (density && stepIdx % 2 === 0) {
      const semis = SCALE[(musicStep * 3 + lift) % SCALE.length] + (lift >= 3 ? 12 : 0);
      const t0 = nextNoteTime;
      const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = root * 4 * Math.pow(2, semis / 12);
      g.gain.setValueAtTime(0.05, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + beat * 0.9);
      osc.connect(g); g.connect(masterGain);
      osc.start(t0); osc.stop(t0 + beat);
    }
    nextNoteTime += beat / 2;
    musicStep += 1;
  }
}
function startMusic() {
  ensureAudio();
  if (!audioCtx || !musicOn || musicPlaying) return;
  musicPlaying = true;
  nextNoteTime = audioCtx.currentTime + 0.05;
  musicTimer = setInterval(scheduleMusic, 80);
}
function stopMusic() {
  musicPlaying = false;
  if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
}
function audioInfo() {
  return {
    hasAudio: !!audioCtx,
    musicOn,
    musicPlaying,
    lift: musicLift(),
    muted: !!settings.muted,
  };
}

// ------------------------------------------------------------------ three setup
let renderer = null;
let scene = null;
let camera = null;
let tableGroup = null;
let ballMesh = null;
let ballTrail = null;
let flipperMeshes = { left: null, right: null };
let bumperVisuals = [];
let targetVisuals = [];
let gateVisual = null;
let dprCap = 2;
let particleScale = 1;
const cameraTarget = new THREE.Vector3(0, 0, 0.4);
const cameraPos = new THREE.Vector3(0, 12.5, 11.5);
const camOffset = new THREE.Vector3();
let webglOk = true;

function tableToWorld(x, y, h = 0) {
  // Table coords (x: -5..5, y: 0..16 top..drain) -> group-local
  // world coords: x stays, table y becomes -z (top away from camera).
  return new THREE.Vector3(x, h, y - 8);
}

function initThree() {
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    webglOk = false;
    $('webgl-error').classList.remove('hidden');
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
  $('game-container').appendChild(renderer.domElement);
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    if (state.phase === 'playing') pauseGame();
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => { onResize(); });

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x050514);
  scene.fog = new THREE.Fog(0x050514, 26, 60);
  camera = new THREE.PerspectiveCamera(50, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 120);
  camera.position.copy(cameraPos);
  camera.lookAt(cameraTarget);

  const hemi = new THREE.HemisphereLight(0x8fd8ff, 0x1a0a3a, 0.95);
  scene.add(hemi);
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
  dirLight.position.set(4, 12, 6);
  scene.add(dirLight);
  const rim = new THREE.PointLight(0x22e6ff, 50, 45);
  rim.position.set(0, 5, -6);
  scene.add(rim);

  // starfield backdrop
  const starGeo = new THREE.BufferGeometry();
  const starPos = new Float32Array(400 * 3);
  for (let i = 0; i < 400; i++) {
    const r = 34 + Math.random() * 20;
    const th = Math.random() * Math.PI * 2;
    const ph = Math.acos(2 * Math.random() - 1);
    starPos[i * 3] = r * Math.sin(ph) * Math.cos(th);
    starPos[i * 3 + 1] = Math.abs(r * Math.cos(ph)) * 0.6 - 4;
    starPos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0x8fd8ff, size: 0.14, transparent: true, opacity: 0.8 }));
  scene.add(stars);

  tableGroup = new THREE.Group();
  tableGroup.rotation.x = -0.16; // tilt the far end away — reads as a real table
  scene.add(tableGroup);

  initParticles();
  window.addEventListener('resize', onResize);
  onResize();
}

function onResize() {
  if (!renderer || !camera) return;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
  camera.updateProjectionMatrix();
  frameCamera(currentTable());
}

// Frame the whole table: landscape fits by height, portrait by width.
function frameCamera(table) {
  if (!camera) return;
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const needH = (8.6 / tanHalfV); // table half-length 8 + margin
  const needW = (5.6 / (tanHalfV * Math.max(0.3, aspect)));
  const dist = Math.max(needH, needW) * 1.02;
  cameraPos.set(0, dist * 0.72, dist * 0.62 + 2.2);
  cameraTarget.set(0, 0, 0.6);
}
function tableSpanFrac() {
  if (!camera) return 0;
  const left = worldToScreen(-5, 0, 0);
  const right = worldToScreen(5, 0, 0);
  return Math.abs(right.x - left.x) / Math.max(1, window.innerWidth);
}

// ------------------------------------------------------------------ particles
const P_MAX = 300;
const pPos = new Float32Array(P_MAX * 3);
const pCol = new Float32Array(P_MAX * 3);
const pVel = new Float32Array(P_MAX * 3);
const pLife = new Float32Array(P_MAX);
let pGeo = null;
let pCursor = 0;
function initParticles() {
  pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  const mat = new THREE.PointsMaterial({ size: 0.15, vertexColors: true, transparent: true, opacity: 0.95 });
  const pts = new THREE.Points(pGeo, mat);
  pts.frustumCulled = false;
  scene.add(pts);
  for (let i = 0; i < P_MAX; i++) pPos[i * 3 + 1] = -100;
}
function spawnParticles(x, y, z, hex, n, spread = 1.6, up = 2.4) {
  if (!pGeo) return;
  const c = new THREE.Color(hex);
  const count = Math.max(1, Math.round(n * particleScale));
  for (let k = 0; k < count; k++) {
    const idx = pCursor; pCursor = (pCursor + 1) % P_MAX;
    pPos[idx * 3] = x; pPos[idx * 3 + 1] = y; pPos[idx * 3 + 2] = z;
    pVel[idx * 3] = (Math.random() - 0.5) * spread * 2;
    pVel[idx * 3 + 1] = Math.random() * up;
    pVel[idx * 3 + 2] = (Math.random() - 0.5) * spread * 2;
    pCol[idx * 3] = c.r; pCol[idx * 3 + 1] = c.g; pCol[idx * 3 + 2] = c.b;
    pLife[idx] = 0.5 + Math.random() * 0.5;
  }
}
function updateParticles(dt) {
  if (!pGeo) return;
  for (let i = 0; i < P_MAX; i++) {
    if (pLife[i] <= 0) continue;
    pLife[i] -= dt;
    if (pLife[i] <= 0) { pPos[i * 3 + 1] = -100; continue; }
    pVel[i * 3 + 1] -= 3.5 * dt;
    pPos[i * 3] += pVel[i * 3] * dt;
    pPos[i * 3 + 1] += pVel[i * 3 + 1] * dt;
    pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
  }
  pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}
function particlesAlive() {
  let n = 0;
  for (let i = 0; i < P_MAX; i++) if (pLife[i] > 0) n++;
  return n;
}

// ------------------------------------------------------------------ feel
function addTrauma(amount) { state.trauma = clamp(state.trauma + amount, 0, 1); }
function hitStop(dur) {
  if (dur <= 0) return;
  state.hitStopUntil = performance.now() + dur * 1000;
}
function flashScreen(strength) {
  if (settings.flash === false) return;
  state.flashT = Math.max(state.flashT, strength);
}
function worldToScreen(x, y, z) {
  const v = new THREE.Vector3(x, y, z);
  if (tableGroup) tableGroup.localToWorld(v);
  v.project(camera);
  return {
    x: (v.x * 0.5 + 0.5) * window.innerWidth,
    y: (-v.y * 0.5 + 0.5) * window.innerHeight,
  };
}
function scorePop(text, screenX, screenY) {
  const el = document.createElement('div');
  el.className = 'pop';
  el.textContent = text;
  el.style.left = screenX + 'px';
  el.style.top = screenY + 'px';
  $('pops').appendChild(el);
  setTimeout(() => el.remove(), 1250);
}
let toastTimer = null;
function toast(msg, seconds = 2.2) {
  const el = $('hud-toast');
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), seconds * 1000);
}
function hideToast() {
  $('hud-toast').classList.remove('show');
}
function feedback(event, worldPos = null, popText = null) {
  const tier = FEEDBACK[event] || FEEDBACK.denied;
  fxCounts[event] = (fxCounts[event] || 0) + 1;
  playSfx(tier.sfx);
  addTrauma(tier.trauma);
  hitStop(tier.hitStop);
  if (tier.flash > 0) flashScreen(tier.flash);
  if (worldPos && tier.particles > 0) {
    const accent = currentTable().accent;
    spawnParticles(worldPos.x, worldPos.y + 0.4, worldPos.z, accent, tier.particles);
  }
  if (popText && worldPos) {
    const s = worldToScreen(worldPos.x, worldPos.y + 0.8, worldPos.z);
    scorePop(popText, s.x, s.y);
  }
}
function feelInfo() {
  const shakeSetting = (settings.shake ?? 100) / 100;
  return {
    trauma: state.trauma,
    shakeSetting,
    shakeAmp: state.trauma * state.trauma * shakeSetting,
    timeScale: performance.now() < state.hitStopUntil ? 0.05 : 1,
    flashT: state.flashT,
    flashEnabled: settings.flash !== false,
    fxCounts: { ...fxCounts },
    particlesAlive: particlesAlive(),
  };
}

// ------------------------------------------------------------------ table scene
function disposeGroup(group) {
  group.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material.dispose();
    }
  });
  group.clear();
}

function buildTableScene(table) {
  if (!tableGroup) return;
  disposeGroup(tableGroup);
  bumperVisuals = [];
  targetVisuals = [];
  gateVisual = null;
  const accent = new THREE.Color(table.accent);

  // table bed
  const bed = new THREE.Mesh(
    new THREE.BoxGeometry(10.6, 0.35, 16.6),
    new THREE.MeshStandardMaterial({ color: 0x0d1440, emissive: 0x081030, roughness: 0.4, metalness: 0.3 }),
  );
  bed.position.set(0, -0.18, 0);
  tableGroup.add(bed);
  const bedEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(bed.geometry),
    new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.9 }),
  );
  bedEdge.position.copy(bed.position);
  tableGroup.add(bedEdge);
  // playfield grid lines for speed read
  const gridMat = new THREE.LineBasicMaterial({ color: 0x2a4a8a, transparent: true, opacity: 0.5 });
  const gridPts = [];
  for (let gx = -4; gx <= 4; gx += 2) gridPts.push(new THREE.Vector3(gx, 0.01, -8), new THREE.Vector3(gx, 0.01, 8));
  for (let gz = -6; gz <= 6; gz += 2) gridPts.push(new THREE.Vector3(-5, 0.01, gz), new THREE.Vector3(5, 0.01, gz));
  const grid = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(gridPts), gridMat);
  tableGroup.add(grid);

  // walls as glowing rails
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x2a1450, emissive: accent, emissiveIntensity: 0.35, roughness: 0.45 });
  for (const w of table.walls) {
    const a = tableToWorld(w.x1, w.y1, 0.22);
    const b = tableToWorld(w.x2, w.y2, 0.22);
    const len = a.distanceTo(b);
    if (len < 0.01) continue;
    const geo = new THREE.BoxGeometry(len, 0.44, 0.16);
    const mesh = new THREE.Mesh(geo, wallMat);
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
    tableGroup.add(mesh);
  }
  // posts
  const postGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.5, 12);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x3a2a6a, emissive: 0x9d4dff, emissiveIntensity: 0.6, roughness: 0.4 });
  for (const p of table.posts) {
    const m = new THREE.Mesh(postGeo, postMat);
    const w = tableToWorld(p.x, p.y, 0.25);
    m.position.copy(w);
    tableGroup.add(m);
  }
  // bumpers: glowing cylinders with a cap ring
  const bumperGeo = new THREE.CylinderGeometry(0.55, 0.62, 0.55, 20);
  const capGeo = new THREE.TorusGeometry(0.42, 0.09, 10, 24);
  table.bumpers.forEach((b, i) => {
    const mat = new THREE.MeshStandardMaterial({ color: 0x40104a, emissive: 0xff3df0, emissiveIntensity: 0.8, roughness: 0.35 });
    const m = new THREE.Mesh(bumperGeo, mat);
    const w = tableToWorld(b.x, b.y, 0.28);
    m.position.copy(w);
    tableGroup.add(m);
    const cap = new THREE.Mesh(capGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xff3df0, emissiveIntensity: 1.2, roughness: 0.3 }));
    cap.rotation.x = Math.PI / 2;
    cap.position.set(w.x, 0.6, w.z);
    tableGroup.add(cap);
    bumperVisuals.push({ mesh: m, cap, index: i, flashT: 0 });
  });
  // targets: floor pads with a floating gem; lit = gold, unlit = dim cyan
  const padGeo = new THREE.CylinderGeometry(0.6, 0.6, 0.08, 20);
  const gemGeo = new THREE.OctahedronGeometry(0.3);
  for (const t of table.targets) {
    const w = tableToWorld(t.x, t.y, 0);
    const pad = new THREE.Mesh(padGeo, new THREE.MeshStandardMaterial({ color: 0x0a2a3a, emissive: 0x22e6ff, emissiveIntensity: 0.5, roughness: 0.4 }));
    pad.position.set(w.x, 0.04, w.z);
    tableGroup.add(pad);
    const gem = new THREE.Mesh(gemGeo, new THREE.MeshStandardMaterial({ color: 0x22e6ff, emissive: 0x22e6ff, emissiveIntensity: 0.9, roughness: 0.25 }));
    gem.position.set(w.x, 0.55, w.z);
    tableGroup.add(gem);
    targetVisuals.push({ pad, gem, index: t.index, popT: 0 });
  }
  // gate: upright torus over a disc, in its pocket
  {
    const w = tableToWorld(table.gate.x, table.gate.y, 0);
    const torus = new THREE.Mesh(
      new THREE.TorusGeometry(0.8, 0.11, 12, 32),
      new THREE.MeshStandardMaterial({ color: 0x554400, emissive: 0xffdf2e, emissiveIntensity: 0.45, roughness: 0.3 }),
    );
    torus.position.set(w.x, 0.85, w.z);
    tableGroup.add(torus);
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.85, 0.85, 0.06, 24),
      new THREE.MeshStandardMaterial({ color: 0x332a00, emissive: 0xffdf2e, emissiveIntensity: 0.3, transparent: true, opacity: 0.5 }),
    );
    disc.position.set(w.x, 0.03, w.z);
    tableGroup.add(disc);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 0.85, 3.2, 16, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffdf2e, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }),
    );
    beam.position.set(w.x, 1.6, w.z);
    tableGroup.add(beam);
    gateVisual = { torus, disc, beam };
  }
  // flippers: pivot groups so rotation matches the sim angle
  const flipGeo = new THREE.BoxGeometry(FLIPPER_LEN, 0.34, 0.34);
  flipGeo.translate(FLIPPER_LEN / 2, 0, 0); // pivot at one end
  for (const side of ['left', 'right']) {
    const f = FLIPPERS[side];
    const pivot = new THREE.Group();
    const w = tableToWorld(f.pivot.x, f.pivot.y, 0.3);
    pivot.position.copy(w);
    const mat = new THREE.MeshStandardMaterial({ color: 0x123a5a, emissive: accent, emissiveIntensity: 0.9, roughness: 0.3 });
    const mesh = new THREE.Mesh(flipGeo, mat);
    pivot.add(mesh);
    const tipBall = new THREE.Mesh(new THREE.SphereGeometry(0.19, 12, 10), mat);
    tipBall.position.set(FLIPPER_LEN, 0, 0);
    pivot.add(tipBall);
    tableGroup.add(pivot);
    flipperMeshes[side] = pivot;
  }
  // ball + trail
  ballMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.35, 20, 16),
    new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xbfd9ff, emissiveIntensity: 0.7, roughness: 0.15, metalness: 0.6 }),
  );
  tableGroup.add(ballMesh);
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(24 * 3), 3));
  ballTrail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.55 }));
  ballTrail.frustumCulled = false;
  tableGroup.add(ballTrail);
  frameCamera(table);
}

const trailPts = [];
function syncBallVisuals(run, t) {
  if (!ballMesh || !run) return;
  const w = tableToWorld(run.ball.x, run.ball.y, 0.35);
  ballMesh.position.copy(w);
  ballMesh.rotation.x += run.ball.vy * 0.02;
  ballMesh.rotation.z -= run.ball.vx * 0.02;
  // trail: live feedback of where the ball IS (never a prediction)
  trailPts.unshift(w.clone());
  if (trailPts.length > 24) trailPts.pop();
  if (ballTrail) {
    const attr = ballTrail.geometry.attributes.position;
    for (let i = 0; i < 24; i++) {
      const p = trailPts[Math.min(i, trailPts.length - 1)] || w;
      attr.setXYZ(i, p.x, p.y, p.z);
    }
    attr.needsUpdate = true;
  }
  // flippers follow sim angles (table angle -> world rotation.y)
  for (const side of ['left', 'right']) {
    const pivot = flipperMeshes[side];
    if (!pivot) continue;
    const a = flipperAngle(side, run.flippers[side].swingT);
    pivot.rotation.y = -a;
  }
  // bumpers flash on hit
  for (const v of bumperVisuals) {
    if (v.flashT > 0) v.flashT = Math.max(0, v.flashT - 0.016);
    const s = 1 + v.flashT * 0.35;
    v.mesh.scale.set(s, 1, s);
    v.mesh.material.emissiveIntensity = 0.8 + v.flashT * 2.2;
    v.cap.material.emissiveIntensity = 1.2 + v.flashT * 2.5;
  }
  // targets: lit = gold + raised gem
  for (const v of targetVisuals) {
    const lit = (run.litMask & (1 << v.index)) !== 0;
    if (v.popT > 0) v.popT = Math.max(0, v.popT - 0.016);
    const pop = 1 + v.popT * 0.8;
    v.gem.scale.set(pop, pop, pop);
    v.gem.rotation.y = t * 2 + v.index;
    v.gem.position.y = (lit ? 0.8 : 0.55) + Math.sin(t * 3 + v.index * 1.7) * 0.06;
    v.gem.material.emissive.setHex(lit ? 0xffdf2e : 0x22e6ff);
    v.gem.material.color.setHex(lit ? 0xffdf2e : 0x22e6ff);
    v.gem.material.emissiveIntensity = lit ? 1.6 : 0.9;
    v.pad.material.emissive.setHex(lit ? 0xffdf2e : 0x22e6ff);
    v.pad.material.emissiveIntensity = lit ? 1.1 : 0.4 + Math.sin(t * 4 + v.index) * 0.12;
  }
  // gate pulses when open
  if (gateVisual) {
    const open = allLit(run);
    const s = 1 + Math.sin(t * 3) * 0.06;
    gateVisual.torus.scale.set(s, s, s);
    gateVisual.torus.material.emissiveIntensity = open ? 1.5 + Math.sin(t * 5) * 0.35 : 0.45;
    gateVisual.disc.material.opacity = open ? 0.6 : 0.25;
    gateVisual.beam.material.opacity = open ? 0.26 + Math.sin(t * 4) * 0.08 : 0;
  }
}

// ------------------------------------------------------------------ decision bot
// The attract-mode / autopilot brain: the same timed-decision bot
// the test harness uses. Reads public sim state, acts only through
// launch()/flip(). Aims by modelling the ballistic arc from the
// public shot constants (speed/spread vs contact point), penalising
// arcs that clip a bumper/post (they'd arrive unclean).
function segDist(px, py, w) {
  const dx = w.x2 - w.x1;
  const dy = w.y2 - w.y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : clamp(((px - w.x1) * dx + (py - w.y1) * dy) / len2, 0, 1);
  return Math.hypot(px - (w.x1 + dx * t), py - (w.y1 + dy * t));
}
function botContactT(run, side) {
  const f = FLIPPERS[side];
  const tip = flipperTip(side, run.flippers[side].swingT);
  const dx = tip.x - f.pivot.x;
  const dy = tip.y - f.pivot.y;
  const len2 = dx * dx + dy * dy;
  return clamp(((run.ball.x - f.pivot.x) * dx + (run.ball.y - f.pivot.y) * dy) / len2, 0, 1);
}
function botBestT(run, side, aim) {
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
const botState = { lastFlipAt: -1, gateAttempts: 0 };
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
// The bot still acts only through launch()/flip() on the real run.
function lookaheadFlip(run, side, aim) {
  // Coarser delay grid than the Node harness bot (9 delays):
  // same search, cheaper per frame in the browser.
  const DELAYS = [0, 0.03, 0.06, 0.09, 0.12, 0.16];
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

function botTick(run) {
  if (!run || run.phase === 'won' || run.phase === 'lost') return;
  if (run.phase === 'ready') { launch(run); return; }
  if (run.phase !== 'playing') return;
  if (run.time - botState.lastFlipAt <= 0.12) return;
  const b = run.ball;
  const side = b.x < -0.1 ? 'left' : b.x > 0.1 ? 'right' : (b.vx <= 0 ? 'left' : 'right');
  // Aim selection: nearest unlit target by ballistic model, or the
  // gate (holding each aim offset for 3 flips before shifting, so
  // survival flips don't cycle the aim away).
  let aim = { x: 0, y: 8 };
  if (allLit(run)) {
    aim = { x: run.table.gate.x + AIM_OFFSETS[Math.floor(botState.gateAttempts / 3) % AIM_OFFSETS.length], y: run.table.gate.y };
  } else {
    let bestD = Infinity;
    for (const t of run.table.targets) {
      if (run.litMask & (1 << t.index)) continue;
      const r = botBestT(run, side, t);
      if (r.dist < bestD) { bestD = r.dist; aim = t; }
    }
  }
  // Flip timing by exact-physics lookahead when the ball is in the
  // flipper zone and the flipper can fire. Only fire when the
  // flipper has mostly returned — a tap during the return is
  // acknowledged but does not re-fire.
  const ready = flipperReady(run.flippers[side].swingT);
  const inZone = b.y > 12.6 && b.y < 16.2;
  let shouldFlip = false;
  if (ready && inZone) {
    const delay = lookaheadFlip(run, side, aim);
    if (delay === 0) {
      shouldFlip = true;
    } else if (delay === -1) {
      // No candidate bats: survival flip if the ball is about to
      // drain past this flipper.
      const t = botContactT(run, side);
      const f = FLIPPERS[side];
      const surfY = f.pivot.y + Math.abs(b.x - f.pivot.x) * Math.tan(28 * Math.PI / 180);
      const distToSurface = (surfY - 0.52) - b.y;
      shouldFlip = b.y > 15.3 || (distToSurface < 0.55 && b.y > 13.8 && t > 0.72);
    }
  }
  if (shouldFlip) {
    flip(run, side);
    botState.lastFlipAt = run.time;
    if (allLit(run)) botState.gateAttempts += 1;
  }
}

// ------------------------------------------------------------------ screens (stack)
const SCREENS = ['menu', 'tables', 'howto', 'settings', 'complete', 'gameover', 'pause'];
function showScreen(id) {
  for (const s of SCREENS) $(s).classList.toggle('hidden', s !== id);
  const playing = id === null;
  $('hud').classList.toggle('hidden', !playing);
  $('touch-controls').classList.toggle('hidden', !playing);
}
function pushScreen(id, focusId) {
  state.screenStack.push(id);
  showScreen(id);
  if (focusId && $(focusId)) $(focusId).focus();
}
function popScreen(focusId) {
  state.screenStack.pop();
  const top = state.screenStack[state.screenStack.length - 1] || null;
  showScreen(top);
  if (focusId && $(focusId)) $(focusId).focus();
  return top;
}
function resetScreens(top) {
  state.screenStack = top ? [top] : [];
  showScreen(top);
}

// ------------------------------------------------------------------ HUD
function fmtTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}
let lastHudLit = -1;
let lastHudBalls = -1;
function updateHud() {
  const run = state.run;
  if (!run) return;
  const table = run.table;
  $('hud-table').textContent = `Table ${table.id} — ${table.name}`;
  $('hud-time').textContent = fmtTime(run.time);
  // Current run state only, never a stale max (Tide lesson).
  $('hud-score').textContent = 'Score ' + liveScore(run);
  const litNow = targetsLit(run);
  const targetsEl = $('hud-targets');
  targetsEl.textContent = `Targets ${litNow}/${table.targets.length}`;
  if (litNow > lastHudLit && lastHudLit >= 0) {
    targetsEl.classList.remove('pulse');
    void targetsEl.offsetWidth;
    targetsEl.classList.add('pulse');
  }
  lastHudLit = litNow;
  if (run.ballsLeft !== lastHudBalls) {
    lastHudBalls = run.ballsLeft;
    const pips = $('hud-balls-pips');
    pips.innerHTML = '';
    for (let i = 0; i < table.balls; i++) {
      const pip = document.createElement('span');
      pip.className = 'ball-pip' + (i < run.ballsLeft ? '' : ' spent');
      pips.appendChild(pip);
    }
  }
  const gateEl = $('hud-gate');
  const open = allLit(run);
  gateEl.textContent = open ? 'Gate OPEN — sink it!' : 'Gate locked';
  gateEl.classList.toggle('open', open);
  $('btn-launch').disabled = run.phase !== 'ready';
}

// ------------------------------------------------------------------ flow
function startTable(id) {
  const table = tableById(id);
  if (!table) return;
  state.tableId = id;
  state.selectedTable = id;
  lastHudLit = -1;
  lastHudBalls = -1;
  state.run = startRun(id, nextSeed());
  state.lastDenied = null;
  state.readyTimer = 0.6;
  state.phase = 'playing';
  botState.lastFlipAt = -1;
  botState.gateAttempts = 0;
  trailPts.length = 0;
  resetScreens(null);
  buildTableScene(table);
  updateHud();
  ensureAudio();
  startMusic();
  toast(table.hint, 3);
}
function startDemo() {
  state.demoRun = startRun(1, 7);
  state.demoStep = 0;
  botState.lastFlipAt = -1;
  botState.gateAttempts = 0;
  trailPts.length = 0;
  buildTableScene(tableById(1));
}
function quitToMenu() {
  hideToast();
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  state.phase = 'menu';
  state.autopilot = false;
  resetScreens('menu');
  renderTableCards();
  updateMenuLines();
  startDemo();
  $('btn-play').focus();
}
function pauseGame() {
  if (state.phase !== 'playing') return;
  state.phase = 'paused';
  pushScreen('pause', 'btn-resume');
}
function resumeGame() {
  if (state.phase !== 'paused') return;
  state.phase = 'playing';
  popScreen();
  showScreen(null);
}
function onRunEnd() {
  hideToast();
  const run = state.run;
  const table = run.table;
  if (run.phase === 'won') {
    recordBest(save, table.id, { won: true, score: run.score, time: run.time, rank: rankFor(run) });
    persistSave();
    state.phase = 'complete';
    const last = table.id >= TABLES.length;
    $('complete-title').textContent = last ? 'All Tables Clear' : 'Table Cleared';
    $('complete-score').textContent = 'Score ' + run.score;
    const p = run.scoreParts || { play: run.score, balls: 0, time: 0 };
    $('complete-parts').textContent = `Play ${p.play} + Balls ${p.balls} + Time ${p.time} = ${run.score}`;
    $('complete-detail').textContent = `${table.name} cleared in ${fmtTime(run.time)} with ${run.ballsLeft} ball${run.ballsLeft === 1 ? '' : 's'} to spare.`;
    const best = save.best[table.id];
    $('complete-best').textContent = best ? `Best on this table: ${best.score}` : '';
    const rank = rankFor(run);
    const rankEl = $('complete-rank');
    rankEl.textContent = rank ? `RANK ${rank}` : '';
    rankEl.className = 'complete-best complete-rank-badge' + (rank ? ` rank-${rank}` : '');
    $('complete-rank-hint').textContent = rank === 'S'
      ? ''
      : `Rank S: score ${table.parScore} or more within ${fmtTime(table.parTime)}.`;
    $('btn-next').classList.toggle('hidden', last);
    pushScreen('complete', last ? 'btn-replay' : 'btn-next');
  } else {
    recordBest(save, table.id, { won: false, score: run.score, time: run.time, rank: null });
    persistSave();
    state.phase = 'gameover';
    $('gameover-title').textContent = 'Table Failed';
    $('gameover-detail').textContent = `Out of balls on ${table.name}. You lit ${targetsLit(run)} of ${table.targets.length} targets and scored ${run.score}.`;
    const best = save.best[table.id];
    $('gameover-best').textContent = best ? `Best on this table: ${best.score}` : '';
    pushScreen('gameover', 'btn-retry');
  }
}

// ------------------------------------------------------------------ table cards / menu lines
function tableCard(table) {
  const unlocked = urlUnlock || isTableUnlocked(save, table.id);
  const best = save.best[table.id];
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'track-card' + (table.id === state.selectedTable ? ' selected' : '');
  btn.disabled = !unlocked;
  const rankBadge = best && best.rank ? `<span class="tc-rank rank-${best.rank}">RANK ${best.rank}</span>` : '';
  btn.innerHTML = unlocked
    ? `<span class="tc-name">${table.id}. ${table.name}${rankBadge}</span>` +
      `<span class="tc-meta">${table.targets.length} targets · ${table.balls} balls · par ${table.parScore}</span>` +
      `<span class="tc-best">${best ? 'Best ' + best.score : 'Not cleared yet'}</span>`
    : `<span class="tc-name">${table.id}. ${table.name}</span><span class="tc-meta">Locked — clear table ${table.id - 1} first</span>`;
  btn.addEventListener('click', () => {
    if (!unlocked) return;
    state.selectedTable = table.id;
    renderTableCards();
    $('table-hint').textContent = table.hint;
    $('tables-hint').textContent = table.hint;
    playSfx('flip');
  });
  btn.addEventListener('dblclick', () => { if (unlocked) startTable(table.id); });
  return btn;
}
function renderTableCards() {
  const strip = $('table-select');
  const grid = $('table-grid');
  strip.innerHTML = '';
  grid.innerHTML = '';
  for (const t of TABLES) {
    strip.appendChild(tableCard(t));
    grid.appendChild(tableCard(t));
  }
  const sel = tableById(state.selectedTable);
  if (sel) {
    $('table-hint').textContent = sel.hint;
    $('tables-hint').textContent = sel.hint;
  }
}
function updateMenuLines() {
  const cleared = TABLES.filter((t) => save.best[t.id] && save.best[t.id].rank).length;
  const ranks = { S: 0, A: 0, B: 0 };
  for (const t of TABLES) {
    const r = save.best[t.id] && save.best[t.id].rank;
    if (r) ranks[r] += 1;
  }
  $('menu-best').textContent = cleared > 0
    ? `${cleared} of ${TABLES.length} tables cleared · Ranks S×${ranks.S} A×${ranks.A} B×${ranks.B}`
    : '';
  const next = TABLES.find((t) => !(save.best[t.id] && save.best[t.id].rank));
  $('menu-hint').textContent = next ? `Next up: Table ${next.id} — ${next.name}` : 'Every table cleared. Chase the S ranks!';
}

// ------------------------------------------------------------------ input
const DENIED_TEXT = {
  inplay: 'Ball already in play — flip!',
  noballs: 'No balls left on this table.',
  over: 'Table over — restart to play again.',
};
function doLaunch() {
  const run = state.run;
  if (!run || state.phase !== 'playing') return;
  const out = launch(run);
  if (out !== 'launched') {
    state.lastDenied = out;
    toast(DENIED_TEXT[out] || 'Launch denied.', 1.6);
  }
  drainEvents(run);
}
function doFlip(side) {
  const run = state.run;
  if (!run || state.phase !== 'playing') return;
  const out = flip(run, side);
  if (out !== 'flipped') {
    state.lastDenied = out;
    toast(DENIED_TEXT[out] || 'Flipper denied.', 1.6);
  }
  drainEvents(run);
}
function drainEvents(run) {
  if (!run) return;
  for (const e of run.events) {
    const w = tableToWorld(e.x ?? run.ball.x, e.y ?? run.ball.y, 0.35);
    switch (e.type) {
      case 'launch': feedback('launch', w, 'LAUNCH'); break;
      case 'flip': feedback('flip', w); break;
      case 'bat': feedback('bat', w); break;
      case 'bumper': {
        feedback('bumper', w, '+100');
        const v = bumperVisuals[e.index];
        if (v) v.flashT = 1;
        break;
      }
      case 'target': {
        feedback('target', w, '+500');
        const v = targetVisuals[e.index];
        if (v) v.popT = 1;
        if (allLit(run)) toast('All targets lit — sink the gate with a clean shot!', 2.6);
        break;
      }
      case 'targetunclean':
        feedback('targetunclean', w);
        toast('Target needs a clean shot — straight off the flipper, no bounces!', 2.2);
        break;
      case 'gatelocked':
        feedback('gatelocked', w);
        toast(`Gate locked — ${e.lit}/${e.total} targets lit.`, 2);
        break;
      case 'gateunclean':
        feedback('gateunclean', w);
        toast('Gate needs a clean shot — no wall or bumper touches on the way!', 2.4);
        break;
      case 'ballsave':
        feedback('ballsave', w, 'BALL SAVED');
        toast('Ball-save! Returned to the plunger.', 2);
        break;
      case 'lanereturn':
        feedback('lanereturn', w);
        toast('Ball returned to the plunger — launch again!', 1.8);
        break;
      case 'stuckrescue':
        feedback('stuckrescue', w);
        toast('Ball nudged free.', 1.4);
        break;
      case 'drain':
        feedback('drain', w, 'DRAINED');
        toast(e.ballsLeft > 0 ? `Drained! ${e.ballsLeft} ball${e.ballsLeft === 1 ? '' : 's'} left — launch when ready.` : 'Drained — last ball gone.', 2.2);
        break;
      case 'clear':
        feedback('clear', w, 'TABLE CLEAR');
        break;
      case 'gameover':
        feedback('gameover', w);
        break;
      case 'denied':
        feedback('denied', w);
        state.lastDenied = e.reason;
        break;
      default: break;
    }
  }
  run.events.length = 0;
}

// ------------------------------------------------------------------ settings wiring
function applySettings() {
  document.body.classList.toggle('text-large', settings.textSize === 'large');
  document.body.classList.toggle('text-xlarge', settings.textSize === 'xlarge');
  document.body.classList.toggle('high-contrast', !!settings.contrast);
  $('volume-range').value = settings.volume ?? 60;
  $('volume-value').textContent = (settings.volume ?? 60) + '%';
  $('shake-range').value = settings.shake ?? 100;
  $('shake-value').textContent = (settings.shake ?? 100) + '%';
  $('shake-range-pause').value = settings.shake ?? 100;
  $('shake-value-pause').textContent = (settings.shake ?? 100) + '%';
  $('music-toggle').checked = settings.music !== false;
  $('sfx-toggle').checked = settings.sfx !== false;
  $('reduce-flashing').checked = settings.flash === false;
  $('text-size-select').value = settings.textSize || 'normal';
  $('high-contrast-toggle').checked = !!settings.contrast;
  const muteLabel = settings.muted ? 'Sound: Off' : 'Sound: On';
  $('btn-mute-menu').textContent = muteLabel;
  $('btn-mute-hud').textContent = muteLabel;
  $('btn-mute-pause').textContent = muteLabel;
  if (masterGain) masterGain.gain.value = (settings.volume ?? 60) / 100 * 0.9;
}
function setMuted(muted) {
  settings.muted = muted;
  persistSave();
  applySettings();
}
function wireSettings() {
  $('volume-range').addEventListener('input', (e) => {
    settings.volume = Number(e.target.value);
    persistSave();
    applySettings();
  });
  const shakeHandler = (e) => {
    settings.shake = Number(e.target.value);
    persistSave();
    applySettings();
  };
  $('shake-range').addEventListener('input', shakeHandler);
  $('shake-range-pause').addEventListener('input', shakeHandler);
  $('music-toggle').addEventListener('change', (e) => {
    settings.music = e.target.checked;
    musicOn = settings.music;
    persistSave();
    if (musicOn) startMusic(); else stopMusic();
  });
  $('sfx-toggle').addEventListener('change', (e) => {
    settings.sfx = e.target.checked;
    persistSave();
  });
  $('reduce-flashing').addEventListener('change', (e) => {
    settings.flash = !e.target.checked;
    persistSave();
  });
  $('text-size-select').addEventListener('change', (e) => {
    settings.textSize = e.target.value;
    persistSave();
    applySettings();
  });
  $('high-contrast-toggle').addEventListener('change', (e) => {
    settings.contrast = e.target.checked;
    persistSave();
    applySettings();
  });
  const muteHandler = () => { ensureAudio(); setMuted(!settings.muted); };
  $('btn-mute-menu').addEventListener('click', muteHandler);
  $('btn-mute-hud').addEventListener('click', muteHandler);
  $('btn-mute-pause').addEventListener('click', muteHandler);
}

// ------------------------------------------------------------------ fps guard
let fpsValue = 60;
let lowFpsStreak = 0;
let fpsFrames = 0;
let fpsTime = 0;
function triggerFpsGuard() {
  if (dprCap > 1) {
    dprCap = Math.max(1, dprCap - 0.5);
    particleScale = Math.max(0.35, particleScale - 0.3);
    onResize();
  }
}
function fpsInfo() {
  return { fps: Math.round(fpsValue), dprCap, guardActive: dprCap < 2, particleScale };
}
function updatePerfLine() {
  $('perf-line').textContent = `Performance: ${Math.round(fpsValue)} fps · render scale ${dprCap.toFixed(2).replace(/\.?0+$/, '')}x`;
}

// ------------------------------------------------------------------ main loop
let lastFrame = performance.now();
let elapsed = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const rawDt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  fpsFrames += 1;
  fpsTime += rawDt;
  if (fpsTime >= 0.5) {
    fpsValue = fpsFrames / fpsTime;
    fpsFrames = 0;
    fpsTime = 0;
    if (fpsValue < 28) {
      lowFpsStreak += 1;
      if (lowFpsStreak >= 3) { triggerFpsGuard(); lowFpsStreak = 0; }
    } else {
      lowFpsStreak = 0;
    }
    updatePerfLine();
  }
  const inHitStop = now < state.hitStopUntil;
  const dt = inHitStop ? rawDt * 0.05 : rawDt;
  elapsed += dt;
  // trauma decay uses real time so shake settles during hit-stop
  state.trauma = Math.max(0, state.trauma - rawDt * 1.6);
  if (state.flashT > 0) {
    state.flashT = Math.max(0, state.flashT - rawDt * 2.2);
    $('hit-flash').style.opacity = String(state.flashT);
  }

  if (state.phase === 'menu' && state.demoRun) {
    const demo = state.demoRun;
    if (demo.phase === 'won' || demo.phase === 'lost') {
      state.demoRun = startRun(1, nextSeed());
      botState.gateAttempts = 0;
    } else {
      botTick(demo);
      step(demo, dt);
      state.demoStep += 1;
      demo.events.length = 0;
    }
    syncBallVisuals(state.demoRun, elapsed);
  } else if (state.phase === 'playing' && state.run) {
    const run = state.run;
    if (state.readyTimer > 0) state.readyTimer -= rawDt;
    if (state.autopilot) {
      // Autopilot plays at 4x so test runs finish in reasonable time.
      for (let i = 0; i < 4; i++) {
        botTick(run);
        step(run, dt);
        if (run.phase === 'won' || run.phase === 'lost') break;
      }
    } else {
      step(run, dt);
    }
    drainEvents(run);
    syncBallVisuals(run, elapsed);
    updateHud();
    if ((run.phase === 'won' || run.phase === 'lost') && state.phase === 'playing') {
      onRunEnd();
    }
  } else if (state.run) {
    syncBallVisuals(state.run, elapsed);
  }

  updateParticles(dt);
  // camera: fixed framing + trauma shake on a visual offset only
  if (camera) {
    const shakeSetting = (settings.shake ?? 100) / 100;
    const amp = state.trauma * state.trauma * shakeSetting * 0.5;
    camOffset.set((Math.random() - 0.5) * amp, (Math.random() - 0.5) * amp, 0);
    camera.position.copy(cameraPos).add(camOffset);
    camera.lookAt(cameraTarget);
  }
  if (renderer && scene && camera) renderer.render(scene, camera);
}

// ------------------------------------------------------------------ wiring
function press(id, fn) {
  $(id).addEventListener('click', () => { ensureAudio(); playSfx('flip'); fn(); });
}
function wireUi() {
  press('btn-play', () => startTable(state.selectedTable));
  press('btn-tables', () => { renderTableCards(); pushScreen('tables', 'btn-tables-back'); });
  press('btn-tables-back', () => popScreen('btn-play'));
  press('btn-howto', () => pushScreen('howto', 'btn-howto-close'));
  press('btn-howto-close', () => popScreen('btn-play'));
  press('btn-settings', () => pushScreen('settings', 'btn-settings-close'));
  press('btn-settings-close', () => popScreen('btn-play'));
  press('btn-pause', () => pauseGame());
  press('btn-resume', () => resumeGame());
  press('btn-restart', () => { resumeGame(); startTable(state.tableId); });
  press('btn-quit', () => quitToMenu());
  press('btn-next', () => startTable(Math.min(TABLES.length, state.tableId + 1)));
  press('btn-replay', () => startTable(state.tableId));
  press('btn-menu-complete', () => quitToMenu());
  press('btn-retry', () => startTable(state.tableId));
  press('btn-menu-over', () => quitToMenu());

  const flipBtn = (id, side) => {
    const el = $(id);
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 120);
      doFlip(side);
    });
  };
  flipBtn('btn-flip-left', 'left');
  flipBtn('btn-flip-right', 'right');
  $('btn-launch').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    $('btn-launch').classList.add('flash');
    setTimeout(() => $('btn-launch').classList.remove('flash'), 120);
    doLaunch();
  });

  document.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    if (key === 'escape') {
      if (state.phase === 'paused') { resumeGame(); return; }
      if (state.screenStack.length > 1) { popScreen('btn-play'); return; }
      if (state.phase === 'playing') { pauseGame(); return; }
      return;
    }
    if (state.phase === 'paused' && key === 'enter') { resumeGame(); return; }
    // R restarts the current table from play and from the
    // complete / game-over screens.
    if (key === 'r' && (state.phase === 'playing' || state.phase === 'complete' || state.phase === 'gameover')) {
      startTable(state.tableId);
      return;
    }
    if (state.phase !== 'playing') return;
    if (key === 'z' || key === 'arrowleft') { e.preventDefault(); doFlip('left'); }
    else if (key === '/' || key === 'arrowright') { e.preventDefault(); doFlip('right'); }
    else if (key === ' ' || key === 'enter') { e.preventDefault(); doLaunch(); }
    else if (key === 'r') { startTable(state.tableId); }
    else if (key === 'p') { pauseGame(); }
    else if (key === 'm') { setMuted(!settings.muted); }
  });
  document.addEventListener('pointerdown', () => ensureAudio(), { once: true });
}

// ------------------------------------------------------------------ test hooks
function info() {
  const run = activeRun();
  const ballW = run ? tableToWorld(run.ball.x, run.ball.y, 0.35) : null;
  const screen = ballW && camera ? worldToScreen(ballW.x, ballW.y, ballW.z) : { x: 0, y: 0 };
  return {
    version: VERSION,
    phase: state.phase,
    tableId: run ? run.table.id : state.tableId,
    runPhase: run ? run.phase : null,
    ball: run ? { x: run.ball.x, y: run.ball.y, vx: run.ball.vx, vy: run.ball.vy } : null,
    ballScreen: screen,
    ballsLeft: run ? run.ballsLeft : 0,
    lit: run ? targetsLit(run) : 0,
    total: run ? run.table.targets.length : 0,
    allLit: run ? allLit(run) : false,
    cleanShot: run ? run.cleanShot : false,
    score: run ? liveScore(run) : 0,
    time: run ? run.time : 0,
    lastDenied: state.lastDenied,
    demoStep: state.demoStep,
    tableSpanFrac: tableSpanFrac(),
    autopilot: state.autopilot,
  };
}

window.__pinball = {
  version: VERSION,
  tables: TABLES,
  get state() { return { phase: state.phase, tableId: state.tableId, run: state.run, screenStack: [...state.screenStack] }; },
  get save() { return save; },
  get dprCap() { return dprCap; },
  info,
  flip: (side) => doFlip(side),
  launch: () => doLaunch(),
  startTable: (id) => startTable(id),
  autopilot: (on) => { state.autopilot = !!on; },
  pause: () => pauseGame(),
  resume: () => resumeGame(),
  quitToMenu: () => quitToMenu(),
  feel: feelInfo,
  audio: audioInfo,
  fps: fpsInfo,
  triggerFpsGuard,
  setShake: (v) => { settings.shake = Math.round(v * 100); persistSave(); applySettings(); },
  setFlash: (on) => { settings.flash = !!on; persistSave(); applySettings(); },
  setMusic: (on) => { settings.music = !!on; musicOn = !!on; persistSave(); if (on) startMusic(); else stopMusic(); },
  setTextSize: (v) => { settings.textSize = v; persistSave(); applySettings(); },
  setContrast: (on) => { settings.contrast = !!on; persistSave(); applySettings(); },
};

// ------------------------------------------------------------------ boot
initThree();
applySettings();
wireSettings();
wireUi();
renderTableCards();
updateMenuLines();
if (urlTable >= 1 && urlTable <= TABLES.length) {
  startTable(urlTable);
} else {
  resetScreens('menu');
  startDemo();
}
requestAnimationFrame(loop);
