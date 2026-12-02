import * as THREE from 'three';

// ---------- Размеры ящика ----------
// x — глубина (вдоль линии огня), y — высота, z — ширина. Высота 1.2 м — под реалистичного бойца на колене.
const SIZE = new THREE.Vector3(0.9, 1.2, 1.5);
export const CRATE_SIZE = SIZE; // нужен поиску укрытия: где у ящика стенка
const PLANK = 0.06; // толщина досок стенок, крышки и дна
const POST = 0.09; // угловые брусья
const GAP = 0.004; // зазор между кусками: куски не должны пересекаться в момент разлёта
const PLANKS_PER_WALL = 4;
const PLANKS_PER_LID = 3;

// ---------- Разрушение ----------
const HITS_TO_BREAK = 12; // подобрано под сценарий: противник успевает выглянуть 2–3 раза
const BREAK_SPEED = 5; // м/с — с такой скоростью летят куски у самой точки попадания
const COLLIDER_SHRINK = 0.95; // коллайдер куска чуть меньше доски — запас от пересечений
const SETTLE_TIME = 6; // через 6 с после взрыва улёгшиеся куски «замораживаем»
const FORCE_FREEZE_TIME = 12; // через 12 с замораживаем все — гарантия, что ничего не дёргается
const SHAKE_TIME = 0.12; // ящик вздрагивает от каждого попадания

const WOOD_COLORS = [0xa0743c, 0x8f6533, 0xb3854a];
const POST_COLOR = 0x6e4a26;

const _away = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _spin = new THREE.Vector3();

/**
 * Деревянный ящик-укрытие, заранее «нарезанный» на доски (pre-fractured — так делают в играх).
 *
 * Пока ящик цел, физике он виден как ОДИН неподвижный коллайдер, а доски — просто картинка.
 * После HITS_TO_BREAK попаданий коллайдер удаляется (пули и солдаты проходят сквозь это место),
 * а каждая доска становится отдельным физическим телом и разлетается от точки попадания.
 */
export class Crate {
  constructor(scene, physics, position, { rotationY = 0, hitsToBreak = HITS_TO_BREAK } = {}) {
    this.scene = scene;
    this.physics = physics;
    this.position = position.clone(); // центр дна ящика
    this.rotationY = rotationY;
    this.hitsToBreak = hitsToBreak;
    this.onBreak = null; // (center, hitPoint) => {} — для эффекта пыли

    this.group = new THREE.Group();
    this.group.position.copy(this.position);
    this.group.rotation.y = this.rotationY;
    scene.add(this.group);

    this.geometry = new THREE.BoxGeometry(1, 1, 1); // одна геометрия на все куски, размер — через scale
    const woodMaterials = WOOD_COLORS.map((color) => new THREE.MeshStandardMaterial({ color, roughness: 0.9 }));
    const postMaterial = new THREE.MeshStandardMaterial({ color: POST_COLOR, roughness: 0.9 });
    this.materials = [...woodMaterials, postMaterial];

    this.pieces = buildLayout().map(({ center, size, post }, i) => {
      const mesh = new THREE.Mesh(this.geometry, post ? postMaterial : woodMaterials[i % woodMaterials.length]);
      mesh.scale.copy(size);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return {
        mesh,
        localPos: center,
        half: size.clone().multiplyScalar(0.5 * COLLIDER_SHRINK),
        body: null,
        frozen: false,
      };
    });

    this.reset();
  }

  /** Собрать ящик заново (для Reset). */
  reset() {
    for (const piece of this.pieces) {
      if (piece.body) this.physics.removeBody(piece.body);
      piece.body = null;
      piece.frozen = false;
      this.group.add(piece.mesh); // вернуть доску в ящик
      piece.mesh.position.copy(piece.localPos);
      piece.mesh.quaternion.identity();
    }
    if (this.body) this.physics.removeBody(this.body);

    // Целый ящик — один коллайдер: проще и дешевле, чем 48 досок
    const center = this.position.clone().setY(this.position.y + SIZE.y / 2);
    const quat = this.rotationY ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.rotationY) : null;
    this.body = this.physics.addFixedBox(SIZE.clone().multiplyScalar(0.5), center, { type: 'cover', owner: this }, quat);

    this.hitsLeft = this.hitsToBreak;
    this.broken = false;
    this.brokenTime = 0;
    this.shake = 0;
    this.group.position.copy(this.position);
    this.group.rotation.y = this.rotationY;
  }

  /** Полностью удалить ящик и все его физические тела из сцены (при смене сценария). */
  dispose() {
    for (const piece of this.pieces) {
      if (piece.body) this.physics.removeBody(piece.body);
      piece.mesh.removeFromParent();
    }
    if (this.body) this.physics.removeBody(this.body);
    this.body = null;
    this.group.removeFromParent();
    this.geometry.dispose();
    for (const m of this.materials) m.dispose();
  }

  /** Попадание пули: point — куда попали, dir — направление полёта пули. */
  takeHit(point, dir) {
    if (this.broken) return;
    this.hitsLeft--;
    this.shake = SHAKE_TIME;
    if (this.hitsLeft <= 0) this.break(point, dir);
  }

  break(point, dir) {
    this.broken = true;
    this.shake = 0;
    this.group.position.copy(this.position);

    // 1. Убираем коллайдер целого ящика — теперь сквозь это место проходят и пули, и солдаты
    this.physics.removeBody(this.body);
    this.body = null;

    // 2. Каждая доска — отдельное тело со своей начальной скоростью
    this.group.updateMatrixWorld(true);
    for (const piece of this.pieces) {
      this.scene.attach(piece.mesh); // вынимаем из ящика, сохраняя положение в мире

      // Летит от точки попадания: чем ближе к ней, тем быстрее и сильнее закручена
      _away.subVectors(piece.mesh.position, point);
      const dist = _away.length();
      _away.divideScalar(dist || 1);
      const falloff = 1 / (1 + 3 * dist * dist); // 1 у точки попадания, 0.25 — в метре от неё
      const speed = BREAK_SPEED * (0.35 + 0.65 * falloff) * (0.8 + Math.random() * 0.4);
      _vel
        .copy(_away)
        .multiplyScalar(speed)
        .addScaledVector(dir, 1.5 * falloff) // немного по ходу пули
        .add({ x: 0, y: 1 + Math.random() * 1.5, z: 0 }); // и вверх — чтобы разлёт был виден
      _spin.randomDirection().multiplyScalar(2 + 10 * falloff);

      piece.body = this.physics.addDynamicBox(piece.mesh, piece.half, {
        linvel: _vel,
        angvel: _spin,
        ccd: true, // тонкие доски на большой скорости не пролетят сквозь пол
        friction: 0.8, // не скользят по полу как по льду
        restitution: 0.1, // почти не отскакивают
        damping: 0.2, // сопротивление воздуха
        angularDamping: 0.6, // перестают вращаться, а не крутятся на месте
      });
    }

    this.onBreak?.(this.position.clone().setY(SIZE.y / 2), point);
  }

  update(dt) {
    // Вздрагивание от попадания: маленький случайный сдвиг, затухает за SHAKE_TIME
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt);
      const amount = 0.03 * (this.shake / SHAKE_TIME);
      this.group.position.set(
        this.position.x + (Math.random() - 0.5) * amount,
        this.position.y,
        this.position.z + (Math.random() - 0.5) * amount,
      );
    }

    if (!this.broken) return;
    this.brokenTime += dt;
    if (this.brokenTime < SETTLE_TIME) return;

    // Улёгшиеся куски превращаем в неподвижные: дрожать больше нечему, и физика их не считает
    const force = this.brokenTime >= FORCE_FREEZE_TIME;
    for (const piece of this.pieces) {
      if (piece.frozen) continue;
      const body = piece.body;
      if (body.translation().y < -7.5) {
        // Улетел с моста под воду — убираем
        this.physics.removeBody(body);
        piece.body = null;
        piece.mesh.removeFromParent();
        piece.frozen = true;
        continue;
      }
      const v = body.linvel();
      const w = body.angvel();
      const still = body.isSleeping() || (Math.hypot(v.x, v.y, v.z) < 0.05 && Math.hypot(w.x, w.y, w.z) < 0.1);
      if (still || force) {
        this.physics.freezeBody(body);
        piece.frozen = true;
      }
    }
  }

  /** Для HUD: сколько ещё попаданий выдержит. */
  get status() {
    return this.broken ? 'разрушено' : `${this.hitsLeft}/${this.hitsToBreak}`;
  }
}

/**
 * Раскладка досок в координатах ящика (0,0,0 — центр дна).
 * Угловые брусья + 4 стенки по 4 доски + крышка и дно по 3 доски. Каждую доску стенок,
 * крышки и дна пилим на 2 куска в случайном месте — получается 48 кусков.
 */
function buildLayout() {
  const pieces = [];
  const hx = SIZE.x / 2;
  const hz = SIZE.z / 2;
  const H = SIZE.y;

  // Доска от a до b вдоль оси axis, распиленная на 2 куска со случайной длиной
  const addSplit = (axis, a, b, center, size) => {
    const cut = a + (b - a) * (0.35 + Math.random() * 0.3);
    for (const [from, to] of [[a, cut - GAP / 2], [cut + GAP / 2, b]]) {
      const c = center.clone();
      const s = size.clone();
      c[axis] = (from + to) / 2;
      s[axis] = to - from;
      pieces.push({ center: c, size: s, post: false });
    }
  };

  // Угловые брусья на всю высоту
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      pieces.push({
        center: new THREE.Vector3(sx * (hx - POST / 2), H / 2, sz * (hz - POST / 2)),
        size: new THREE.Vector3(POST, H, POST),
        post: true,
      });
    }
  }

  // Стенки: доски лежат горизонтально между брусьями
  const plankH = H / PLANKS_PER_WALL;
  for (let i = 0; i < PLANKS_PER_WALL; i++) {
    const y = (i + 0.5) * plankH;
    const h = plankH - GAP;
    for (const s of [-1, 1]) {
      // передняя и задняя стенки (смотрят вдоль ±X), доски идут вдоль Z
      addSplit('z', -(hz - POST) + GAP, hz - POST - GAP,
        new THREE.Vector3(s * (hx - PLANK / 2), y, 0), new THREE.Vector3(PLANK, h, 0));
      // боковые стенки (смотрят вдоль ±Z), доски идут вдоль X
      addSplit('x', -(hx - POST) + GAP, hx - POST - GAP,
        new THREE.Vector3(0, y, s * (hz - PLANK / 2)), new THREE.Vector3(0, h, PLANK));
    }
  }

  // Крышка и дно: доски идут вдоль Z, внутри стенок
  const innerX = hx - PLANK - GAP;
  const lidW = (2 * innerX) / PLANKS_PER_LID;
  for (let i = 0; i < PLANKS_PER_LID; i++) {
    const x = -innerX + (i + 0.5) * lidW;
    for (const y of [PLANK / 2 + GAP, H - PLANK / 2 - GAP]) {
      addSplit('z', -(hz - PLANK) + GAP, hz - PLANK - GAP,
        new THREE.Vector3(x, y, 0), new THREE.Vector3(lidW - GAP, PLANK, 0));
    }
  }
  return pieces;
}
