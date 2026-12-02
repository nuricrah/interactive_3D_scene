import * as THREE from 'three';
import { createRandom } from './random.js';

// ---------- Настройки стрельбы ----------
// Урон, разброс и скорость прицеливания у каждого солдата свои — см. опции Soldier в main.js
const MAX_RANGE = 60; // м — дальше пуля «улетает»
// Настоящая пуля летит ~700 м/с — трассер было бы не разглядеть. 60 м/с — видно, но быстро.
const TRACER_SPEED = 60;
const TRACER_LENGTH = 1.2;
const FLASH_TIME = 0.06; // сколько горит вспышка у ствола, с
const PUFF_TIME = 0.35; // сколько живёт облачко в месте попадания, с
const POOL_SIZE = 24; // столько трассеров и облачков может быть на экране одновременно

// ---------- Хитбокс солдата ----------
const HITBOX_RADIUS = 0.28;
const HEAD_TO_TOP = 0.24; // макушка шлема на 0.24 м выше кости головы (реалистичные пропорции Mixamo)
// Целимся не в центр, а на 0.50 м ниже макушки (центр груди). Стоящего за укрытием так видно
// над краем (1.28 м > 1.2 м), а присевшего — нет (0.66 м → луч бьёт в середину ящика).
const AIM_BELOW_TOP = 0.5;
// Но если грудь всё-таки закрыта краем укрытия, а плечи или голова видны — целимся в то, что видно
// (на арене иначе линия огня шла в 5 см над краем ящика, и половина пуль уходила в ящик).
const AIM_FALLBACKS = [0.34, 0.2]; // м ниже макушки: плечи, голова

export const HIT_LABELS = {
  soldier: 'солдат',
  cover: 'укрытие',
  obstacle: 'препятствие',
  floor: 'пол',
  miss: 'мимо', // осколки пули пролетают насквозь (см. physics.castRay)
};
const PUFF_COLORS = { soldier: 0xff4b3e, cover: 0xc9a46c, obstacle: 0xc9b98f, floor: 0xb5b0a0 };
// Облачко ставим чуть ближе к стрелку, чем точка попадания: хитбокс солдата — капсула,
// и руки с автоматом торчат перед ней — иначе облачко пряталось бы за ними.
const PUFF_PULLBACK = { soldier: 0.35 };

const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _u = new THREE.Vector3();
const _w = new THREE.Vector3();
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/** Мягкое круглое пятно (белое в центре, прозрачное по краям) — рисуем на canvas, без картинок. */
function makeGlowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.35, 'rgba(255,255,255,0.6)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Слегка отклоняет направление dir в случайную сторону, не больше чем на maxAngle. */
function applySpread(dir, maxAngle, random) {
  _u.set(0, 1, 0);
  if (Math.abs(dir.y) > 0.9) _u.set(1, 0, 0);
  _u.cross(dir).normalize(); // перпендикуляр к dir
  _w.crossVectors(dir, _u); // второй перпендикуляр
  const angle = random() * Math.PI * 2;
  const radius = Math.sqrt(random()) * Math.tan(maxAngle); // равномерно по кругу
  dir.addScaledVector(_u, Math.cos(angle) * radius).addScaledVector(_w, Math.sin(angle) * radius).normalize();
}

/**
 * Стрельба «как в большинстве игр» — hitscan: пуля = мгновенный луч в физическом мире.
 * Луч сразу говорит, во что попали; трассер — только картинка, которая долетает до этой точки.
 * Попадание засчитывается, когда трассер долетел, — так реакция совпадает с тем, что видно.
 */
export class Combat {
  /** onShot({ shooter, type, victim, point }) — вызывается на каждый выстрел, когда пуля долетела */
  constructor(scene, physics, { onShot } = {}) {
    this.scene = scene;
    this.physics = physics;
    this.onShot = onShot;
    this.units = new Map(); // soldier → { body, collider, flash, light, flashLife, top }
    this.glow = makeGlowTexture();

    // Все эффекты создаются один раз и переиспользуются (пул) — во время боя ничего не создаём,
    // поэтому нет ни подвисаний, ни мусора для сборщика памяти.
    const tracerGeometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0, -0.5); // хвост позади «головы»
    const tracerMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.5, 1.7, 0.7), // ярче белого — светится жёлто-оранжевым
      toneMapped: false,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    });
    this.tracers = Array.from({ length: POOL_SIZE }, () => {
      const mesh = new THREE.Mesh(tracerGeometry, tracerMaterial);
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, active: false, from: new THREE.Vector3(), dir: new THREE.Vector3(), traveled: 0, distance: 0, onArrive: null };
    });

    this.puffs = Array.from({ length: POOL_SIZE }, () => {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: this.glow, transparent: true, depthWrite: false }),
      );
      sprite.visible = false;
      scene.add(sprite);
      return { sprite, life: 0, maxLife: PUFF_TIME, size: 1 };
    });
    this.nextPuff = 0;
  }

  /** Подключить солдата: хитбокс в физике + своя вспышка и свет у ствола. */
  addSoldier(soldier) {
    const { body, collider } = this.physics.addKinematicCapsule(0.5, HITBOX_RADIUS, soldier.position, {
      type: 'soldier',
      owner: soldier,
    });

    const flash = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glow,
        color: new THREE.Color(3, 1.5, 0.4), // ярко-оранжевая
        toneMapped: false,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
      }),
    );
    flash.visible = false;
    this.scene.add(flash);

    // Свет от вспышки. Он есть всегда, просто с нулевой яркостью: если добавлять и убирать
    // источники света, three.js каждый раз пересобирает шейдеры — это заметный рывок.
    const light = new THREE.PointLight(0xffaa55, 0, 6, 2);
    this.scene.add(light);

    // У каждого стрелка свой генератор случайностей с постоянным зерном (seed = номер солдата):
    // разброс его пуль после Reset повторяется точь-в-точь, и бой идёт так же, как в первый раз.
    const seed = 1000 + this.units.size;
    this.units.set(soldier, {
      body,
      collider,
      flash,
      light,
      flashLife: 0,
      top: 1.7,
      enabled: true,
      aimY: null, // высота, на которую сейчас смотрит прицел (догоняет цель с задержкой)
      seed,
      random: createRandom(seed),
    });
    soldier.onFire = (shooter) => this.fire(shooter);
  }

  /** Куда целиться: в солдата — на уровне груди/плеч (с задержкой прицела), в точку — в саму точку. */
  aimPoint(shooter) {
    const target = shooter.target;
    if (target.isVector3) return _aim.copy(target);
    const aimY = this.units.get(shooter).aimY ?? this.units.get(target).top - AIM_BELOW_TOP;
    return _aim.set(target.position.x, aimY, target.position.z);
  }

  /**
   * Прицел не прыгает мгновенно: если цель выглянула из-за укрытия, стрелок доводит ствол вверх
   * за ~aimLag секунд. Первые пули после того, как противник встал, ещё уходят в укрытие —
   * у того, кто выглядывает, есть доля секунды, как в жизни.
   */
  updateAim(shooter, unit, dt) {
    const target = shooter.target;
    if (!target || target.isVector3) {
      unit.aimY = null;
      return;
    }
    const desired = this.desiredAimY(shooter, unit, target);
    if (unit.aimY === null) unit.aimY = desired;
    else unit.aimY += (desired - unit.aimY) * (1 - Math.exp(-dt / shooter.aimLag));
  }

  /** Высота прицела: грудь; если её закрывает укрытие — видимая над ним часть; спрятался целиком — грудь. */
  desiredAimY(shooter, unit, target) {
    const top = this.units.get(target).top;
    shooter.muzzle.getWorldPosition(_origin);
    for (const below of [AIM_BELOW_TOP, ...AIM_FALLBACKS]) {
      _aim.set(target.position.x, top - below, target.position.z);
      _dir.subVectors(_aim, _origin);
      const distance = _dir.length();
      const hit = this.physics.castRay(_origin, _dir.divideScalar(distance), distance + 0.5, unit.body);
      if (hit?.info.owner === target) return top - below;
    }
    return top - AIM_BELOW_TOP; // пули уходят в укрытие — его можно разбить
  }

  fire(shooter) {
    const unit = this.units.get(shooter);
    shooter.muzzle.getWorldPosition(_origin);
    _dir.subVectors(this.aimPoint(shooter), _origin).normalize();
    applySpread(_dir, shooter.spread, unit.random);

    // Один луч — и мы знаем, во что попала пуля. Свой хитбокс стрелок не задевает.
    const hit = this.physics.castRay(_origin, _dir, MAX_RANGE, unit.body);
    const distance = hit ? hit.distance : MAX_RANGE;

    // Вспышка у ствола: случайный поворот и размер, чтобы выстрелы не были одинаковыми
    unit.flash.position.copy(_origin);
    unit.flash.material.rotation = Math.random() * Math.PI;
    unit.flash.scale.setScalar(0.45 + Math.random() * 0.25);
    unit.light.position.copy(_origin);
    unit.flashLife = FLASH_TIME;

    const dir = _dir.clone();
    this.spawnTracer(_origin, _dir, distance, () => this.onImpact(shooter, hit, dir));
  }

  spawnTracer(from, dir, distance, onArrive) {
    // Свободный трассер; если все заняты — берём тот, что летит дольше всех
    let tracer = this.tracers.find((t) => !t.active);
    if (!tracer) tracer = this.tracers.reduce((a, b) => (a.traveled > b.traveled ? a : b));
    tracer.active = true;
    tracer.from.copy(from);
    tracer.dir.copy(dir);
    tracer.traveled = 0;
    tracer.distance = distance;
    tracer.onArrive = onArrive;
    tracer.mesh.quaternion.setFromUnitVectors(Z_AXIS, dir);
    tracer.mesh.visible = true;
  }

  onImpact(shooter, hit, dir) {
    const type = hit ? hit.info.type : 'miss';
    const victim = type === 'soldier' ? hit.info.owner : null;
    if (hit) this.spawnPuff(_u.copy(hit.point).addScaledVector(dir, -(PUFF_PULLBACK[type] ?? 0.05)), type);
    if (victim) victim.takeDamage(shooter.damage);
    if (type === 'cover') hit.info.owner?.takeHit(hit.point, dir); // ящик считает попадания сам
    this.onShot?.({ shooter, type, victim, point: hit?.point ?? null });
  }

  /** Облачко в точке point; size — во сколько раз больше обычного (для пыли от разрушения). */
  spawnPuff(point, type, size = type === 'soldier' ? 1.4 : 1) {
    const puff = this.puffs[this.nextPuff];
    this.nextPuff = (this.nextPuff + 1) % this.puffs.length;
    puff.sprite.position.copy(point);
    puff.sprite.material.color.setHex(PUFF_COLORS[type] ?? 0xcccccc);
    puff.sprite.material.rotation = Math.random() * Math.PI;
    puff.size = size; // попадание в солдата — заметнее
    puff.maxLife = PUFF_TIME * (size > 2 ? 2.5 : 1); // большое облако висит дольше
    puff.life = puff.maxLife;
    puff.sprite.visible = true;
  }

  /** Хитбокс повторяет солдата: от пола до макушки. Присел — капсула ниже, умер — выключена. */
  syncHitbox(soldier, unit) {
    soldier.root.updateMatrixWorld(true);
    const bottom = soldier.root.position.y;
    const top = soldier.headBone.getWorldPosition(_u).y + HEAD_TO_TOP;
    unit.top = top;
    unit.collider.setHalfHeight(Math.max(0.05, (top - bottom) / 2 - HITBOX_RADIUS));
    unit.body.setNextKinematicTranslation({ x: soldier.position.x, y: (top + bottom) / 2, z: soldier.position.z });
    if (unit.enabled === soldier.dead) {
      unit.enabled = !soldier.dead;
      unit.collider.setEnabled(unit.enabled); // мёртвый не ловит пули — они летят дальше, в пол
    }
  }

  update(dt) {
    for (const [soldier, unit] of this.units) this.syncHitbox(soldier, unit);
    for (const [soldier, unit] of this.units) {
      this.updateAim(soldier, unit, dt); // после хитбоксов: прицел смотрит на свежую высоту цели
      // Солдат доворачивает корпус так, чтобы ствол смотрел туда же, куда полетит пуля
      soldier.aimValid = !!soldier.target;
      if (soldier.aimValid) soldier.aimPoint.copy(this.aimPoint(soldier));
      unit.flashLife = Math.max(0, unit.flashLife - dt);
      const k = unit.flashLife / FLASH_TIME; // 1 → 0
      unit.flash.visible = k > 0;
      unit.flash.material.opacity = k;
      unit.light.intensity = 8 * k;
    }

    for (const t of this.tracers) {
      if (!t.active) continue;
      t.traveled = Math.min(t.distance, t.traveled + TRACER_SPEED * dt);
      // «Голова» трассера в точке traveled, хвост тянется назад, но не дальше дула
      t.mesh.position.copy(t.from).addScaledVector(t.dir, t.traveled);
      t.mesh.scale.set(0.025, 0.025, Math.max(0.01, Math.min(TRACER_LENGTH, t.traveled)));
      if (t.traveled >= t.distance) {
        t.active = false;
        t.mesh.visible = false;
        t.onArrive?.();
      }
    }

    for (const p of this.puffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      const k = Math.max(0, p.life / p.maxLife); // 1 → 0
      p.sprite.scale.setScalar((0.15 + (1 - k) * 0.45) * p.size); // расширяется
      p.sprite.material.opacity = k; // и тает
      if (p.life <= 0) p.sprite.visible = false;
    }
  }

  /**
   * Для Reset: убрать летящие пули (их попадания уже не засчитаются) и эффекты,
   * сбросить прицелы и «перемотать» генераторы случайностей к началу — бой повторится.
   */
  reset() {
    for (const t of this.tracers) {
      t.active = false;
      t.onArrive = null;
      t.mesh.visible = false;
    }
    for (const p of this.puffs) {
      p.life = 0;
      p.sprite.visible = false;
    }
    this.nextPuff = 0;
    for (const unit of this.units.values()) {
      unit.flashLife = 0;
      unit.flash.visible = false;
      unit.light.intensity = 0;
      unit.aimY = null;
      unit.random = createRandom(unit.seed);
    }
  }
}
