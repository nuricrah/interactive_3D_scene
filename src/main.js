import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import Stats from 'three/addons/libs/stats.module.js';
import './style.css';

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

// ---------- Счётчик FPS (левый верхний угол; клик переключает FPS / мс / память) ----------
const stats = new Stats();
document.body.appendChild(stats.dom);

// ---------- Reset ----------
function resetScene() {
  // Пока возвращаем только камеру. Позже здесь будет пересоздание солдат, укрытия и осколков.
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
  // Сюда позже добавятся анимации, сценарий боя и физика — все получают dt в секундах.
}

renderer.setAnimationLoop((timestamp) => {
  timer.update(timestamp);
  const dt = Math.min(timer.getDelta(), 0.1); // страховка: шаг не больше 0.1 с

  update(dt);
  controls.update(); // нужен каждый кадр из-за enableDamping
  renderer.render(scene, camera);
  stats.update();
});
