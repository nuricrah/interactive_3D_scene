import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import Stats from 'three/addons/libs/stats.module.js';
import { Physics } from './physics.js';
import { Soldier, loadSoldierModel } from './soldier.js';
import './style.css';

// ---------- Загрузка: физика (WebAssembly) и модели — параллельно ----------
// BASE_URL — корень сайта; так пути к моделям не сломаются, если сайт окажется в подпапке.
const MODELS_URL = `${import.meta.env.BASE_URL}models/characters/`;
const loadingEl = document.getElementById('loading');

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
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); // на ретине/4K не рендерим в 3x — бережём FPS
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

// ---------- Сцена ----------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fb4c7);
scene.fog = new THREE.Fog(0x9fb4c7, 30, 80); // дальний край пола плавно растворяется

// ---------- Камера и управление мышкой ----------
// Единицы измерения — метры. Камера смотрит на точку чуть выше пола (уровень пояса солдата).
const CAMERA_START = new THREE.Vector3(8, 6, 12);
const CAMERA_TARGET = new THREE.Vector3(0, 1, 0);

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.copy(CAMERA_START);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(CAMERA_TARGET);
controls.enableDamping = true; // плавная инерция при вращении
controls.maxPolarAngle = Math.PI / 2 - 0.05; // не даём камере уйти под пол
controls.minDistance = 3;
controls.maxDistance = 40;
controls.update();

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
sun.shadow.camera.left = -15;
sun.shadow.camera.right = 15;
sun.shadow.camera.top = 15;
sun.shadow.camera.bottom = -15;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 50;
sun.shadow.bias = -0.0005; // убирает полосатые артефакты («shadow acne»)
scene.add(sun);

// ---------- Пол ----------
const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(60, 60),
  new THREE.MeshStandardMaterial({ color: 0x6b6e62, roughness: 0.95 }),
);
floor.rotation.x = -Math.PI / 2; // плоскость по умолчанию стоит вертикально — кладём её
floor.receiveShadow = true;
scene.add(floor);

// Физический пол — толстая плита (1 м), верх ровно на y = 0.
// Тонкую плоскость быстрые мелкие осколки могли бы «проскочить» за один шаг.
physics.addFixedBox({ x: 30, y: 0.5, z: 30 }, { x: 0, y: -0.5, z: 0 });

// Сетка 1×1 м — помогает оценивать размеры, когда начнём расставлять солдат
const grid = new THREE.GridHelper(60, 60, 0x000000, 0x000000);
grid.material.transparent = true;
grid.material.opacity = 0.15;
grid.position.y = 0.01; // чуть выше пола, чтобы линии не мерцали
scene.add(grid);

// Временный ящик 1×1×1 м: ориентир масштаба и проверка теней. Потом заменим на укрытие.
const box = new THREE.Mesh(
  new THREE.BoxGeometry(1, 1, 1),
  new THREE.MeshStandardMaterial({ color: 0xa0743c }),
);
box.position.set(0, 0.5, 0);
box.castShadow = true;
box.receiveShadow = true;
scene.add(box);
physics.addFixedBox({ x: 0.5, y: 0.5, z: 0.5 }, box.position); // пока неподвижный

// ---------- Тест физики: кубики падают на пол ----------
const CUBE_SIZE = 0.4;
const cubeGeometry = new THREE.BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE); // одна геометрия на все кубики
const cubeMaterials = [0xd9534f, 0xf0ad4e, 0x5cb85c, 0x5bc0de].map(
  (color) => new THREE.MeshStandardMaterial({ color }), // и всего 4 материала — экономим память
);
const testCubes = []; // { mesh, body }

function dropCubes(count = 12) {
  for (let i = 0; i < count; i++) {
    const mesh = new THREE.Mesh(cubeGeometry, cubeMaterials[i % cubeMaterials.length]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    // Каждый следующий кубик на 0.6 м выше предыдущего: при появлении они не должны
    // пересекаться, иначе физика расталкивает их со взрывом.
    mesh.position.set(
      THREE.MathUtils.randFloatSpread(2.5),
      3 + i * 0.6,
      THREE.MathUtils.randFloatSpread(2.5),
    );
    mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
    scene.add(mesh);

    const half = CUBE_SIZE / 2;
    const body = physics.addDynamicBox(mesh, { x: half, y: half, z: half });
    testCubes.push({ mesh, body });
  }
}

function clearCubes() {
  for (const { mesh, body } of testCubes) {
    physics.removeBody(body);
    scene.remove(mesh);
  }
  testCubes.length = 0;
}

document.getElementById('drop-btn').addEventListener('click', () => dropCubes());

// ---------- Солдаты ----------
// Пока стоят рядом лицом к камере — удобно смотреть анимации. Расстановку для боя сделаем позже.
const soldiers = [
  new Soldier(soldierGltf, { weapon: 'AK', position: new THREE.Vector3(-1.5, 0, 2.5), facing: 0 }),
  new Soldier(enemyGltf, { weapon: 'AK', position: new THREE.Vector3(1.5, 0, 2.5), facing: 0 }),
];
for (const soldier of soldiers) scene.add(soldier.root);

// ---------- Проверка анимаций клавишами 1–7 (действует на обоих солдат) ----------
const KEY_ACTIONS = {
  Digit1: { label: 'бег', run: (s) => s.setState('run') },
  Digit2: { label: 'прыжок', run: (s) => s.jump() },
  Digit3: { label: 'стрельба', run: (s) => s.setState('shoot') },
  Digit4: { label: 'idle', run: (s) => s.setState('idle') },
  Digit5: { label: 'урон', run: (s) => s.hit() },
  Digit6: { label: 'присед', run: (s) => s.setState('duck') },
  Digit7: { label: 'смерть', run: (s) => s.die() },
};

window.addEventListener('keydown', (e) => {
  if (e.repeat) return; // зажатая клавиша не должна перезапускать анимацию каждый кадр
  const action = KEY_ACTIONS[e.code.replace('Numpad', 'Digit')]; // цифры и на основной клавиатуре, и на цифровом блоке
  if (action) soldiers.forEach(action.run);
});

document.getElementById('keys-hint').textContent = Object.entries(KEY_ACTIONS)
  .map(([code, { label }]) => `${code.replace('Digit', '')} — ${label}`)
  .join(' · ');

// ---------- Счётчик FPS (левый верхний угол; клик переключает FPS / мс / память) ----------
const stats = new Stats();
document.body.appendChild(stats.dom);

// ---------- Reset ----------
function resetScene() {
  // Позже здесь будет пересоздание укрытия и осколков.
  clearCubes();
  for (const soldier of soldiers) soldier.reset();
  camera.position.copy(CAMERA_START);
  controls.target.copy(CAMERA_TARGET);
  controls.update();
}

document.getElementById('reset-btn').addEventListener('click', resetScene);

// ---------- Подстройка под размер окна ----------
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------- Главный цикл ----------
const timer = new THREE.Timer();
timer.connect(document); // после возврата на вкладку dt не будет огромным

function update(dt) {
  // Сюда позже добавится сценарий боя — все получают dt в секундах.
  for (const soldier of soldiers) soldier.update(dt);
  physics.update(dt);
}

renderer.setAnimationLoop((timestamp) => {
  timer.update(timestamp);
  const dt = Math.min(timer.getDelta(), 0.1); // страховка: шаг не больше 0.1 с

  update(dt);
  controls.update(); // нужен каждый кадр из-за enableDamping
  renderer.render(scene, camera);
  stats.update();
});

loadingEl.remove(); // всё загружено — убираем экран загрузки

// Только в режиме разработки: доступ к объектам сцены из консоли браузера для отладки
if (import.meta.env.DEV) window.__debug = { scene, camera, physics, soldiers };
