import * as THREE from 'three';

// ---------- Геометрия моста ----------
// Поле боя идёт вдоль оси X на линии z = 4, уровень полотна — ровно y = 0.
const CENTER_Z = 4;
const DECK_LENGTH = 46; // x от -23 до +23
const DECK_WIDTH = 8.4; // z от -0.2 до +8.2
const ROAD_WIDTH = 6.6;
const CURB_WIDTH = (DECK_WIDTH - ROAD_WIDTH) / 2; // 0.9 м с каждой стороны
const CURB_HEIGHT = 0.16;
const SLAB_THICKNESS = 0.75;
const WATER_Y = -6.2;

// Опоры моста стоят по краям и в центре пролёта — видны и с основной камеры, и при облёте
const PIER_XS = [-14, 0, 14];

/** Процедурная текстура асфальта с разметкой и стыками — 1 draw call без внешних картинок. */
function makeRoadTexture() {
  const w = 1024;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // Базовый асфальт
  ctx.fillStyle = '#4f545b';
  ctx.fillRect(0, 0, w, h);

  // Зернистость асфальта (детерминированная, без Math.random)
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 6500; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const v = 62 + Math.floor(rand() * 34);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    ctx.fillRect(x, y, 2, 2);
  }

  // Лёгкая колея от машин вдоль полос
  ctx.fillStyle = 'rgba(30, 33, 38, 0.18)';
  ctx.fillRect(0, h * 0.24, w, h * 0.14);
  ctx.fillRect(0, h * 0.62, w, h * 0.14);

  // Поперечные деформационные швы моста
  ctx.fillStyle = 'rgba(25, 28, 32, 0.45)';
  for (let x = 0; x < w; x += 256) {
    ctx.fillRect(x, 0, 3, h);
  }

  // Белые краевые линии
  ctx.fillStyle = 'rgba(230, 232, 226, 0.55)';
  ctx.fillRect(0, 12, w, 5);
  ctx.fillRect(0, h - 17, w, 5);

  // Пунктирная осевая жёлтая разметка
  ctx.fillStyle = 'rgba(228, 190, 82, 0.72)';
  for (let x = 24; x < w; x += 128) {
    ctx.fillRect(x, h / 2 - 4, 68, 8);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(4, 1);
  tex.anisotropy = 8;
  return tex;
}

/** Текстура лёгкой ряби на воде: прокручивается в update(dt), оживляя реку под мостом. */
function makeWaterTexture() {
  const s = 256;
  const canvas = document.createElement('canvas');
  canvas.width = s;
  canvas.height = s;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#2e5d7a';
  ctx.fillRect(0, 0, s, s);

  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 180; i++) {
    const x = rand() * s;
    const y = rand() * s;
    const len = 18 + rand() * 44;
    const bright = rand() > 0.45;
    ctx.fillStyle = bright ? 'rgba(135, 190, 218, 0.16)' : 'rgba(18, 46, 68, 0.22)';
    ctx.fillRect(x, y, len, 2 + rand() * 3);
    // Дублируем на противоположном краю для бесшовности
    if (x + len > s) ctx.fillRect(x - s, y, len, 2 + rand() * 3);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(18, 18);
  return tex;
}

/**
 * Создаёт 3D-мост, опоры, перила, фонари, берега и реку внизу.
 * Физический коллайдер настила — ровно на y = 0, поэтому маршруты, прыжок и ящик работают без изменений.
 */
export function createBridge(scene, physics) {
  const group = new THREE.Group();
  const bodies = [];
  scene.add(group);

  // Общие материалы
  const roadTex = makeRoadTexture();
  const roadMat = new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.92, metalness: 0.04 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x93979b, roughness: 0.92 });
  const darkConcreteMat = new THREE.MeshStandardMaterial({ color: 0x6f7479, roughness: 0.95 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x3b444e, roughness: 0.55, metalness: 0.45 });
  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: 0xfff0c2,
    emissive: 0xffd27a,
    emissiveIntensity: 1.4,
    roughness: 0.2,
  });
  const grassMat = new THREE.MeshStandardMaterial({ color: 0x5c7349, roughness: 0.95 });
  const rockMat = new THREE.MeshStandardMaterial({ color: 0x6c6b66, roughness: 0.96 });
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a422d, roughness: 0.95 });
  const foliageMat = new THREE.MeshStandardMaterial({ color: 0x3c5e3a, roughness: 0.9 });

  const addBox = (w, h, d, mat, x, y, z, { cast = true, receive = true } = {}) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    group.add(mesh);
    return mesh;
  };

  // ---------- 1. Полотно моста (верх ровно на y = 0) ----------
  const road = new THREE.Mesh(new THREE.PlaneGeometry(DECK_LENGTH, ROAD_WIDTH), roadMat);
  road.rotation.x = -Math.PI / 2;
  road.position.set(0, 0.002, CENTER_Z);
  road.receiveShadow = true;
  group.add(road);

  // Несущая бетонная плита под дорогой (y от -SLAB_THICKNESS до 0)
  addBox(DECK_LENGTH, SLAB_THICKNESS, DECK_WIDTH, darkConcreteMat, 0, -SLAB_THICKNESS / 2, CENTER_Z, {
    cast: true,
    receive: true,
  });

  // Физический пол моста — толстая плита, верх ровно на y = 0 (как в исходной сцене)
  bodies.push(
    physics.addFixedBox(
      { x: DECK_LENGTH / 2 + 12, y: 0.5, z: DECK_WIDTH / 2 },
      { x: 0, y: -0.5, z: CENTER_Z },
      { type: 'floor' },
    ),
  );

  // Продольные стальные балки и поперечные рёбра под плитой
  const beamGeo = new THREE.BoxGeometry(DECK_LENGTH, 0.42, 0.24);
  for (const dz of [-3.4, -1.2, 1.2, 3.4]) {
    const beam = new THREE.Mesh(beamGeo, steelMat);
    beam.position.set(0, -SLAB_THICKNESS - 0.2, CENTER_Z + dz);
    beam.castShadow = true;
    group.add(beam);
  }

  // ---------- 2. Тротуары / бордюры по бокам ----------
  const curbOffsets = [-(ROAD_WIDTH / 2 + CURB_WIDTH / 2), ROAD_WIDTH / 2 + CURB_WIDTH / 2];
  for (const dz of curbOffsets) {
    addBox(DECK_LENGTH, CURB_HEIGHT, CURB_WIDTH, concreteMat, 0, CURB_HEIGHT / 2, CENTER_Z + dz, {
      cast: true,
      receive: true,
    });
    // Низкие физические бордюры: большинство досок остаётся на мосту, часть может перелететь в реку
    bodies.push(
      physics.addFixedBox(
        { x: DECK_LENGTH / 2, y: CURB_HEIGHT / 2, z: CURB_WIDTH / 2 },
        { x: 0, y: CURB_HEIGHT / 2, z: CENTER_Z + dz },
        { type: 'floor' },
      ),
    );
  }

  // ---------- 3. Металлические перила с обеих сторон ----------
  // Тонкие стойки и перекладины не перекрывают обзор солдат с основной камеры
  const postGeo = new THREE.BoxGeometry(0.1, 0.92, 0.1);
  const railGeo = new THREE.BoxGeometry(DECK_LENGTH, 0.06, 0.07);
  const sideZs = [CENTER_Z - DECK_WIDTH / 2 + 0.14, CENTER_Z + DECK_WIDTH / 2 - 0.14];

  for (const rz of sideZs) {
    // Верхняя и средняя перекладины
    for (const ry of [CURB_HEIGHT + 0.46, CURB_HEIGHT + 0.88]) {
      const rail = new THREE.Mesh(railGeo, steelMat);
      rail.position.set(0, ry, rz);
      rail.castShadow = true;
      group.add(rail);
    }
    // Стойки каждые 3.5 м
    for (let x = -DECK_LENGTH / 2 + 0.5; x <= DECK_LENGTH / 2 - 0.5; x += 3.5) {
      const post = new THREE.Mesh(postGeo, steelMat);
      post.position.set(x, CURB_HEIGHT + 0.46, rz);
      post.castShadow = true;
      group.add(post);
    }
  }

  // Невысокие бетонные тумбы по краям моста на въезде/выезде
  const pillarCapGeo = new THREE.BoxGeometry(0.75, 1.3, 0.75);
  for (const px of [-DECK_LENGTH / 2 + 0.4, DECK_LENGTH / 2 - 0.4]) {
    for (const rz of sideZs) {
      const cap = new THREE.Mesh(pillarCapGeo, concreteMat);
      cap.position.set(px, 0.65, rz);
      cap.castShadow = true;
      cap.receiveShadow = true;
      group.add(cap);
    }
  }

  // ---------- 4. Фонарные столбы на дальней стороне (z ≈ 0, не мешают камере) ----------
  const lampZ = sideZs[0];
  const poleGeo = new THREE.CylinderGeometry(0.06, 0.09, 4.4, 8);
  const armGeo = new THREE.BoxGeometry(0.08, 0.08, 1.0);
  const headGeo = new THREE.BoxGeometry(0.28, 0.12, 0.48);
  const bulbGeo = new THREE.BoxGeometry(0.2, 0.05, 0.36);

  for (const lx of [-15, -5, 5, 15]) {
    const pole = new THREE.Mesh(poleGeo, steelMat);
    pole.position.set(lx, CURB_HEIGHT + 2.2, lampZ);
    pole.castShadow = true;
    group.add(pole);

    const arm = new THREE.Mesh(armGeo, steelMat);
    arm.position.set(lx, CURB_HEIGHT + 4.35, lampZ + 0.45);
    group.add(arm);

    const head = new THREE.Mesh(headGeo, steelMat);
    head.position.set(lx, CURB_HEIGHT + 4.32, lampZ + 0.92);
    group.add(head);

    const bulb = new THREE.Mesh(bulbGeo, lampGlowMat);
    bulb.position.set(lx, CURB_HEIGHT + 4.25, lampZ + 0.92);
    group.add(bulb);
  }

  // ---------- 5. Массивные опоры моста и подпорные раскосы (уходят в воду) ----------
  const pierHeight = Math.abs(WATER_Y) + 2.0;
  const pierCenterY = -SLAB_THICKNESS - pierHeight / 2 + 0.1;

  for (const px of PIER_XS) {
    // Поперечная ригельная балка под пролётом
    addBox(1.5, 0.7, DECK_WIDTH + 0.6, concreteMat, px, -SLAB_THICKNESS - 0.35, CENTER_Z, {
      cast: false,
      receive: true,
    });
    // Две колонны на каждой опоре
    for (const dz of [-2.8, 2.8]) {
      addBox(1.3, pierHeight, 1.5, darkConcreteMat, px, pierCenterY, CENTER_Z + dz, {
        cast: false,
        receive: true,
      });
      // Уширенный фундамент на уровне воды
      addBox(2.0, 1.4, 2.2, concreteMat, px, WATER_Y + 0.1, CENTER_Z + dz, {
        cast: false,
        receive: true,
      });
    }
    // Перемычка между колоннами над водой
    addBox(0.8, 0.7, 4.4, darkConcreteMat, px, WATER_Y + 1.4, CENTER_Z, { cast: false, receive: true });
  }

  // Диагональные подкосы от опор к пролёту — делают силуэт моста сразу узнаваемым
  const strutGeo = new THREE.BoxGeometry(4.4, 0.36, 0.36);
  for (const px of PIER_XS) {
    for (const dirX of [-1, 1]) {
      for (const dz of [-2.8, 2.8]) {
        const strut = new THREE.Mesh(strutGeo, steelMat);
        strut.position.set(px + dirX * 2.1, -SLAB_THICKNESS - 1.5, CENTER_Z + dz);
        strut.rotation.z = dirX * 0.56;
        group.add(strut);
      }
    }
  }

  // ---------- 6. Берега, устои моста и подъездные дороги ----------
  for (const side of [-1, 1]) {
    const edgeX = side * (DECK_LENGTH / 2);

    // Бетонный устой (подпорная стенка на берегу)
    addBox(3.5, Math.abs(WATER_Y) + 1.5, DECK_WIDTH + 1.6, darkConcreteMat, edgeX + side * 1.6, WATER_Y / 2 - 0.3, CENTER_Z, {
      cast: false,
      receive: true,
    });

    // Продолжение дороги на берегу
    const approachRoad = new THREE.Mesh(new THREE.PlaneGeometry(36, ROAD_WIDTH), roadMat);
    approachRoad.rotation.x = -Math.PI / 2;
    approachRoad.position.set(edgeX + side * 18, 0.001, CENTER_Z);
    approachRoad.receiveShadow = true;
    group.add(approachRoad);

    // Зелёные насыпи берегов с пологим откосом, уходящим в воду (без резких выступов)
    const bankShape = new THREE.Shape();
    bankShape.moveTo(0, WATER_Y - 1.5);
    bankShape.lineTo(side * 4.5, WATER_Y - 1.5);
    bankShape.lineTo(side * 46, WATER_Y - 1.5);
    bankShape.lineTo(side * 46, -0.02);
    bankShape.lineTo(side * 4.5, -0.02);
    bankShape.lineTo(0, WATER_Y - 0.5);
    bankShape.closePath();

    const bankGeo = new THREE.ExtrudeGeometry(bankShape, { depth: 84, bevelEnabled: false });
    bankGeo.translate(edgeX, 0, CENTER_Z - 42);
    const bankMesh = new THREE.Mesh(bankGeo, grassMat);
    bankMesh.receiveShadow = true;
    group.add(bankMesh);

    // Каменная отсыпка вдоль самого уреза воды
    const riprap = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.2, 84), rockMat);
    riprap.position.set(edgeX + side * 1.4, WATER_Y + 0.4, CENTER_Z);
    riprap.rotation.z = -side * 0.72;
    riprap.receiveShadow = true;
    group.add(riprap);

    // Несколько стилизованных елей ближе к краю берега — видны в основном кадре и при облёте
    const treeOffsets = [
      [3.5, -9, 1.1],
      [6.5, -13, 1.3],
      [5.0, -5.8, 0.95],
      [11, -7.5, 1.2],
      [14, -14, 1.35],
      [4.5, 9.5, 1.05],
      [9.5, 12.5, 1.25],
      [16, -6, 1.1],
    ];
    for (const [dx, dz, sc] of treeOffsets) {
      const tx = edgeX + side * dx;
      const tz = CENTER_Z + dz;
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18 * sc, 0.25 * sc, 1.6 * sc, 6), trunkMat);
      trunk.position.set(tx, 0.8 * sc, tz);
      group.add(trunk);

      const cone1 = new THREE.Mesh(new THREE.ConeGeometry(1.45 * sc, 3.2 * sc, 7), foliageMat);
      cone1.position.set(tx, 2.5 * sc, tz);
      group.add(cone1);

      const cone2 = new THREE.Mesh(new THREE.ConeGeometry(1.05 * sc, 2.6 * sc, 7), foliageMat);
      cone2.position.set(tx, 4.1 * sc, tz);
      group.add(cone2);
    }
  }

  // ---------- 7. Река под мостом ----------
  const waterTex = makeWaterTexture();
  const waterMat = new THREE.MeshStandardMaterial({
    map: waterTex,
    roughness: 0.22,
    metalness: 0.18,
  });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, WATER_Y, CENTER_Z);
  water.receiveShadow = true;
  group.add(water);

  return {
    group,
    update(dt) {
      // Течение реки (перпендикулярно мосту, вдоль оси Z)
      waterTex.offset.y -= dt * 0.08;
      waterTex.offset.x += dt * 0.015;
    },
    dispose() {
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
      roadTex.dispose();
      waterTex.dispose();
    },
  };
}
