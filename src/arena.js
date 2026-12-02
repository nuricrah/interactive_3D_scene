import * as THREE from 'three';
import { Crate } from './crate.js';

// ---------- Размеры тактической арены ----------
// Центр в (0, 0, 0), уровень пола — ровно y = 0.
const ARENA_W = 22; // X от -11 до +11
const ARENA_D = 18; // Z от -9 до +9
const WALL_H = 2.6;
const FRONT_WALL_H = 0.72; // низкий парапет со стороны камеры (+Z), чтобы не перекрывать обзор
const WALL_T = 0.45;

/** Процедурная текстура бетонного пола полигона: плиты, потертости и тактическая разметка. */
function makeArenaFloorTexture() {
  const w = 1024;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // Базовый промышленный бетон
  ctx.fillStyle = '#5c6166';
  ctx.fillRect(0, 0, w, h);

  // Детерминированный шум бетона и потёртости
  let seed = 777;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 9000; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const v = 74 + Math.floor(rand() * 34);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 4})`;
    ctx.fillRect(x, y, 2 + rand() * 2, 2 + rand() * 2);
  }

  // Швы бетонных плит (сетка 8×8)
  ctx.strokeStyle = 'rgba(28, 32, 36, 0.42)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 8; i++) {
    const p = (i * w) / 8;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, h);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(w, p);
    ctx.stroke();
  }

  // Периметральная предупреждающая жёлтая рамка
  ctx.strokeStyle = 'rgba(225, 182, 62, 0.55)';
  ctx.lineWidth = 8;
  ctx.strokeRect(42, 42, w - 84, h - 84);

  // Центральный тактический круг и перекрестие
  ctx.strokeStyle = 'rgba(225, 228, 232, 0.25)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 130, 0, Math.PI * 2);
  ctx.stroke();

  // Угловые зоны выхода (SW — синий/зелёный оттенок, NE — оранжевый/красный оттенок)
  ctx.fillStyle = 'rgba(72, 148, 196, 0.16)';
  ctx.fillRect(46, h - 220, 174, 174);
  ctx.fillStyle = 'rgba(214, 118, 66, 0.16)';
  ctx.fillRect(w - 220, 46, 174, 174);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Текстура промышленной стены с жёлто-чёрной полосой у основания. */
function makeWallTexture() {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#7b8086';
  ctx.fillRect(0, 0, w, h);

  // Горизонтальные бетонные швы
  ctx.fillStyle = 'rgba(40, 44, 50, 0.35)';
  ctx.fillRect(0, 0, w, 10);
  ctx.fillRect(0, 118, w, 4);

  // Нижняя тёмная отбойная полоса
  ctx.fillStyle = '#4c5157';
  ctx.fillRect(0, h - 54, w, 54);

  // Жёлто-чёрная предупреждающая лента вдоль цоколя
  ctx.fillStyle = '#d8a92a';
  ctx.fillRect(0, h - 66, w, 14);
  ctx.fillStyle = '#25282c';
  for (let x = -32; x < w + 32; x += 36) {
    ctx.beginPath();
    ctx.moveTo(x, h - 66);
    ctx.lineTo(x + 16, h - 66);
    ctx.lineTo(x + 6, h - 52);
    ctx.lineTo(x - 10, h - 52);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(3, 1);
  return tex;
}

/** Простая процедурная текстура деревянного ящика для декоративных хаотичных ящиков. */
function makeStaticCrateTexture() {
  const s = 256;
  const canvas = document.createElement('canvas');
  canvas.width = s;
  canvas.height = s;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#9a6e3a';
  ctx.fillRect(0, 0, s, s);

  // Горизонтальные доски
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#a47740' : '#8d6332';
    ctx.fillRect(16, 16 + i * 56, s - 32, 52);
    ctx.fillStyle = 'rgba(45, 28, 12, 0.45)';
    ctx.fillRect(16, 16 + i * 56 + 52, s - 32, 4);
  }

  // Диагональная распорка
  ctx.strokeStyle = '#6f4b24';
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.moveTo(22, 22);
  ctx.lineTo(s - 22, s - 22);
  ctx.stroke();

  // Внешняя рама из брусьев
  ctx.strokeStyle = '#63411e';
  ctx.lineWidth = 28;
  ctx.strokeRect(14, 14, s - 28, s - 28);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Создаёт тактическую арену для второго сценария:
 * - закрытый периметр с двумя противоположными угловыми выходами (SW и NE), из-за которых выбегают бойцы;
 * - 6 разрушаемых ящиков (включая укрытия обоих солдат и 4 хаотичных ящика по арене);
 * - 12 хаотично расставленных и сложенных штабелями грузовых ящиков;
 * - угловые прожекторные вышки.
 */
export function createArena(scene, physics) {
  const group = new THREE.Group();
  const bodies = [];
  scene.add(group);

  const floorTex = makeArenaFloorTexture();
  const wallTex = makeWallTexture();
  const staticCrateTex = makeStaticCrateTexture();

  const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.9 });
  const apronMat = new THREE.MeshStandardMaterial({ color: 0x454b52, roughness: 0.96 });
  const wallMat = new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.88 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x3b424a, roughness: 0.65, metalness: 0.35 });
  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: 0xfff4d6,
    emissive: 0xffe2a3,
    emissiveIntensity: 1.5,
    roughness: 0.2,
  });
  const staticCrateMat = new THREE.MeshStandardMaterial({ map: staticCrateTex, roughness: 0.9 });
  const darkCrateMat = new THREE.MeshStandardMaterial({ map: staticCrateTex, color: 0xb9aa96, roughness: 0.92 });

  const addWall = (w, h, d, x, y, z, mat = wallMat, colliderType = 'obstacle') => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    if (colliderType) {
      bodies.push(physics.addFixedBox({ x: w / 2, y: h / 2, z: d / 2 }, { x, y, z }, { type: colliderType }));
    }
    return mesh;
  };

  // ---------- 1. Пол арены и внешняя площадка ----------
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ARENA_W, ARENA_D), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0.002, 0);
  floor.receiveShadow = true;
  group.add(floor);

  const apron = new THREE.Mesh(new THREE.PlaneGeometry(180, 180), apronMat);
  apron.rotation.x = -Math.PI / 2;
  apron.position.set(0, -0.02, 0);
  apron.receiveShadow = true;
  group.add(apron);

  // Толстый физический пол (верх ровно на y = 0)
  bodies.push(physics.addFixedBox({ x: 40, y: 0.5, z: 40 }, { x: 0, y: -0.5, z: 0 }, { type: 'floor' }));

  // ---------- 2. Периметральные стены арены ----------
  const hw = ARENA_W / 2; // 11
  const hd = ARENA_D / 2; // 9

  // Дальняя стена (-Z), левая (-X) и правая (+X) — полноценные 2.6 м
  addWall(ARENA_W + WALL_T, WALL_H, WALL_T, 0, WALL_H / 2, -hd);
  addWall(WALL_T, WALL_H, ARENA_D + WALL_T, -hw, WALL_H / 2, 0);
  addWall(WALL_T, WALL_H, ARENA_D + WALL_T, hw, WALL_H / 2, 0);

  // Передняя стена (+Z, со стороны камеры) — низкий бетонный парапет, чтобы не закрывать сцену
  addWall(ARENA_W + WALL_T, FRONT_WALL_H, WALL_T, 0, FRONT_WALL_H / 2, hd, trimMat);

  // Стальные колонны по периметру
  const colGeo = new THREE.BoxGeometry(0.55, WALL_H + 0.18, 0.55);
  for (let x = -hw; x <= hw; x += 5.5) {
    const c = new THREE.Mesh(colGeo, trimMat);
    c.position.set(x, (WALL_H + 0.18) / 2, -hd);
    c.castShadow = true;
    group.add(c);
  }
  for (const x of [-hw, hw]) {
    for (let z = -hd + 4.5; z <= hd - 4.5; z += 4.5) {
      const c = new THREE.Mesh(colGeo, trimMat);
      c.position.set(x, (WALL_H + 0.18) / 2, z);
      c.castShadow = true;
      group.add(c);
    }
  }

  // ---------- 3. Противоположные угловые «карманы» (SW и NE), из-за которых выбегают солдаты ----------
  // Юго-западный угол (старт Солдата / SWAT): стена от z = 5.8 до z = 9.0 на x = -8.0
  addWall(0.45, 2.35, 3.2, -8.0, 2.35 / 2, 7.4, wallMat, 'obstacle');
  addWall(0.55, 2.48, 0.55, -8.0, 2.48 / 2, 5.75, trimMat, null);

  // Северо-восточный угол (старт Противника / Vanguard): стена от z = -9.0 до z = -5.8 на x = +8.0
  addWall(0.45, 2.35, 3.2, 8.0, 2.35 / 2, -7.4, wallMat, 'obstacle');
  addWall(0.55, 2.48, 0.55, 8.0, 2.48 / 2, -5.75, trimMat, null);

  // ---------- 4. Угловые прожекторные вышки на дальней стороне (-Z) ----------
  const mastGeo = new THREE.CylinderGeometry(0.08, 0.12, 5.2, 8);
  const floodBarGeo = new THREE.BoxGeometry(1.1, 0.25, 0.25);
  const floodBulbGeo = new THREE.BoxGeometry(0.95, 0.16, 0.08);
  for (const [fx, fz, yaw] of [
    [-hw + 0.3, -hd + 0.3, 0.72],
    [hw - 0.3, -hd + 0.3, -0.72],
  ]) {
    const mast = new THREE.Mesh(mastGeo, trimMat);
    mast.position.set(fx, 2.6, fz);
    mast.castShadow = true;
    group.add(mast);

    const head = new THREE.Group();
    head.position.set(fx, 5.15, fz);
    head.rotation.y = yaw;
    head.rotation.x = 0.35;
    head.add(new THREE.Mesh(floodBarGeo, trimMat));
    const bulb = new THREE.Mesh(floodBulbGeo, lampGlowMat);
    bulb.position.z = 0.14;
    head.add(bulb);
    group.add(head);
  }

  // ---------- 5. Разрушаемые ящики (основные укрытия + хаотично разбросанные по арене) ----------
  // Диагональ перестрелки: (-5.5, 3.3) ↔ (5.5, -3.3), угол перпендикуляра ≈ +0.54 рад.
  const coverA = new Crate(scene, physics, new THREE.Vector3(-4.0, 0, 2.4), { rotationY: 0.5, hitsToBreak: 10 });
  const coverB = new Crate(scene, physics, new THREE.Vector3(4.0, 0, -2.4), { rotationY: 0.58, hitsToBreak: 10 });

  const extraDestructibles = [
    new Crate(scene, physics, new THREE.Vector3(-1.0, 0, -3.2), { rotationY: -0.42, hitsToBreak: 8 }),
    new Crate(scene, physics, new THREE.Vector3(1.3, 0, 3.1), { rotationY: 0.28, hitsToBreak: 8 }),
    new Crate(scene, physics, new THREE.Vector3(-6.2, 0, -4.1), { rotationY: 0.92, hitsToBreak: 8 }),
    new Crate(scene, physics, new THREE.Vector3(6.2, 0, 4.2), { rotationY: -0.68, hitsToBreak: 8 }),
  ];
  const crates = [coverA, coverB, ...extraDestructibles];

  // ---------- 6. Хаотичные статичные грузовые ящики и штабеля по всей арене ----------
  // Расставлены вне коридоров выхода и вне главной диагонали огня — создают плотную, несимметричную картину.
  const staticCratesDef = [
    // Северо-западный кластер (штабель + повёрнутые ящики)
    { pos: [-8.7, 0, -6.2], size: [1.35, 1.15, 1.35], rot: 0.22, dark: false },
    { pos: [-8.5, 1.15, -6.0], size: [0.95, 0.85, 0.95], rot: -0.35, dark: true },
    { pos: [-7.2, 0, -6.9], size: [1.1, 0.9, 1.5], rot: -0.18, dark: true },
    // Северная стена
    { pos: [-3.4, 0, -7.1], size: [1.5, 1.05, 1.0], rot: 0.31, dark: false },
    { pos: [1.8, 0, -6.9], size: [1.2, 1.2, 1.2], rot: -0.52, dark: true },
    { pos: [2.9, 0, -6.2], size: [0.9, 0.8, 1.1], rot: 0.14, dark: false },
    // Юго-восточный кластер (штабель + разбросанные ящики)
    { pos: [8.6, 0, 6.2], size: [1.4, 1.15, 1.3], rot: -0.28, dark: false },
    { pos: [8.4, 1.15, 6.0], size: [0.95, 0.82, 0.95], rot: 0.44, dark: true },
    { pos: [4.2, 0, 6.8], size: [1.45, 0.95, 1.05], rot: 0.19, dark: true },
    // Южная и боковые зоны (низкие, чтобы не перекрывать обзор с передней камеры)
    { pos: [-1.7, 0, 6.6], size: [1.2, 0.85, 1.0], rot: -0.46, dark: false },
    { pos: [-8.5, 0, -0.8], size: [1.15, 1.1, 1.4], rot: 0.64, dark: true },
    { pos: [8.4, 0, 0.9], size: [1.25, 1.05, 1.15], rot: -0.39, dark: false },
  ];

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  for (const c of staticCratesDef) {
    const [sx, sy, sz] = c.size;
    const mesh = new THREE.Mesh(boxGeo, c.dark ? darkCrateMat : staticCrateMat);
    mesh.scale.set(sx, sy, sz);
    mesh.position.set(c.pos[0], c.pos[1] + sy / 2, c.pos[2]);
    mesh.rotation.y = c.rot;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), c.rot);
    bodies.push(
      physics.addFixedBox(
        { x: sx / 2, y: sy / 2, z: sz / 2 },
        { x: c.pos[0], y: c.pos[1] + sy / 2, z: c.pos[2] },
        { type: 'obstacle' },
        quat,
      ),
    );
  }

  // Маршруты выхода из противоположных углов прямо за укрытия
  const soldierRoute = {
    points: [
      new THREE.Vector3(-9.7, 0, 7.3), // скрыт за юго-западным углом
      new THREE.Vector3(-9.3, 0, 4.6), // огибает угол стены
      new THREE.Vector3(-5.5, 0, 3.3), // занимает позицию за своим ящиком coverA
    ],
    endState: 'duck',
  };

  const enemyRoute = {
    points: [
      new THREE.Vector3(9.7, 0, -7.3), // скрыт за северо-восточным углом
      new THREE.Vector3(9.3, 0, -4.6), // огибает противоположный угол стены
      new THREE.Vector3(5.5, 0, -3.3), // занимает позицию за своим ящиком coverB
    ],
    endState: 'duck',
  };

  return {
    group,
    crates,
    coverA,
    coverB,
    soldierRoute,
    enemyRoute,
    // Где искать путь при перебежках (стены и ящики внутри определяет физика)
    bounds: { minX: -hw, maxX: hw, minZ: -hd, maxZ: hd },
    update() {},
    dispose() {
      for (const c of crates) c.dispose();
      for (const b of bodies) physics.removeBody(b);
      const geoms = new Set();
      const mats = new Set();
      group.traverse((o) => {
        if (o.geometry) geoms.add(o.geometry);
        if (o.material) mats.add(o.material);
      });
      group.removeFromParent();
      for (const g of geoms) g.dispose();
      for (const m of mats) m.dispose();
      floorTex.dispose();
      wallTex.dispose();
      staticCrateTex.dispose();
    },
  };
}
