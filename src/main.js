import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import Stats from 'three/addons/libs/stats.module.js';
import WebGL from 'three/addons/capabilities/WebGL.js';
import { Physics } from './physics.js';
import { Soldier, loadSoldierModel, loadAnimations } from './soldier.js';
import { Combat, HIT_LABELS } from './combat.js';
import { Crate } from './crate.js';
import { Scenario } from './scenario.js';
import { createBridge } from './bridge.js';
import { createArena } from './arena.js';
import { ArenaScenario } from './arenaScenario.js';
import './style.css';

// ---------- Загрузка: физика (WebAssembly), модели солдат, оружие и анимации — параллельно ----------
const MODELS_URL = `${import.meta.env.BASE_URL}models/`;
const loadingEl = document.getElementById('loading');

if (!WebGL.isWebGL2Available()) {
  loadingEl.textContent =
    'Браузер или видеокарта не поддерживают WebGL 2, поэтому 3D-сцена не запустится. ' +
    'Откройте страницу в свежем Chrome, Edge, Firefox или Safari и проверьте, что включено аппаратное ускорение.';
  throw new Error('WebGL 2 недоступен');
}

let physics, soldierGltf, enemyGltf, m4Gltf, akGltf, animations;
try {
  [physics, soldierGltf, enemyGltf, m4Gltf, akGltf, animations] = await Promise.all([
    Physics.create(),
    loadSoldierModel(`${MODELS_URL}characters/soldier.glb`),
    loadSoldierModel(`${MODELS_URL}characters/enemy.glb`),
    loadSoldierModel(`${MODELS_URL}weapons/rifle_m4.glb`),
    loadSoldierModel(`${MODELS_URL}weapons/rifle_ak.glb`),
    loadAnimations(`${MODELS_URL}animations.json`),
  ]);
} catch (err) {
  loadingEl.textContent = `Не удалось загрузить сцену: ${err.message}`;
  throw err;
}

// ---------- Рендерер: рисует сцену на <canvas> ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
let pixelRatio = Math.min(window.devicePixelRatio, 2);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

// ---------- Сцена ----------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9bb7d4);
scene.fog = new THREE.Fog(0x9bb7d4, 42, 130);

// ---------- Камера и управление мышкой ----------
const SCENE_CAMERA_VIEWS = {
  bridge: {
    side: { position: new THREE.Vector3(-2.2, 6.2, 18.2), target: new THREE.Vector3(-2.0, 0.6, 4), fov: 50 },
    along: { position: new THREE.Vector3(-19, 10, 6.5), target: new THREE.Vector3(-1, 0.5, 4), fov: 55 },
  },
  arena: {
    side: { position: new THREE.Vector3(0, 12.8, 19.5), target: new THREE.Vector3(0, 0.5, 0.4), fov: 48 },
    along: { position: new THREE.Vector3(-15.5, 14.0, 15.5), target: new THREE.Vector3(0, 0.4, 0), fov: 54 },
  },
};
const PORTRAIT_ASPECT = 1;

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 240);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI / 2 - 0.04;
controls.minDistance = 3;
controls.maxDistance = 46;

let currentMode = new URLSearchParams(location.search).get('scene') === 'arena' ? 'arena' : 'bridge';
let cameraMovedByUser = false;
controls.addEventListener('start', () => {
  cameraMovedByUser = true;
});

const viewFor = (aspect) => {
  const views = SCENE_CAMERA_VIEWS[currentMode];
  return aspect < PORTRAIT_ASPECT ? views.along : views.side;
};

function fitCamera() {
  const aspect = window.innerWidth / window.innerHeight;
  const views = SCENE_CAMERA_VIEWS[currentMode];
  const view = viewFor(aspect);
  const sideHalfWidth = Math.tan(THREE.MathUtils.degToRad(views.side.fov / 2)) * (4 / 3);
  const sideFov = 2 * THREE.MathUtils.radToDeg(Math.atan(sideHalfWidth / aspect));
  camera.fov = view === views.side ? Math.max(view.fov, sideFov) : view.fov;
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

function placeCamera() {
  const view = viewFor(camera.aspect);
  camera.position.copy(view.position);
  controls.target.copy(view.target);
  controls.update();
  cameraMovedByUser = false;
}

// ---------- Свет ----------
const hemiLight = new THREE.HemisphereLight(0xdbe8ff, 0x4a4036, 1.2);
scene.add(hemiLight);

const sun = new THREE.DirectionalLight(0xffffff, 2.5);
sun.position.set(10, 15, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -18;
sun.shadow.camera.right = 18;
sun.shadow.camera.top = 18;
sun.shadow.camera.bottom = -18;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 55;
sun.shadow.bias = -0.0005;
scene.add(sun);

// ---------- Дорожный барьер (для сценария «Мост») ----------
function makeBarrierTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#9aa0a6';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#e0b12e';
  ctx.fillRect(0, 0, 256, 20);
  ctx.fillStyle = '#26292e';
  for (let x = -32; x < 288; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 14, 0);
    ctx.lineTo(x + 2, 20);
    ctx.lineTo(x - 12, 20);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
const barrierTexture = makeBarrierTexture();
const OBSTACLE_SIZE = new THREE.Vector3(0.35, 0.5, 2.2);

// ---------- Солдаты (переиспользуются между сценариями без утечек) ----------
const soldier = new Soldier(soldierGltf, {
  name: 'Солдат',
  animations,
  weaponGltf: m4Gltf,
  weaponType: 'M4',
  damage: 15,
  spreadDeg: 1,
  aimLag: 0.35,
});
const enemy = new Soldier(enemyGltf, {
  name: 'Противник',
  animations,
  weaponGltf: akGltf,
  weaponType: 'AK',
  damage: 3,
  spreadDeg: 2,
  aimLag: 0.15,
});
soldier.target = enemy;
enemy.target = soldier;
const soldiers = [soldier, enemy];
for (const s of soldiers) scene.add(s.root);

// ---------- Стрельба и HUD ----------
const hudEl = document.getElementById('hud');
const shotStats = {};
const shotLog = [];

const debugParam = new URLSearchParams(location.search).get('debug');
const DEBUG = debugParam !== null;
const AUTO_RESTART = debugParam === 'auto';
let resetCount = 0;
let frameMs = 0;

function debugCounters() {
  let objects = 0;
  scene.traverse(() => objects++);
  const heap = performance.memory ? `${(performance.memory.usedJSHeapSize / 1048576).toFixed(1)} МБ` : 'н/д';
  return [
    `перезапусков: ${resetCount}`,
    `объектов в сцене: ${objects}`,
    `тел в физике: ${physics.world.bodies.len()}`,
    `коллайдеров: ${physics.world.colliders.len()}`,
    `геометрий: ${renderer.info.memory.geometries}`,
    `текстур: ${renderer.info.memory.textures}`,
    `шейдеров: ${renderer.info.programs.length}`,
    `вызовов отрисовки: ${renderer.info.render.calls}`,
    `кадр: ${frameMs.toFixed(2)} мс`,
    `плотность пикселей: ×${pixelRatio}`,
    `память JS: ${heap}`,
  ].join(' · ');
}

const combat = new Combat(scene, physics, {
  onShot: ({ shooter, type, victim }) => {
    shotStats[type] = (shotStats[type] ?? 0) + 1;
    const what = victim ? `${HIT_LABELS[type]} (${victim.name}, осталось ${victim.health} HP)` : HIT_LABELS[type];
    shotLog.unshift(`${shooter.name} → ${what}`);
    shotLog.length = Math.min(shotLog.length, 4);
    renderHud();
  },
});
for (const s of soldiers) combat.addSoldier(s);

// ---------- Активный сценарий и его окружение ----------
let env = null;
let crates = [];
let primaryCrate = null;
let scenario = null;
let lastStatus = '';

const bridgeBtn = document.getElementById('scene-bridge-btn');
const arenaBtn = document.getElementById('scene-arena-btn');

function attachCrateBreakFx(crate) {
  crate.onBreak = (center, hitPoint) => {
    combat.spawnPuff(hitPoint, 'cover', 4);
    combat.spawnPuff(center.setY(1.2), 'cover', 5);
  };
}

function renderHud() {
  if (!scenario) return;
  const counts = Object.entries(HIT_LABELS)
    .map(([type, label]) => `${label}: ${shotStats[type] ?? 0}`)
    .join(' · ');
  // Арена сама рассказывает, кто за каким ящиком (бойцы перебегают между ящиками)
  const coverText = scenario.coverText ?? `Ящик: ${primaryCrate.status}`;
  const health = [...soldiers.map((s) => `${s.name}: ${s.health} HP`), coverText].join(' · ');
  const label = currentMode === 'arena' ? 'Арена' : 'Противник';
  hudEl.innerHTML =
    `<b>${label}:</b> ${scenario.status}<br>` +
    `<b>Попадания</b> — ${counts}<br>${health}<br>${shotLog.join('<br>')}` +
    (DEBUG ? `<div class="debug">${debugCounters()}</div>` : '');
}

/** Переключает окружение и сценарий («bridge» — мост, «arena» — арена) без утечек памяти и физики. */
function switchScenario(mode) {
  if (env) {
    env.dispose();
    env = null;
  }
  crates = [];
  primaryCrate = null;

  currentMode = mode;
  bridgeBtn.classList.toggle('active', mode === 'bridge');
  arenaBtn.classList.toggle('active', mode === 'arena');

  if (mode === 'bridge') {
    const bridge = createBridge(scene, physics);
    const crate = new Crate(scene, physics, new THREE.Vector3(2.8, 0, 4));
    attachCrateBreakFx(crate);

    const obstacleGeo = new THREE.BoxGeometry(OBSTACLE_SIZE.x, OBSTACLE_SIZE.y, OBSTACLE_SIZE.z);
    const obstacleMat = new THREE.MeshStandardMaterial({ map: barrierTexture, roughness: 0.9 });
    const obstacle = new THREE.Mesh(obstacleGeo, obstacleMat);
    obstacle.position.set(-5, OBSTACLE_SIZE.y / 2, 4);
    obstacle.castShadow = true;
    obstacle.receiveShadow = true;
    scene.add(obstacle);
    const obstacleBody = physics.addFixedBox(OBSTACLE_SIZE.clone().multiplyScalar(0.5), obstacle.position, {
      type: 'obstacle',
    });

    env = {
      update: (dt) => bridge.update(dt),
      dispose: () => {
        crate.dispose();
        physics.removeBody(obstacleBody);
        obstacle.removeFromParent();
        obstacleGeo.dispose();
        obstacleMat.dispose();
        bridge.dispose();
      },
    };
    crates = [crate];
    primaryCrate = crate;

    soldier.spawnPosition.set(-10, 0, 4);
    soldier.spawnFacing = Math.PI / 2;
    soldier.startState = 'idle';
    soldier.routeDef = {
      points: [new THREE.Vector3(-10, 0, 4), new THREE.Vector3(-1, 0, 4)],
      jumpOver: [{ position: obstacle.position.clone(), height: OBSTACLE_SIZE.y }],
      endState: 'shoot',
    };

    enemy.spawnPosition.set(4.85, 0, 4);
    enemy.spawnFacing = -Math.PI / 2;
    enemy.startState = 'duck';
    enemy.routeDef = null;

    scenario = new Scenario({ attacker: soldier, defender: enemy, crate });
  } else {
    const arena = createArena(scene, physics);
    for (const c of arena.crates) attachCrateBreakFx(c);

    env = arena;
    crates = arena.crates;
    primaryCrate = arena.coverA;

    soldier.spawnPosition.copy(arena.soldierRoute.points[0]);
    soldier.spawnFacing = 0;
    soldier.startState = 'duck';
    soldier.routeDef = arena.soldierRoute;

    enemy.spawnPosition.copy(arena.enemyRoute.points[0]);
    enemy.spawnFacing = Math.PI;
    enemy.startState = 'duck';
    enemy.routeDef = arena.enemyRoute;

    scenario = new ArenaScenario({
      attacker: soldier,
      defender: enemy,
      coverA: arena.coverA,
      coverB: arena.coverB,
      crates: arena.crates,
      physics,
      bounds: arena.bounds,
    });
  }

  combat.reset();
  soldier.target = enemy;
  enemy.target = soldier;
  for (const s of soldiers) s.reset();
  scenario.reset();
  for (const key in shotStats) delete shotStats[key];
  shotLog.length = 0;
  lastStatus = scenario.status;

  fitCamera();
  placeCamera();
  renderHud();
}

bridgeBtn.addEventListener('click', (e) => {
  if (currentMode !== 'bridge') switchScenario('bridge');
  e.currentTarget.blur();
});
arenaBtn.addEventListener('click', (e) => {
  if (currentMode !== 'arena') switchScenario('arena');
  e.currentTarget.blur();
});

// Инициализируем стартовый сценарий
switchScenario(currentMode);

// ---------- Shift + клик по сцене: первый солдат стреляет в эту точку ----------
const raycaster = new THREE.Raycaster();
const pointerDown = new THREE.Vector2();
renderer.domElement.addEventListener('pointerdown', (e) => pointerDown.set(e.clientX, e.clientY));
renderer.domElement.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !e.shiftKey) return;
  if (pointerDown.distanceTo(new THREE.Vector2(e.clientX, e.clientY)) > 5) return;
  const ndc = new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = physics.castRay(raycaster.ray.origin, raycaster.ray.direction, 200);
  if (!hit) return;
  soldier.target = hit.info.type === 'soldier' && hit.info.owner !== soldier ? hit.info.owner : hit.point;
  soldier.setState('shoot');
  scenario.takeManualControl();
  renderHud();
});

// ---------- Проверка анимаций клавишами 1–8 (действует на обоих солдат) ----------
const KEY_ACTIONS = {
  Digit1: { label: 'бег', run: (s) => s.setState('run') },
  Digit2: { label: 'прыжок', run: (s) => s.jump() },
  Digit3: {
    label: 'стрельба друг в друга',
    run: (s) => {
      s.target = s === soldier ? enemy : soldier;
      s.setState('shoot');
    },
  },
  Digit4: { label: 'idle', run: (s) => s.setState('idle') },
  Digit5: { label: 'урон', run: (s) => s.hit() },
  Digit6: { label: 'присед', run: (s) => s.setState('duck') },
  Digit7: { label: 'смерть', run: (s) => s.die() },
  Digit8: { label: 'заново (как Reset)', global: () => resetScene() },
};

window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  const action = KEY_ACTIONS[e.code.replace('Numpad', 'Digit')];
  if (!action) return;
  if (action.global) return action.global();
  scenario.takeManualControl();
  soldiers.forEach(action.run);
  renderHud();
});

document.getElementById('keys-hint').textContent =
  'Ручная проверка: ' +
  Object.entries(KEY_ACTIONS)
    .map(([code, { label }]) => `${code.replace('Digit', '')} — ${label}`)
    .join(' · ');

// ---------- Счётчик FPS ----------
const stats = new Stats();
document.body.appendChild(stats.dom);

// ---------- Reset: всё как при первой загрузке текущего сценария ----------
function resetScene() {
  resetCount++;
  combat.reset();
  for (const c of crates) c.reset();
  soldier.target = enemy;
  enemy.target = soldier;
  for (const s of soldiers) s.reset();
  scenario.reset();
  for (const key in shotStats) delete shotStats[key];
  shotLog.length = 0;
  renderHud();
  placeCamera();
}

document.getElementById('reset-btn').addEventListener('click', (e) => {
  resetScene();
  e.currentTarget.blur();
});

// ---------- Подстройка под размер окна ----------
window.addEventListener('resize', () => {
  fitCamera();
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (!cameraMovedByUser) placeCamera();
});

// ---------- Главный цикл ----------
const timer = new THREE.Timer();
timer.connect(document);

let debugTimer = 0;
let doneTimer = 0;

function update(dt) {
  scenario.update(dt);
  if (scenario.status !== lastStatus) {
    lastStatus = scenario.status;
    renderHud();
  }
  if (DEBUG && (debugTimer += dt) > 0.5) {
    debugTimer = 0;
    renderHud();
  }
  if (AUTO_RESTART && scenario.phase === 'done' && (doneTimer += dt) > 2) {
    doneTimer = 0;
    resetScene();
  }
  for (const s of soldiers) s.update(dt);
  combat.update(dt);
  for (const c of crates) c.update(dt);
  env.update(dt);
  physics.update(dt);
}

// ---------- Автокачество ----------
let fpsTime = 0;
let fpsFrames = 0;
let warmup = 3;

function adaptQuality(realDt) {
  if (realDt <= 0) return;
  if ((warmup -= realDt) > 0) return;
  fpsTime += realDt;
  fpsFrames++;
  if (fpsTime < 2) return;
  const fps = fpsFrames / fpsTime;
  fpsTime = 0;
  fpsFrames = 0;
  if (fps < 40 && pixelRatio > 1) {
    pixelRatio = Math.max(1, pixelRatio - 0.5);
    renderer.setPixelRatio(pixelRatio);
  }
}

renderer.setAnimationLoop((timestamp) => {
  timer.update(timestamp);
  adaptQuality(timer.getDelta());
  const dt = Math.min(timer.getDelta(), 0.1);

  const start = performance.now();
  update(dt);
  controls.update();
  renderer.render(scene, camera);
  frameMs += (performance.now() - start - frameMs) * 0.05;
  stats.update();
});

loadingEl.remove();

if (import.meta.env.DEV) {
  window.__debug = {
    renderer,
    scene,
    camera,
    controls,
    physics,
    soldiers,
    combat,
    get crates() { return crates; },
    get scenario() { return scenario; },
    switchScenario,
    shotStats,
    update,
    debugCounters,
  };
}
