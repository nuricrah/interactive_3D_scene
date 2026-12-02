import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// Какой клип из .glb отвечает за какое состояние солдата
const CLIPS = {
  idle: 'Idle',
  run: 'Run_Gun',
  shoot: 'Idle_Shoot',
  duck: 'Duck',
  hit: 'HitReact',
  death: 'Death',
  jumpStart: 'Jump', // толчок
  jumpAir: 'Jump_Idle', // полёт
  jumpLand: 'Jump_Land', // приземление
};
// Клипы, которые играют один раз (остальные — по кругу)
const ONE_SHOT = new Set(['hit', 'death', 'jumpStart', 'jumpLand']);

const BLEND_TIME = 0.2; // секунды на плавный переход между анимациями
const GRAVITY = 9.81;
const JUMP_SPEED = 3.6; // м/с вверх → высота прыжка ≈ 0.66 м
// Модель в исходном размере ростом ≈2.2 м (вместе с каской). 0.8 → ≈1.75 м.
const SOLDIER_SCALE = 0.8;

const loader = new GLTFLoader();

/** Загружает .glb один раз; потом из него можно создать сколько угодно солдат. */
export function loadSoldierModel(url) {
  return loader.loadAsync(url);
}

export class Soldier {
  /**
   * @param gltf     результат loadSoldierModel
   * @param options  weapon — имя меша оружия в руке ('AK', 'SMG', 'Pistol'...),
   *                 position — где стоит, facing — поворот в радианах (0 = лицом к +Z)
   */
  constructor(gltf, { weapon = 'AK', position = new THREE.Vector3(), facing = 0 } = {}) {
    // SkeletonUtils.clone, а не .clone(): обычный clone ломает связь меша со скелетом,
    // и копия навсегда застывает в T-позе.
    this.root = SkeletonUtils.clone(gltf.scene);
    this.root.scale.setScalar(SOLDIER_SCALE);

    this.root.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        // Границы скиннед-меша считаются по исходной позе; в анимации он может «выйти» за них,
        // и three.js решит, что модель вне кадра, и перестанет её рисовать.
        if (obj.isSkinnedMesh) obj.frustumCulled = false;
      }
    });

    // В руке модели закреплены сразу 14 видов оружия — оставляем видимым только нужное
    const hand = this.root.getObjectByName('Index1R');
    for (const child of hand.children) {
      if (!child.isBone) child.visible = child.name === weapon;
    }

    this.spawnPosition = position.clone();
    this.spawnFacing = facing;

    // ---- Анимации ----
    this.mixer = new THREE.AnimationMixer(this.root);
    this.actions = {};
    this.weights = {};
    for (const [state, clipName] of Object.entries(CLIPS)) {
      const clip = THREE.AnimationClip.findByName(gltf.animations, clipName);
      if (!clip) throw new Error(`В модели нет анимации «${clipName}»`);
      const action = this.mixer.clipAction(clip);
      if (ONE_SHOT.has(state)) {
        action.setLoop(THREE.LoopOnce, 1);
        // Застыть на последнем кадре, а не выключиться: выключенная анимация резко
        // «пропадает» из смеси, и на долю секунды проступает T-поза.
        action.clampWhenFinished = true;
      }
      this.actions[state] = action;
      this.weights[state] = 0;
    }
    this.mixer.addEventListener('finished', (e) => this.onClipFinished(e.action));

    this.reset();
  }

  /** Вернуть солдата в исходное состояние (для кнопки Reset). */
  reset() {
    for (const state in this.actions) {
      this.actions[state].stop();
      this.weights[state] = 0;
    }
    this.position = this.spawnPosition.clone();
    this.root.rotation.y = this.spawnFacing;
    this.baseState = 'idle'; // «фоновое» состояние, куда возвращаемся после урона/прыжка
    this.current = null;
    this.dead = false;
    this.jumpPhase = null; // null | 'start' | 'air' | 'land'
    this.jumpHeight = 0;
    this.jumpVelocity = 0;

    this.fadeTo('idle');
    this.weights.idle = 1; // первый кадр — сразу Idle, без перехода из T-позы
    this.applyWeights();
    this.updateTransform();
  }

  // ---------- Команды ----------

  /** Зацикленные состояния: 'idle' | 'run' | 'shoot' | 'duck'. */
  setState(state) {
    this.baseState = state;
    if (this.jumpPhase) return; // в воздухе не переключаемся — переключимся после приземления
    this.dead = false; // любая команда «оживляет» — удобно для проверки
    this.fadeTo(state);
  }

  jump() {
    if (this.dead || this.jumpPhase) return;
    this.jumpPhase = 'start';
    this.fadeTo('jumpStart', { restart: true });
  }

  hit() {
    if (this.dead || this.jumpPhase) return;
    this.fadeTo('hit', { restart: true });
  }

  die() {
    if (this.dead) return;
    this.dead = true;
    this.jumpPhase = null;
    this.jumpHeight = 0;
    this.fadeTo('death', { restart: true });
  }

  // ---------- Внутренняя логика ----------

  fadeTo(state, { restart = false } = {}) {
    if (this.current === state && !restart) return;
    const action = this.actions[state];
    // Разовые клипы и клипы, которые сейчас не звучат, начинаем с первого кадра.
    // Зацикленный клип, который ещё не успел затухнуть, продолжаем с того же места — так плавнее.
    if (restart || ONE_SHOT.has(state) || this.weights[state] === 0) action.reset();
    action.play();
    action.setEffectiveWeight(this.weights[state]); // вес растёт с текущего значения, а не скачком
    this.current = state;
  }

  onClipFinished(action) {
    const state = Object.keys(this.actions).find((s) => this.actions[s] === action);
    if (state !== this.current) return; // клип, от которого уже ушли, нас не интересует

    if (state === 'jumpStart') {
      this.jumpPhase = 'air';
      this.jumpVelocity = JUMP_SPEED;
      this.fadeTo('jumpAir');
    } else if (state === 'jumpLand') {
      this.jumpPhase = null;
      this.fadeTo(this.baseState);
    } else if (state === 'hit') {
      this.fadeTo(this.baseState);
    }
    // death: остаётся лежать на последнем кадре
  }

  /**
   * Главный приём против T-позы: веса всех анимаций в сумме всегда равны 1.
   * Если сумма меньше 1, three.js «доливает» недостающее исходной позой модели — это и есть
   * мелькающая T-поза. Поэтому веса двигаем сами и каждый кадр нормируем.
   */
  updateWeights(dt) {
    const step = dt / BLEND_TIME;
    for (const state in this.weights) {
      const target = state === this.current ? 1 : 0;
      const w = this.weights[state];
      this.weights[state] = target > w ? Math.min(1, w + step) : Math.max(0, w - step);
    }
    this.applyWeights();
  }

  applyWeights() {
    let sum = 0;
    for (const state in this.weights) sum += this.weights[state];
    for (const state in this.weights) {
      const w = sum > 0 ? this.weights[state] / sum : 0;
      this.weights[state] = w;
      const action = this.actions[state];
      if (w > 0 || state === this.current) action.setEffectiveWeight(w);
      // Полностью затухший клип останавливаем. Текущий — никогда: при dt = 0 (вкладка была
      // скрыта) его вес ещё 0, и остановка оставила бы скелет без анимации.
      else if (action.isScheduled()) action.stop();
    }
  }

  updateJump(dt) {
    if (this.jumpPhase !== 'air') return;
    this.jumpHeight += this.jumpVelocity * dt;
    this.jumpVelocity -= GRAVITY * dt;
    if (this.jumpHeight <= 0) {
      this.jumpHeight = 0;
      this.jumpPhase = 'land';
      this.fadeTo('jumpLand', { restart: true });
    }
  }

  updateTransform() {
    this.root.position.set(this.position.x, this.position.y + this.jumpHeight, this.position.z);
  }

  update(dt) {
    this.updateJump(dt);
    this.updateWeights(dt);
    this.mixer.update(dt);
    this.updateTransform();
  }
}
