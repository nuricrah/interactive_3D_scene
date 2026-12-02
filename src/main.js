import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import Stats from 'three/addons/libs/stats.module.js';
import WebGL from 'three/addons/capabilities/WebGL.js';
import { Physics } from './physics.js';
import { Soldier, loadSoldierModel } from './soldier.js';
import { Combat, HIT_LABELS } from './combat.js';
import { Crate } from './crate.js';
import { Scenario } from './scenario.js';
import { createBridge } from './bridge.js';
import './style.css';

// ---------- Загрузка: физика (WebAssembly) и модели — параллельно ----------
// BASE_URL — корень сайта; так пути к моделям не сломаются, если сайт окажется в подпапке.
const MODELS_URL = `${import.meta.env.BASE_URL}models/characters/`;
const loadingEl = document.getElementById('loading');

// three.js рисует только через WebGL 2. Без него (очень старый браузер, отключённое аппаратное
// ускорение, удалённый рабочий стол) показываем понятное сообщение вместо вечной «Загрузки…».
if (!WebGL.isWebGL2Available()) {
  loadingEl.textContent =
    'Браузер или видеокарта не поддерживают WebGL 2, поэтому 3D-сцена не запустится. ' +
    'Откройте страницу в свежем Chrome, Edge, Firefox или Safari и проверьте, что включено аппаратное ускорение.';
  throw new Error('WebGL 2 недоступен');
}

let physics, soldierGltf, enemyGltf;
try {
  [physics, soldierGltf, enemyGltf] = await Promise.all([
    Physics.create(),
    loadSoldierModel(`${MODELS_URL}soldier.glb`),
    loadSoldierModel(`${MODELS_URL}enemy.glb`),
  ]);
} catch (err) {
  // Без этого при ошибке (например, неверный путь к модели) была бы вечная «Загрузка…»
  loadingEl.textContent = `Не удалось загрузить сцену: ${err.message}`;
  throw err;
}

// ---------- Рендерер: рисует сцену на <canvas> ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
// На ретине/4K не рендерим в 3x — бережём FPS. Если и так тормозит — снизим ниже (см. главный цикл).
let pixelRatio = Math.min(window.devicePixelRatio, 2);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

// ---------- Сцена ----------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9bb7d4);
scene.fog = new THREE.Fog(0x9bb7d4, 42, 130); // дальние берега и река плавно растворяются у горизонта

// ---------- Камера и управление мышкой ----------
// Единицы измерения — метры. Стартовых ракурсов два, выбираются по форме окна:
//  • side — сбоку и чуть сверху: всё поле боя (x от −10 до 4.85) лежит поперёк кадра, видны опоры и река;
//  • along — вдоль моста из-за спины солдата, для узких вертикальных экранов (телефон). Поперёк такой
//    кадр вмещает всего несколько метров, а вдоль моста бег, барьер, ящик и противник идут снизу вверх.
const CAMERA_VIEWS = {
  side: { position: new THREE.Vector3(-2.2, 6.2, 18.2), target: new THREE.Vector3(-2.0, 0.6, 4), fov: 50 },
  along: { position: new THREE.Vector3(-19, 10, 6.5), target: new THREE.Vector3(-1, 0.5, 4), fov: 55 },
};
const PORTRAIT_ASPECT = 1; // окно уже квадрата — смотрим вдоль моста
// Сбоку поле боя целиком влезает в кадр 4:3. В окнах поуже (до квадрата) угол обзора шире ровно
// настолько, чтобы по горизонтали было видно столько же, сколько в 4:3.
const SIDE_HALF_WIDTH = Math.tan(THREE.MathUtils.degToRad(CAMERA_VIEWS.side.fov / 2)) * (4 / 3);

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 240);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; // плавная инерция при вращении
controls.maxPolarAngle = Math.PI / 2 - 0.04; // не даём камере нырнуть под настил моста
controls.minDistance = 3;
controls.maxDistance = 42;

// Пока камеру не трогали, поворот телефона переключает ракурс; после — оставляем как есть до Reset
let cameraMovedByUser = false;
controls.addEventListener('start', () => {
  cameraMovedByUser = true;
});

const viewFor = (aspect) => (aspect < PORTRAIT_ASPECT ? CAMERA_VIEWS.along : CAMERA_VIEWS.side);

/** Пропорции и угол обзора под текущее окно. */
function fitCamera() {
  const aspect = window.innerWidth / window.innerHeight;
  const view = viewFor(aspect);
  const sideFov = 2 * THREE.MathUtils.radToDeg(Math.atan(SIDE_HALF_WIDTH / aspect));
  camera.fov = view === CAMERA_VIEWS.side ? Math.max(view.fov, sideFov) : view.fov;
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

/** Стартовый ракурс для текущей формы окна (при загрузке и по Reset). */
function placeCamera() {
  const view = viewFor(camera.aspect);
  camera.position.copy(view.position);
  controls.target.copy(view.target);
  controls.update();
  cameraMovedByUser = false;
}

fitCamera();
placeCamera();

// ---------- Свет ----------
// Небо/земля: мягкая заливка, чтобы теневые стороны не были чёрными
const hemiLight = new THREE.HemisphereLight(0xdbe8ff, 0x4a4036, 1.2);
scene.add(hemiLight);

// «Солнце»: направленный свет с тенями
const sun = new THREE.DirectionalLight(0xffffff, 2.5);
sun.position.set(10, 15, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
// Тени считаются только в этом прямоугольнике вокруг центра — делаем его по размеру «арены»
sun.shadow.camera.left = -18;
sun.shadow.camera.right = 18;
sun.shadow.camera.top = 18;
sun.shadow.camera.bottom = -18;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 55;
sun.shadow.bias = -0.0005; // убирает полосатые артефакты («shadow acne»)
scene.add(sun);

// ---------- Мост, опоры, берега и река ----------
const bridge = createBridge(scene, physics);

// ---------- Укрытие: деревянный ящик, который разлетается на доски ----------
// Высота 1.1 м подобрана по солдату: присевший (макушка 1.28 м) почти целиком за ним,
// а стоящий стреляет поверх — ствол на высоте 1.21 м проходит над краем.
// Ящик 0.9 м в глубину: от x = 2.35 до x = 3.25.
const crate = new Crate(scene, physics, new THREE.Vector3(2.8, 0, 4));

// ---------- Препятствие, через которое прыгает первый солдат ----------
// Дорожный бетонный барьер поперёк моста: 0.35 м в глубину, 0.5 м в высоту, 2.2 м в ширину.
function makeBarrierTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#9aa0a6';
  ctx.fillRect(0, 0, 256, 64);
  // Предупреждающая полоса сверху (жёлто-чёрная штриховка)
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
const OBSTACLE_SIZE = new THREE.Vector3(0.35, 0.5, 2.2);
const obstacle = new THREE.Mesh(
  new THREE.BoxGeometry(OBSTACLE_SIZE.x, OBSTACLE_SIZE.y, OBSTACLE_SIZE.z),
  new THREE.MeshStandardMaterial({ map: makeBarrierTexture(), roughness: 0.9 }),
);
obstacle.position.set(-5, OBSTACLE_SIZE.y / 2, 4);
obstacle.castShadow = true;
obstacle.receiveShadow = true;
scene.add(obstacle);
physics.addFixedBox(OBSTACLE_SIZE.clone().multiplyScalar(0.5), obstacle.position, { type: 'obstacle' });

// ---------- Солдаты ----------
// Первый бежит по маршруту, перепрыгивает препятствие и открывает огонь по второму.
// Второй стоит за укрытием лицом к первому (поворот −90° = смотрит в сторону −X).
// 1.6 м от задней стенки: ближе — автомат (особенно в приседе) протыкает укрытие насквозь.
const soldierRoute = {
  points: [new THREE.Vector3(-10, 0, 4), new THREE.Vector3(-1, 0, 4)],
  jumpOver: [{ position: obstacle.position, height: OBSTACLE_SIZE.y }],
  endState: 'shoot',
};
// Баланс: атакующий меткий и опасный, но прицел за выглянувшим противником доводит с задержкой.
// Противник стреляет наспех (разброс больше, урон меньше) — сценарий заканчивается победой
// атакующего, но так, чтобы ящик успел разлететься, а оба солдата получили попадания.
const soldier = new Soldier(soldierGltf, {
  name: 'Солдат',
  weapon: 'AK',
  route: soldierRoute,
  damage: 15, // 7 попаданий — противник убит
  spreadDeg: 1,
  aimLag: 0.35,
});
const enemy = new Soldier(enemyGltf, {
  name: 'Противник',
  weapon: 'AK',
  position: new THREE.Vector3(4.85, 0, 4),
  facing: -Math.PI / 2,
  startState: 'duck', // прячется за ящиком, пока его не разнесут
  damage: 6,
  spreadDeg: 3,
  aimLag: 0.15,
});
soldier.target = enemy;
enemy.target = soldier;
const soldiers = [soldier, enemy];
for (const s of soldiers) scene.add(s.root);

// Режиссёр: противник прячется, выглядывает и отстреливается; без ящика — стоит до конца
const scenario = new Scenario({ attacker: soldier, defender: enemy, crate });

// ---------- Стрельба и счётчик попаданий ----------
const hudEl = document.getElementById('hud');
const shotStats = {};
const shotLog = [];

function renderHud() {
  const counts = Object.entries(HIT_LABELS)
    .map(([type, label]) => `${label}: ${shotStats[type] ?? 0}`)
    .join(' · ');
  const health = [...soldiers.map((s) => `${s.name}: ${s.health} HP`), `Ящик: ${crate.status}`].join(' · ');
  hudEl.innerHTML =
    `<b>Противник:</b> ${scenario.status}<br>` +
    `<b>Попадания</b> — ${counts}<br>${health}<br>${shotLog.join('<br>')}` +
    (DEBUG ? `<div class="debug">${debugCounters()}</div>` : '');
}

// ---------- Отладка утечек: добавьте ?debug к адресу страницы ----------
// Показывает всё, что могло бы накапливаться от перезапуска к перезапуску. Если после десятка Reset
// числа те же, что после первого, — ничего не копится. ?debug=auto — сцена сама перезапускается
// после каждого боя: можно оставить на несколько минут и посмотреть, растёт ли что-нибудь.
const debugParam = new URLSearchParams(location.search).get('debug');
const DEBUG = debugParam !== null;
const AUTO_RESTART = debugParam === 'auto';
let resetCount = 0;
let frameMs = 0; // сколько миллисекунд процессора уходит на кадр (логика + отрисовка), сглажено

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
    shotLog.length = Math.min(shotLog.length, 4); // последние 4 выстрела
    renderHud();
  },
});
for (const s of soldiers) combat.addSoldier(s);
// Разрушение ящика: облака древесной пыли у точки попадания и над ящиком
// (в центре ящика облако закрыли бы разлетающиеся доски)
crate.onBreak = (center, hitPoint) => {
  combat.spawnPuff(hitPoint, 'cover', 4);
  combat.spawnPuff(center.setY(1.2), 'cover', 5);
};
renderHud();

// ---------- Shift + клик по сцене: первый солдат стреляет в эту точку ----------
// Именно с Shift: обычный случайный клик (проверяющий щёлкнул по сцене, чтобы покрутить камеру)
// не должен ломать сценарий. Клик отличаем от вращения камеры: кнопка отпущена почти там же.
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
  // Кликнули по второму солдату — целимся в него, иначе — в точку на полу/укрытии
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
      s.target = s === soldier ? enemy : soldier; // после клика целью могла остаться точка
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
  if (e.repeat) return; // зажатая клавиша не должна перезапускать анимацию каждый кадр
  const action = KEY_ACTIONS[e.code.replace('Numpad', 'Digit')]; // цифры и на основной клавиатуре, и на цифровом блоке
  if (!action) return;
  if (action.global) return action.global();
  scenario.takeManualControl(); // ручная проверка: режиссёр не перебивает команды до Reset
  soldiers.forEach(action.run);
  renderHud();
});

document.getElementById('keys-hint').textContent =
  'Ручная проверка: ' +
  Object.entries(KEY_ACTIONS)
    .map(([code, { label }]) => `${code.replace('Digit', '')} — ${label}`)
    .join(' · ');

// ---------- Счётчик FPS (левый верхний угол; клик переключает FPS / мс / память) ----------
const stats = new Stats();
document.body.appendChild(stats.dom);

// ---------- Reset: всё как при первой загрузке ----------
function resetScene() {
  resetCount++;
  combat.reset(); // пули в полёте, эффекты, прицелы, генераторы случайностей
  crate.reset(); // осколки убираются, доски возвращаются на место, коллайдер — снова целый
  soldier.target = enemy;
  enemy.target = soldier;
  for (const s of soldiers) s.reset(); // здоровье, позы, позиции, маршрут
  scenario.reset(); // после солдат: режиссёр запоминает их здоровье
  for (const key in shotStats) delete shotStats[key];
  shotLog.length = 0;
  renderHud();
  placeCamera();
}

document.getElementById('reset-btn').addEventListener('click', (e) => {
  resetScene();
  e.currentTarget.blur(); // иначе фокус остаётся на кнопке, и пробел/Enter снова жмут Reset
});

// ---------- Подстройка под размер окна ----------
window.addEventListener('resize', () => {
  fitCamera();
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (!cameraMovedByUser) placeCamera(); // повернули телефон — берём ракурс под новую форму окна
});

// ---------- Главный цикл ----------
const timer = new THREE.Timer();
timer.connect(document); // после возврата на вкладку dt не будет огромным

let lastStatus = scenario.status;
let debugTimer = 0; // счётчики отладки обновляем дважды в секунду, а не каждый кадр
let doneTimer = 0; // ?debug=auto: сколько секунд бой уже окончен

function update(dt) {
  // Все получают dt в секундах. Порядок: решения → анимации и выстрелы → пули → обломки → физика.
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
  combat.update(dt); // хитбоксы догоняют солдат, летят трассеры, гаснут вспышки
  crate.update(dt); // вздрагивание от попаданий, «заморозка» улёгшихся досок
  bridge.update(dt); // течение реки под мостом
  physics.update(dt);
}

// ---------- Автокачество: если FPS ниже 40, рисуем в меньшем разрешении ----------
// Самый частый случай «тормозит на чужом компьютере» — слабая видеокарта и 4K/ретина-экран:
// пикселей в 4 раза больше, чем на обычном. Снижаем плотность пикселей шагами по 0.5, до 1.
let fpsTime = 0;
let fpsFrames = 0;
let warmup = 3; // первые секунды не считаем: компиляция шейдеров и загрузка дают рывки

function adaptQuality(realDt) {
  if (realDt <= 0) return; // вкладка была скрыта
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
  const dt = Math.min(timer.getDelta(), 0.1); // страховка: шаг не больше 0.1 с

  const start = performance.now();
  update(dt);
  controls.update(); // нужен каждый кадр из-за enableDamping
  renderer.render(scene, camera);
  frameMs += (performance.now() - start - frameMs) * 0.05;
  stats.update();
});

loadingEl.remove(); // всё загружено — убираем экран загрузки

// Только в режиме разработки: доступ к объектам сцены из консоли браузера для отладки
if (import.meta.env.DEV) window.__debug = { renderer, scene, camera, controls, physics, soldiers, combat, crate, scenario, shotStats, update, debugCounters };
