import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// Клипы из public/models/animations.json (Mixamo Pro Rifle Pack)
const CLIP_KEYS = ['idle', 'run', 'walk', 'shoot', 'duck', 'standUp', 'hit', 'death', 'jump'];
// Клипы, которые играют один раз (остальные — по кругу)
const ONE_SHOT = new Set(['standUp', 'hit', 'death', 'jump']);

const BLEND_TIME = 0.24; // базовая длительность плавного перехода (с smoothstep-ускорением/торможением)

// ---------- Движение (измерено по root-motion самих Mixamo-клипов) ----------
// Rifle_Run_2: 3.03 м/с. Ускоряем до 1.12 → 3.40 м/с — энергичный бег без скольжения стоп.
const RUN_TIME_SCALE = 1.12;
export const RUN_SPEED = 3.03 * RUN_TIME_SCALE; // ≈3.40 м/с
// Rifle_Walk: 1.15 м/с. Ускоряем до 1.4 → 1.61 м/с.
const WALK_TIME_SCALE = 1.4;
const WALK_SPEED = 1.15 * WALK_TIME_SCALE; // ≈1.61 м/с
// Gunplay_3: 0.20 с на выстрел. При 0.56 → 0.36 с (комфортный темп очереди с выраженной отдачей).
const SHOOT_TIME_SCALE = 0.56;
const STANDUP_TIME_SCALE = 1.5; // 0.76 с → 0.51 с плавного подъёма из-за укрытия
const HIT_TIME_SCALE = 2.0; // 1.15 с → 0.57 с резкого, но живого отшатывания от попадания
const DEATH_TIME_SCALE = 1.25; // 2.20 с → 1.76 с (падает на асфальт уже за ~0.55 с)
const TURN_SPEED = 11; // скорость плавного разворота (экспоненциальное сглаживание)

// ---------- Прыжок ----------
const GRAVITY = 9.81;
const JUMP_CLEARANCE = 0.25; // на сколько стопы проходят выше препятствия, м
const DEFAULT_JUMP_HEIGHT = 0.55; // прыжок без препятствия (клавиша 2), м

// ---------- Бой ----------
export const MAX_HEALTH = 100;
const AIM_TOLERANCE = 0.25; // рад (≈15°): стреляем, только когда почти развернулись к цели
const HIT_REACT_COOLDOWN = 1.6; // гарантирует, что боец успевает дать очередь в ответ без станлока

// Настройки посадки оружия в локальных координатах кости mixamorigRightHand (единицы — см).
// Вектор RightHand → LeftHand в боевых стойках стабилен: (0.56, 33.05, 8.83).
const HAND_BARREL_DIR = new THREE.Vector3(0.56, 33.05, 8.83).normalize();
const HAND_UP_HINT = new THREE.Vector3(0.99, 0.105, 0.1).normalize();

/** Поворот, при котором +X модели оружия идёт по barrelDir, а её верх (+Y) — как можно ближе к upHint. */
function weaponBasis(barrelDir, upHint, target) {
  const x = _bx.copy(barrelDir).normalize(); // ось ствола (+X модели оружия)
  const z = _bz.crossVectors(x, upHint).normalize();
  const y = _by.crossVectors(z, x).normalize(); // верх оружия (+Y)
  return target.setFromRotationMatrix(_basisM.makeBasis(x, y, z));
}
const _bx = new THREE.Vector3();
const _by = new THREE.Vector3();
const _bz = new THREE.Vector3();
const _basisM = new THREE.Matrix4();
// Обычная посадка в правой кисти: подобрана под бег, шаг и присед
const WEAPON_BASIS = weaponBasis(HAND_BARREL_DIR, HAND_UP_HINT, new THREE.Quaternion());
const WEAPON_BASIS_INV = WEAPON_BASIS.clone().invert();

// ---------- Хват винтовки двумя руками ----------
// Обычная посадка не подходит для позы стрельбы: там левая кисть ближе и ниже (расхождение 19–24°),
// и ствол задирался на 10–15° вверх, а левая рука съезжала с цевья. Поэтому каждый кадр ствол
// доворачивается к левой кисти — так, как винтовку держат руки в самой анимации.
const GRIP_PIVOT = new THREE.Vector3(0, 8, 2); // ладонь правой кисти (см): вокруг неё доворачиваем винтовку
const SUPPORT_ANGLE = [25, 45]; // ° от обычной посадки: до 25° ствол идёт к левой кисти, дальше 45° — обычная посадка
const SUPPORT_DIST = [10, 14, 52, 58]; // см: левая кисть держит цевьё на расстоянии 14–52 см от правой
const GRIP_SMOOTH = 0.05; // с: сглаживание доворота, чтобы винтовка не дрожала

// ---------- Доводка прицела корпусом ----------
// Пока боец стреляет, позвоночник доворачивается так, чтобы ствол смотрел точно в точку прицела.
const MAX_AIM_CORRECTION = THREE.MathUtils.degToRad(35); // больше не доворачиваем — иначе поза ломается
// В клипе стрельбы ствол смотрит на 13–27° вбок от направления корпуса. Этот постоянный сдвиг отдаём
// всему телу (поворот таза), а позвоночник доводит только остаток — так боец не скручивается.
const MAX_AIM_YAW_BIAS = THREE.MathUtils.degToRad(40);
const AIM_BIAS_TIME = 0.25; // с: как быстро тело подстраивается под сдвиг позы

// ---------- Вторичное движение поверх клипов ----------
// В клипах Pro Rifle Pack корпус при беге и стрельбе зафиксирован в прицеле, а присед — почти
// неподвижная поза (за 1.7 с кости поворачиваются меньше чем на 2°). Поэтому боец выглядел деревянным.
// Добавляем то, что в играх делают отдельным слоем: плечи идут навстречу ногам, вес переносится.
const SWAY_YAW_PER_M = 0.08; // рад на метр разноса стоп: при беге плечи поворачиваются на ≈5°
const SWAY_ROLL_PER_M = 0.26; // рад на метр разницы высоты стоп: корпус кренится к опорной ноге на ≈3°
const HEAD_STABILIZE = 0.7; // голова гасит 70% поворота плеч — взгляд остаётся впереди
const SWAY_SMOOTH = 0.06; // с

const WEAPON_SPECS = {
  M4: {
    scale: 17.5, // ≈90 см в мировых метрах
    offset: new THREE.Vector3(2, 16, 4),
    muzzle: new THREE.Vector3(3.61, 0.18, 0),
  },
  AK: {
    scale: 28.0, // ≈87 см в мировых метрах
    offset: new THREE.Vector3(2, -3, -1),
    muzzle: new THREE.Vector3(2.92, 0.28, 0),
  },
};

export function jumpParams(height) {
  const velocity = Math.sqrt(2 * GRAVITY * height);
  return { velocity, airTime: (2 * velocity) / GRAVITY };
}

const loader = new GLTFLoader();
const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _qPart = new THREE.Quaternion();
const _qParent = new THREE.Quaternion();
const _qTarget = new THREE.Quaternion();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _xAxis = new THREE.Vector3(1, 0, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);

/** Повернуть кость на qWorld, заданный в мировых осях (вокруг её собственного сустава). */
function rotateBoneWorld(bone, qWorld) {
  bone.parent.getWorldQuaternion(_qParent);
  // local' = inv(P) · qWorld · P · local
  _qLocal.copy(_qParent).invert().multiply(qWorld).multiply(_qParent);
  bone.quaternion.premultiply(_qLocal);
}
const _qLocal = new THREE.Quaternion();

/** Загружает .glb один раз; потом из него можно создать сколько угодно солдат или винтовок. */
export function loadSoldierModel(url) {
  return loader.loadAsync(url);
}

/** Загружает упакованный набор Mixamo-анимаций + референсную позу Y-Bot для точного ретаргетинга. */
export async function loadAnimations(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Не удалось загрузить анимации: HTTP ${res.status}`);
  const bundle = await res.json();
  const clips = {};
  for (const key of CLIP_KEYS) {
    if (!bundle.clips[key]) throw new Error(`В наборе анимаций нет клипа «${key}»`);
    clips[key] = THREE.AnimationClip.parse(bundle.clips[key]);
  }
  const refWorldQuats = {};
  for (const [name, arr] of Object.entries(bundle.refWorldQuats)) {
    refWorldQuats[name] = new THREE.Quaternion(arr[0], arr[1], arr[2], arr[3]);
  }
  return { clips, refHipsY: bundle.refHipsY, refWorldQuats };
}

/**
 * Точный ретаргетинг Mixamo-клипа под конкретный скелет (Swat / Vanguard):
 * переводит мировые вращения костей с учётом разницы их исходных Т-поз (убирает
 * скованность плеч, позвоночника и вывернутые стопы) и масштабирует таз под рост бойца.
 */
function retargetClipForSkeleton(clip, root, refHipsY, refWorldQuats) {
  root.updateMatrixWorld(true);

  const dstWorldQuats = {};
  const parentNameOf = {};
  const bonesByName = {};
  root.traverse((o) => {
    if (o.isBone) {
      bonesByName[o.name] = o;
      dstWorldQuats[o.name] = o.getWorldQuaternion(new THREE.Quaternion());
      parentNameOf[o.name] = o.parent?.isBone ? o.parent.name : null;
    }
  });

  const hips = bonesByName.mixamorigHips;
  const armatureWorldQuat = hips?.parent ? hips.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  const invArmatureQuat = armatureWorldQuat.clone().invert();
  const restHipsCm = hips ? Math.abs(hips.position.z || hips.position.y) : refHipsY;
  const hipsRatio = restHipsCm / refHipsY;

  const newTracks = [];
  const tmpV = new THREE.Vector3();
  const tmpQ = new THREE.Quaternion();
  const left = new THREE.Quaternion();
  const right = new THREE.Quaternion();

  for (const track of clip.tracks) {
    const dot = track.name.indexOf('.');
    const boneName = track.name.slice(0, dot);
    const prop = track.name.slice(dot + 1);

    if (!dstWorldQuats[boneName]) continue;

    if (boneName === 'mixamorigHips' && prop === 'position') {
      const vals = new Float32Array(track.values.length);
      for (let i = 0; i < track.values.length; i += 3) {
        tmpV
          .set(track.values[i], track.values[i + 1], track.values[i + 2])
          .multiplyScalar(hipsRatio)
          .applyQuaternion(invArmatureQuat);
        vals[i] = tmpV.x;
        vals[i + 1] = tmpV.y;
        vals[i + 2] = tmpV.z;
      }
      newTracks.push(new THREE.VectorKeyframeTrack(track.name, track.times, vals));
    } else if (prop === 'quaternion') {
      const srcW = refWorldQuats[boneName];
      const dstW = dstWorldQuats[boneName];
      if (!srcW) continue;

      const pName = parentNameOf[boneName];
      const srcParentW = pName && refWorldQuats[pName] ? refWorldQuats[pName] : new THREE.Quaternion();
      const dstParentW = pName && dstWorldQuats[pName] ? dstWorldQuats[pName] : armatureWorldQuat;

      // Q_dst(t) = inv(W_dst0(parent)) * W_src0(parent) * Q_src(t) * inv(W_src0(bone)) * W_dst0(bone)
      left.copy(dstParentW).invert().multiply(srcParentW);
      right.copy(srcW).invert().multiply(dstW);

      const vals = new Float32Array(track.values.length);
      for (let i = 0; i < track.values.length; i += 4) {
        tmpQ
          .set(track.values[i], track.values[i + 1], track.values[i + 2], track.values[i + 3])
          .premultiply(left)
          .multiply(right)
          .normalize();
        vals[i] = tmpQ.x;
        vals[i + 1] = tmpQ.y;
        vals[i + 2] = tmpQ.z;
        vals[i + 3] = tmpQ.w;
      }
      newTracks.push(new THREE.QuaternionKeyframeTrack(track.name, track.times, vals));
    }
  }

  return new THREE.AnimationClip(clip.name, clip.duration, newTracks);
}

export class Soldier {
  constructor(
    gltf,
    {
      animations,
      weaponGltf,
      weaponType = 'M4',
      scale = 1.0,
      position = new THREE.Vector3(),
      facing = 0,
      route = null,
      name = 'Солдат',
      startState = 'idle',
      damage = 20,
      spreadDeg = 1,
      aimLag = 0.2,
    } = {},
  ) {
    this.name = name;
    this.startState = startState;
    this.damage = damage;
    this.spread = THREE.MathUtils.degToRad(spreadDeg);
    this.aimLag = aimLag;

    this.root = SkeletonUtils.clone(gltf.scene);
    this.root.scale.setScalar(scale);

    this.root.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        if (obj.isSkinnedMesh) obj.frustumCulled = false;
      }
    });

    // Крепим реалистичную винтовку к правой кисти; ствол проходит точно через левую руку
    const hand = this.root.getObjectByName('mixamorigRightHand');
    const spec = WEAPON_SPECS[weaponType] ?? WEAPON_SPECS.M4;
    this.rightHand = hand;
    this.leftHand = this.root.getObjectByName('mixamorigLeftHand');
    this.weaponSpec = spec;
    this.weaponBasePos = spec.offset.clone(); // положение винтовки в кисти при текущем довороте
    this.gripQuat = WEAPON_BASIS.clone(); // текущий (сглаженный) поворот винтовки в кисти
    this.weapon = weaponGltf.scene.clone(true);
    this.weapon.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    this.weapon.scale.setScalar(spec.scale);
    this.weapon.quaternion.copy(WEAPON_BASIS);
    this.weapon.position.copy(this.weaponBasePos);
    hand.add(this.weapon);

    // Точка на конце ствола: отсюда вылетает пуля и здесь горит вспышка
    this.muzzle = new THREE.Object3D();
    this.muzzle.position.copy(spec.muzzle);
    this.weapon.add(this.muzzle);

    this.feet = [
      this.root.getObjectByName('mixamorigLeftToeBase') ?? this.root.getObjectByName('mixamorigLeftFoot'),
      this.root.getObjectByName('mixamorigRightToeBase') ?? this.root.getObjectByName('mixamorigRightFoot'),
    ];
    this.headBone = this.root.getObjectByName('mixamorigHead');
    this.spineBone = this.root.getObjectByName('mixamorigSpine2');
    this.spineChain = ['mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2']
      .map((n) => this.root.getObjectByName(n))
      .filter(Boolean);
    this.upperSpine = this.spineChain.slice(-2); // Spine1 и Spine2: на них раскачиваются плечи
    this.hipsBone = this.root.getObjectByName('mixamorigHips');
    this.rightArmBone = this.root.getObjectByName('mixamorigRightArm');
    // Кости, которые код поворачивает поверх клипа. AnimationMixer перезаписывает кость, только если
    // значение в клипе изменилось с прошлого кадра, — в почти неподвижных клипах (присед, стрельба)
    // добавки копились бы кадр за кадром. Поэтому перед mixer.update возвращаем им чистую позу клипа.
    this.proceduralBones = [this.hipsBone, ...this.spineChain, this.headBone, this.rightArmBone].filter(Boolean);
    this.cleanPose = this.proceduralBones.map((b) => b.quaternion.clone());
    // Сдвиг фазы медленного переноса веса — чтобы два бойца не качались синхронно
    this.swayPhase = name.length * 1.7;

    this.target = null;
    // Куда сейчас смотрит прицел (заполняет Combat): к этой точке доворачивается ствол
    this.aimPoint = new THREE.Vector3();
    this.aimValid = false;
    this.onFire = null;
    this.spawnPosition = position.clone();
    this.spawnFacing = facing;
    this.routeDef = route;

    // ---- Анимации с точным ретаргетингом под скелет персонажа ----
    this.mixer = new THREE.AnimationMixer(this.root);
    this.actions = {};
    this.rawWeights = {};
    this.weights = {};
    for (const state of CLIP_KEYS) {
      const clip = retargetClipForSkeleton(
        animations.clips[state],
        this.root,
        animations.refHipsY,
        animations.refWorldQuats,
      );
      const action = this.mixer.clipAction(clip);
      if (ONE_SHOT.has(state)) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      if (state === 'run') action.timeScale = RUN_TIME_SCALE;
      if (state === 'walk') action.timeScale = WALK_TIME_SCALE;
      if (state === 'shoot') action.timeScale = SHOOT_TIME_SCALE;
      if (state === 'standUp') action.timeScale = STANDUP_TIME_SCALE;
      if (state === 'hit') action.timeScale = HIT_TIME_SCALE;
      if (state === 'death') action.timeScale = DEATH_TIME_SCALE;
      this.actions[state] = action;
      this.rawWeights[state] = 0;
      this.weights[state] = 0;
    }

    // Измеряем точную высоту кости носка в idle (для прилегания подошв к асфальту y = 0)
    this.actions.idle.reset().play().setEffectiveWeight(1);
    this.mixer.update(0.05);
    this.root.updateMatrixWorld(true);
    let minFoot = Infinity;
    for (const f of this.feet) minFoot = Math.min(minFoot, f.getWorldPosition(_v).y);
    this.baseY = 0.035 - minFoot;
    this.footRestY = 0.035;
    this.actions.idle.stop();
    this.proceduralBones.forEach((b, i) => this.cleanPose[i].copy(b.quaternion)); // то, что сейчас записал миксер

    this.mixer.addEventListener('finished', (e) => this.onClipFinished(e.action));
    this.mixer.addEventListener('loop', (e) => {
      if (e.action === this.actions.shoot) this.pendingShot = true;
    });

    this.reset();
  }

  /** Вернуть солдата в исходное состояние (для кнопки Reset). */
  reset() {
    for (const state in this.actions) {
      this.actions[state].stop();
      this.rawWeights[state] = 0;
      this.weights[state] = 0;
    }
    this.position = this.spawnPosition.clone();
    this.root.rotation.y = this.spawnFacing;
    this.current = null;
    this.blendTime = BLEND_TIME;
    this.dead = false;
    this.health = MAX_HEALTH;
    this.minHealth = 0;
    this.holdFireTime = 0;
    this.pendingShot = false;
    this.clock = 0;
    this.lastHitReactAt = -Infinity;
    this.route = null;
    this.recoil = 0;
    this.swayYaw = 0;
    this.swayRoll = 0;
    this.aimYawBias = 0;
    this.gripQuat.copy(WEAPON_BASIS);
    this.weaponBasePos.copy(this.weaponSpec.offset);
    this.weapon.quaternion.copy(this.gripQuat);
    this.weapon.position.copy(this.weaponBasePos);

    this.jumpPhase = null;
    this.jumpTime = 0;
    this.jumpVelocity = 0;
    this.jumpAirTime = 0;
    this.jumpCarrySpeed = 0;
    this.yOffset = 0;

    this.baseState = this.startState;
    this.fadeTo(this.startState);
    this.rawWeights[this.startState] = 1;
    this.applyWeights();

    if (this.routeDef) this.followRoute(this.routeDef);
    this.updateTransform(0);
  }

  // ---------- Команды ----------

  /** Зацикленные состояния: 'idle' | 'run' | 'walk' | 'shoot' | 'duck'. */
  setState(state) {
    const prev = this.current;
    this.baseState = state;
    if (this.jumpPhase) return;
    if (this.dead) {
      this.dead = false;
      this.health = MAX_HEALTH;
      this.minHealth = 0;
    }
    // Если сидел в укрытии и встаёт для стрельбы/стойки — проигрываем естественный подъём с колена
    if (prev === 'duck' && (state === 'shoot' || state === 'idle')) {
      this.fadeTo('standUp', { restart: true, blend: 0.16 });
      return;
    }
    const blend = state === 'duck' ? 0.3 : BLEND_TIME;
    this.fadeTo(state, { blend });
  }

  /** Попадание пули: минус здоровье, реакция или смерть. */
  takeDamage(amount) {
    if (this.dead) return;
    this.health = Math.max(this.minHealth, this.health - amount);
    if (this.health === 0) {
      this.die();
    } else if (this.clock - this.lastHitReactAt >= HIT_REACT_COOLDOWN) {
      this.lastHitReactAt = this.clock;
      this.hit();
    }
  }

  /** Прыжок, при котором стопы поднимаются на height метров. С разбега — сохраняет скорость. */
  jump(height = DEFAULT_JUMP_HEIGHT) {
    if (this.dead || this.jumpPhase) return;

    const { velocity, airTime } = jumpParams(height);
    this.jumpVelocity = velocity;
    this.jumpAirTime = airTime;
    this.jumpTime = 0;
    this.jumpCarrySpeed = this.groundSpeed();
    this.jumpPhase = 'air';

    const jumpClip = this.actions.jump.getClip();
    this.actions.jump.timeScale = jumpClip.duration / airTime;
    this.fadeTo('jump', { restart: true, blend: 0.14 });
  }

  hit() {
    if (this.dead || this.jumpPhase || this.current === 'duck') return;
    this.fadeTo('hit', { restart: true, blend: 0.1 });
  }

  die() {
    if (this.dead) return;
    this.dead = true;
    this.jumpPhase = null;
    this.fadeTo('death', { restart: true, blend: 0.12 });
  }

  /** Двигаться по точкам маршрута, перепрыгивая препятствия jumpOver; в конце — endState. */
  followRoute({ points, jumpOver = [], endState = 'idle', moveState = 'run' }) {
    const lengths = [];
    for (let i = 0; i < points.length - 1; i++) lengths.push(points[i].distanceTo(points[i + 1]));
    const total = lengths.reduce((a, b) => a + b, 0);

    this.route = {
      points,
      segment: 0,
      traveled: 0,
      total,
      endState,
      moveState,
      jumps: jumpOver.map((o) => ({ s: distanceAlong(points, lengths, o.position), height: o.height, done: false })),
    };

    this.position.copy(points[0]);
    _dir.subVectors(points[1], points[0]);
    this.root.rotation.y = Math.atan2(_dir.x, _dir.z);
    this.setState(moveState);
  }

  // ---------- Внутренняя логика ----------

  fadeTo(state, { restart = false, blend = BLEND_TIME } = {}) {
    if (this.current === state && !restart) return;
    const action = this.actions[state];
    if (restart || ONE_SHOT.has(state) || this.rawWeights[state] === 0) action.reset();
    action.play();
    action.setEffectiveWeight(this.weights[state]);
    this.current = state;
    this.blendTime = blend;
  }

  onClipFinished(action) {
    const state = Object.keys(this.actions).find((s) => this.actions[s] === action);
    if (state !== this.current) return;

    if (state === 'jump') {
      this.jumpPhase = null;
      this.fadeTo(this.baseState, { blend: 0.18 });
    } else if (state === 'standUp') {
      this.fadeTo(this.baseState, { blend: 0.16 });
    } else if (state === 'hit') {
      this.fadeTo(this.baseState, { blend: 0.15 });
    }
  }

  /**
   * Плавное смешивание весов с S-кривой (smoothstep) и нормировкой суммы к 1:
   * переходы выглядят мягкими и весомыми (без «механического» рывка и без T-позы).
   */
  updateWeights(dt) {
    const step = dt / this.blendTime;
    for (const state in this.rawWeights) {
      const target = state === this.current ? 1 : 0;
      const w = this.rawWeights[state];
      this.rawWeights[state] = target > w ? Math.min(1, w + step) : Math.max(0, w - step);
    }
    this.applyWeights();
  }

  applyWeights() {
    let sum = 0;
    for (const state in this.rawWeights) {
      const r = this.rawWeights[state];
      const eased = r * r * (3 - 2 * r); // smoothstep
      this.weights[state] = eased;
      sum += eased;
    }
    for (const state in this.weights) {
      const w = sum > 0 ? this.weights[state] / sum : 0;
      this.weights[state] = w;
      const action = this.actions[state];
      if (w > 0 || state === this.current) action.setEffectiveWeight(w);
      else if (action.isScheduled()) action.stop();
    }
  }

  clipSpeed(state) {
    if (state === 'run') return RUN_SPEED;
    if (state === 'walk') return WALK_SPEED;
    if (state === 'jump') return this.jumpCarrySpeed;
    return 0;
  }

  groundSpeed() {
    let speed = 0;
    for (const state in this.weights) speed += this.weights[state] * this.clipSpeed(state);
    return speed;
  }

  moveAlongRoute(dt) {
    const route = this.route;
    if (!route) return;
    const speed = this.groundSpeed();

    let step = speed * dt;
    while (step > 0 && route.segment < route.points.length - 1) {
      const target = route.points[route.segment + 1];
      _dir.subVectors(target, this.position).setY(0);
      const dist = _dir.length();
      if (dist <= step) {
        this.position.copy(target);
        route.traveled += dist;
        step -= dist;
        route.segment++;
      } else {
        _dir.divideScalar(dist);
        this.position.addScaledVector(_dir, step);
        route.traveled += step;
        step = 0;
        this.turnTowards(_dir, dt);
      }
    }

    const next = route.jumps.find((j) => !j.done);
    if (next && !this.jumpPhase && this.current === route.moveState) {
      const jumpHeight = next.height + JUMP_CLEARANCE;
      const takeoffDistance = (speed * jumpParams(jumpHeight).airTime) / 2;
      const toObstacle = next.s - route.traveled;
      if (toObstacle <= takeoffDistance) {
        next.done = true;
        if (toObstacle > -0.3) this.jump(jumpHeight);
      }
    }

    const remaining = route.total - route.traveled;
    const brakingDistance = (this.clipSpeed(route.moveState) * BLEND_TIME) / 2;
    if (!this.jumpPhase && this.baseState === route.moveState && remaining <= brakingDistance) {
      this.setState(route.endState);
    }
    const stopped = this.baseState !== route.moveState && speed < 0.01 && remaining < 0.5;
    if (route.segment >= route.points.length - 1 || stopped) this.route = null;
  }

  turnTowards(dir, dt) {
    const target = Math.atan2(dir.x, dir.z);
    let diff = target - this.root.rotation.y;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    this.root.rotation.y += diff * (1 - Math.exp(-TURN_SPEED * dt));
  }

  updateJump(dt) {
    if (this.jumpPhase !== 'air') return;
    this.jumpTime += dt;
    if (this.jumpTime >= this.jumpAirTime) {
      this.jumpPhase = null;
      this.fadeTo(this.baseState, { blend: 0.18 });
    }
  }

  footLift() {
    this.root.updateMatrixWorld(true);
    let lowest = Infinity;
    for (const foot of this.feet) lowest = Math.min(lowest, foot.getWorldPosition(_v).y);
    return lowest - this.root.position.y - this.footRestY;
  }

  updateTransform(dt) {
    if (this.jumpPhase === 'air') {
      const t = this.jumpTime;
      const h = Math.max(0, this.jumpVelocity * t - (GRAVITY * t * t) / 2);
      const ease = Math.min(1, t / 0.1);
      this.yOffset = h - this.footLift() * ease;
    } else {
      this.yOffset *= Math.exp(-dt / 0.06);
    }
    const yGround = this.dead ? 0 : this.baseY;
    this.root.position.set(this.position.x, this.position.y + yGround + this.yOffset, this.position.z);
  }

  /**
   * Вторичное движение поверх клипов, чтобы боец не выглядел манекеном:
   * - дыхание грудной клетки;
   * - при беге и шаге плечи поворачиваются навстречу ногам, корпус кренится к опорной ноге,
   *   а голова гасит большую часть поворота — взгляд остаётся впереди;
   * - в приседе и при стрельбе — медленный перенос веса с ноги на ногу;
   * - в приседе и стойке — осмотр головой по сторонам.
   */
  applyLifeMotion(dt) {
    if (this.dead) {
      this.swayYaw = 0;
      this.swayRoll = 0;
      return;
    }
    const w = this.weights;

    if (this.spineBone) {
      _qDelta.setFromAxisAngle(_xAxis, Math.sin(this.clock * 2.4) * 0.028); // дыхание
      this.spineBone.quaternion.multiply(_qDelta);
    }

    // Бег и шаг: фаза берётся из положения стоп, поэтому качание всегда в такт шагам
    let yaw = 0;
    let roll = 0;
    const moveW = (w.run || 0) + (w.walk || 0);
    if (moveW > 0.01) {
      this.root.updateMatrixWorld(true);
      const l = this.root.worldToLocal(this.feet[0].getWorldPosition(_a));
      const r = this.root.worldToLocal(this.feet[1].getWorldPosition(_b));
      yaw += (l.z - r.z) * SWAY_YAW_PER_M * moveW; // левая нога впереди — правое плечо вперёд
      roll += (l.y - r.y) * SWAY_ROLL_PER_M * moveW; // крен в сторону опорной (нижней) ноги
    }
    // Присед и стрельба на месте: медленный перенос веса
    const holdW = (w.duck || 0) + (w.shoot || 0) * 0.7;
    yaw += Math.sin(this.clock * 1.3 + this.swayPhase) * 0.035 * holdW;
    roll += Math.sin(this.clock * 0.9 + this.swayPhase + 1) * 0.03 * holdW;

    const k = 1 - Math.exp(-dt / SWAY_SMOOTH);
    this.swayYaw += (yaw - this.swayYaw) * k;
    this.swayRoll += (roll - this.swayRoll) * k;

    // Оси персонажа в мире: вверх и вперёд (+Z модели)
    const facing = this.root.rotation.y;
    _c.set(Math.sin(facing), 0, Math.cos(facing));
    const half = this.upperSpine.length;
    for (const bone of this.upperSpine) {
      rotateBoneWorld(bone, _qTarget.setFromAxisAngle(_yAxis, this.swayYaw / half));
      rotateBoneWorld(bone, _qTarget.setFromAxisAngle(_c, this.swayRoll / half));
    }

    if (this.headBone) {
      rotateBoneWorld(this.headBone, _qTarget.setFromAxisAngle(_yAxis, -this.swayYaw * HEAD_STABILIZE));
      // В приседе и стойке — осмотр по сторонам
      const lookWeight = (w.duck || 0) + (w.idle || 0) * 0.6;
      if (lookWeight > 0.05) {
        _qDelta.setFromAxisAngle(_yAxis, Math.sin(this.clock * 1.15) * 0.22 * lookWeight);
        this.headBone.quaternion.multiply(_qDelta);
        _qDelta.setFromAxisAngle(_xAxis, Math.sin(this.clock * 1.9) * 0.05 * lookWeight);
        this.headBone.quaternion.multiply(_qDelta);
      }
    }
  }

  /** Винтовка в двух руках: ствол каждый кадр доворачивается к левой кисти (см. GRIP_PIVOT). */
  updateWeaponGrip(dt) {
    let weight = 0;
    if (!this.dead && this.leftHand) {
      this.leftHand.getWorldPosition(_a);
      this.rightHand.updateWorldMatrix(true, false);
      this.rightHand.worldToLocal(_a); // левая кисть в координатах правой, см
      const dist = _a.length();
      _a.divideScalar(dist);
      const angle = THREE.MathUtils.radToDeg(_a.angleTo(HAND_BARREL_DIR));
      const [d0, d1, d2, d3] = SUPPORT_DIST;
      weight =
        (1 - THREE.MathUtils.smoothstep(angle, SUPPORT_ANGLE[0], SUPPORT_ANGLE[1])) *
        THREE.MathUtils.smoothstep(dist, d0, d1) *
        (1 - THREE.MathUtils.smoothstep(dist, d2, d3));
    }
    // Левая кисть далеко от цевья (смерть, резкая реакция на попадание) — обычная посадка
    _qTarget.copy(WEAPON_BASIS);
    if (weight > 0) _qTarget.slerp(weaponBasis(_a, HAND_UP_HINT, _qDelta), weight);
    this.gripQuat.slerp(_qTarget, dt > 0 ? 1 - Math.exp(-dt / GRIP_SMOOTH) : 1);
    this.weapon.quaternion.copy(this.gripQuat);

    // Доворачиваем вокруг ладони: рукоять остаётся в правой руке
    _qDelta.copy(this.gripQuat).multiply(WEAPON_BASIS_INV);
    this.weaponBasePos.copy(this.weaponSpec.offset).sub(GRIP_PIVOT).applyQuaternion(_qDelta).add(GRIP_PIVOT);
  }

  /** Куда смотрит ствол (_b) и куда должен смотреть (_c), оба в мировых координатах. */
  measureAim() {
    this.muzzle.getWorldPosition(_a); // заодно обновляет матрицы винтовки и руки
    _b.set(1, 0, 0).transformDirection(this.weapon.matrixWorld);
    _c.subVectors(this.aimPoint, _a).normalize();
  }

  /**
   * Пока стреляет — ствол смотрит точно в точку прицела (туда же, куда полетит пуля):
   * постоянный боковой сдвиг позы стрельбы забирает поворот всего тела, остаток — позвоночник.
   */
  applyAimCorrection(dt) {
    const w = this.weights.shoot || 0;
    if (w < 0.01 || this.dead || this.jumpPhase || !this.aimValid || !this.spineChain.length) return;

    // 1. Тело целиком (таз вместе с ногами) поворачивается на сдвиг позы — плавно
    this.measureAim();
    let yawErr = Math.atan2(_c.x, _c.z) - Math.atan2(_b.x, _b.z);
    yawErr = Math.atan2(Math.sin(yawErr), Math.cos(yawErr));
    const k = (1 - Math.exp(-dt / AIM_BIAS_TIME)) * w;
    this.aimYawBias += (yawErr - this.aimYawBias) * k;
    this.aimYawBias = THREE.MathUtils.clamp(this.aimYawBias, -MAX_AIM_YAW_BIAS, MAX_AIM_YAW_BIAS);
    if (this.hipsBone) rotateBoneWorld(this.hipsBone, _qTarget.setFromAxisAngle(_yAxis, this.aimYawBias * w));

    // 2. Остаток (в основном наклон ствола) — позвоночником. После поворота дуло смещается,
    // и направление на цель чуть меняется, поэтому доводим в несколько проходов.
    let budget = MAX_AIM_CORRECTION;
    for (let pass = 0; pass < 3 && budget > 0; pass++) {
      this.measureAim();
      _qTarget.setFromUnitVectors(_b, _c);
      const angle = 2 * Math.acos(Math.min(1, _qTarget.w));
      if (angle < 0.002) break; // ≈0.1°
      const step = Math.min(angle, budget);
      budget -= step;
      _axis.set(_qTarget.x, _qTarget.y, _qTarget.z).normalize();
      // Поворот делим на три позвонка: изгиб плавный, а ствол поворачивается на весь угол
      _qDelta.setFromAxisAngle(_axis, (step * w) / this.spineChain.length);
      for (const bone of this.spineChain) rotateBoneWorld(bone, _qDelta);
    }
  }

  /** Отдача после выстрела: корпус откидывается, плечо подбрасывает, винтовка отъезжает назад. */
  applyRecoil() {
    _b.set(1, 0, 0).applyQuaternion(this.gripQuat); // ось ствола в координатах кисти
    this.weapon.position.copy(this.weaponBasePos).addScaledVector(_b, -this.recoil * 4.5);
    if (this.dead || this.recoil < 0.005) return;
    if (this.spineBone) {
      const facing = this.root.rotation.y;
      _c.set(Math.cos(facing), 0, -Math.sin(facing)); // ось «влево» персонажа в мире
      rotateBoneWorld(this.spineBone, _qTarget.setFromAxisAngle(_c, -this.recoil * 0.09));
    }
    if (this.rightArmBone) {
      _qDelta.setFromAxisAngle(_xAxis, -this.recoil * 0.07);
      this.rightArmBone.quaternion.multiply(_qDelta);
    }
  }

  targetPosition() {
    if (!this.target) return null;
    return this.target.isVector3 ? this.target : this.target.position;
  }

  updateAim(dt) {
    if (this.baseState !== 'shoot' || !this.target || this.dead) return;
    if (this.target.dead) {
      this.setState('idle');
      return;
    }
    if (!this.jumpPhase) this.turnTowards(_dir.subVectors(this.targetPosition(), this.position), dt);
  }

  holdFire(seconds) {
    this.holdFireTime = seconds;
  }

  canFire() {
    if (this.dead || this.current !== 'shoot' || this.weights.shoot < 0.5 || !this.target) return false;
    if (this.holdFireTime > 0) return false;
    if (this.target.dead) return false;
    _dir.subVectors(this.targetPosition(), this.position);
    const diff = Math.atan2(_dir.x, _dir.z) - this.root.rotation.y;
    return Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff))) < AIM_TOLERANCE;
  }

  update(dt) {
    this.clock += dt;
    this.holdFireTime = Math.max(0, this.holdFireTime - dt);
    this.recoil *= Math.exp(-dt / 0.075);
    this.updateAim(dt);
    this.updateWeights(dt);
    this.proceduralBones.forEach((b, i) => b.quaternion.copy(this.cleanPose[i])); // убрать прошлые добавки
    this.mixer.update(dt);
    this.proceduralBones.forEach((b, i) => this.cleanPose[i].copy(b.quaternion)); // запомнить чистую позу
    this.applyLifeMotion(dt);

    this.moveAlongRoute(dt);
    this.updateJump(dt);
    this.updateTransform(dt);

    // Порядок важен: винтовка ложится в руки → корпус доводит ствол на цель → поверх отдача
    this.updateWeaponGrip(dt);
    this.applyAimCorrection(dt);
    this.applyRecoil();

    if (this.pendingShot) {
      this.pendingShot = false;
      if (this.canFire() && this.onFire) {
        this.recoil = 1.0; // ощутимая отдача винтовки и корпуса на каждом выстреле
        this.root.updateMatrixWorld(true);
        this.onFire(this);
      }
    }
  }
}

/** Расстояние от начала маршрута до точки, ближайшей к position. */
function distanceAlong(points, lengths, position) {
  let best = Infinity;
  let bestS = 0;
  let s = 0;
  const seg = new THREE.Line3();
  const closest = new THREE.Vector3();
  for (let i = 0; i < lengths.length; i++) {
    seg.set(points[i], points[i + 1]);
    const t = seg.closestPointToPointParameter(position, true);
    seg.at(t, closest);
    const d = closest.distanceTo(position);
    if (d < best) {
      best = d;
      bestS = s + t * lengths[i];
    }
    s += lengths[i];
  }
  return bestS;
}
