import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// Какой клип из .glb отвечает за какое состояние солдата
const CLIPS = {
  idle: 'Idle',
  run: 'Run_Gun',
  walk: 'Walk_Shoot', // шаг с оружием наизготовку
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
// Модель в исходном размере ростом ≈2.2 м (вместе с каской). 0.8 → ≈1.75 м.
const SOLDIER_SCALE = 0.8;

// ---------- Движение ----------
// Скорость, при которой ноги не скользят. Измерено по клипу Run_Gun: стопа, стоящая на земле,
// уезжает назад на ≈0.42 м за ≈0.12 с, то есть ≈4.25 единиц модели в секунду.
// Если двигать солдата вперёд ровно с этой скоростью, опорная стопа стоит на полу неподвижно.
export const RUN_SPEED = 4.25 * SOLDIER_SCALE; // ≈3.4 м/с
// Шаг измерен так же: ≈2.7 единиц модели в секунду. Анимацию замедляем до 0.8 — спокойный шаг;
// скорость движения уменьшаем во столько же раз, поэтому ноги по-прежнему не скользят.
const WALK_TIME_SCALE = 0.8;
const WALK_SPEED = 2.7 * SOLDIER_SCALE * WALK_TIME_SCALE; // ≈1.7 м/с
const TURN_SPEED = 10; // рад/с — как быстро солдат разворачивается по направлению бега

// ---------- Прыжок ----------
const GRAVITY = 9.81;
const JUMP_TAKEOFF_TIME = 0.15; // в клипе Jump стопы отрываются от земли на 0.15 с
const LAND_TOUCH_TIME = 0.2; // в клипе Jump_Land стопы касаются земли на 0.2 с
const JUMP_CLEARANCE = 0.25; // на сколько стопы проходят выше препятствия, м
const DEFAULT_JUMP_HEIGHT = 0.5; // прыжок без препятствия (клавиша 2), м
const FOOT_REST = 0.02; // высота кости стопы над полом, когда стопа стоит на земле (измерено)

// ---------- Бой ----------
export const MAX_HEALTH = 100;
// Клип Duck — это «присел и встал» (1.67 с). Чтобы сидеть за укрытием, останавливаем его
// в нижней точке: с 0.33 до 1.0 с солдат сидит неподвижно.
const DUCK_HOLD_TIME = 0.6;
const AIM_TOLERANCE = 0.25; // рад (≈15°): стреляем, только когда почти развернулись к цели
// Реакция на попадание (0.43 с) не чаще раза в секунду. Иначе под очередью (выстрел каждые 0.37 с)
// солдат не выходит из анимации попадания и не может выстрелить в ответ.
const HIT_REACT_COOLDOWN = 1.0;
// Где дуло у каждого оружия — в координатах самой модели оружия (измерено по вершинам AK:
// длинная ось X, тонкий конец ствола на x = 2.46, ось ствола на y = 0.58)
const MUZZLES = { AK: new THREE.Vector3(2.46, 0.584, 0) };

/**
 * Прыжок по законам физики: стопы взлетают на высоту height и падают обратно.
 * h = v²/2g → скорость отрыва v = √(2gh); время полёта T = 2v/g.
 */
export function jumpParams(height) {
  const velocity = Math.sqrt(2 * GRAVITY * height);
  return { velocity, airTime: (2 * velocity) / GRAVITY };
}

const loader = new GLTFLoader();
const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();

/** Загружает .glb один раз; потом из него можно создать сколько угодно солдат. */
export function loadSoldierModel(url) {
  return loader.loadAsync(url);
}

export class Soldier {
  /**
   * @param gltf     результат loadSoldierModel
   * @param options  weapon — имя меша оружия в руке ('AK', 'SMG', 'Pistol'...),
   *                 position — где стоит, facing — поворот в радианах (0 = лицом к +Z),
   *                 route — маршрут { points: [Vector3...], jumpOver: [{ position, height }], endState }:
   *                 после Reset солдат бежит по точкам, перепрыгивает препятствия и в конце
   *                 переходит в endState ('idle' или 'shoot'),
   *                 name — имя для подписей («Солдат», «Противник»),
   *                 startState — в каком состоянии стоит после Reset ('idle', 'duck'...),
   *                 damage — урон за попадание, spreadDeg — разброс пуль в градусах,
   *                 aimLag — с какой задержкой (с) прицел догоняет цель, которая сдвинулась
   */
  constructor(
    gltf,
    {
      weapon = 'AK',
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

    // Точка на конце ствола: отсюда вылетает пуля и здесь вспышка. Двигается вместе с рукой.
    this.muzzle = new THREE.Object3D();
    this.muzzle.position.copy(MUZZLES[weapon] ?? MUZZLES.AK);
    hand.getObjectByName(weapon).add(this.muzzle);

    this.feet = [this.root.getObjectByName('FootL'), this.root.getObjectByName('FootR')];
    this.root.traverse((obj) => {
      if (obj.isBone && obj.name === 'Head') this.headBone = obj; // по ней считаем высоту хитбокса
    });
    this.target = null; // в кого (Soldier) или куда (Vector3) целиться
    this.onFire = null; // вызывается на каждом выстреле — его назначает модуль стрельбы
    this.spawnPosition = position.clone();
    this.spawnFacing = facing;
    this.routeDef = route;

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
      if (state === 'walk') action.timeScale = WALK_TIME_SCALE;
      this.actions[state] = action;
      this.weights[state] = 0;
    }
    this.mixer.addEventListener('finished', (e) => this.onClipFinished(e.action));
    // Клип стрельбы (0.37 с) — это одна отдача. Каждый его повтор = один выстрел,
    // поэтому вспышка всегда совпадает с отдачей в анимации.
    this.mixer.addEventListener('loop', (e) => {
      if (e.action === this.actions.shoot) this.pendingShot = true;
    });

    this.reset();
  }

  /** Вернуть солдата в исходное состояние (для кнопки Reset). Если есть маршрут — бежит заново. */
  reset() {
    for (const state in this.actions) {
      this.actions[state].stop();
      this.weights[state] = 0;
    }
    this.position = this.spawnPosition.clone();
    this.root.rotation.y = this.spawnFacing;
    this.current = null;
    this.blendTime = BLEND_TIME;
    this.dead = false;
    this.health = MAX_HEALTH;
    this.minHealth = 0; // > 0 — «сюжетная броня»: сценарий не даёт погибнуть раньше времени
    this.holdFireTime = 0; // > 0 — пауза в стрельбе (сценарий: ждёт, пока осядет пыль)
    this.pendingShot = false;
    this.clock = 0; // время жизни солдата, с — для перезарядки реакции на попадание
    this.lastHitReactAt = -Infinity;
    this.route = null;

    this.jumpPhase = null; // null | 'start' (присел) | 'air' (в воздухе) | 'land' (приземлился)
    this.jumpTime = 0;
    this.jumpVelocity = 0;
    this.jumpAirTime = 0;
    this.jumpCarrySpeed = 0; // горизонтальная скорость, с которой оттолкнулся
    this.yOffset = 0; // вертикальный сдвиг модели (во время прыжка)

    this.baseState = this.startState; // «фоновое» состояние, куда возвращаемся после урона/прыжка
    this.fadeTo(this.startState);
    this.weights[this.startState] = 1; // первый кадр — сразу нужная поза, без перехода из T-позы
    this.applyWeights();

    if (this.routeDef) this.followRoute(this.routeDef);
    this.updateTransform(0);
  }

  // ---------- Команды ----------

  /** Зацикленные состояния: 'idle' | 'run' | 'shoot' | 'duck'. */
  setState(state) {
    this.baseState = state;
    if (this.jumpPhase) return; // в прыжке не переключаемся — переключимся после приземления
    if (this.dead) {
      // любая команда «оживляет» — удобно для проверки
      this.dead = false;
      this.health = MAX_HEALTH;
      this.minHealth = 0;
    }
    this.fadeTo(state);
  }

  /** Попадание пули: минус здоровье, реакция или смерть. Ниже minHealth здоровье не опускается. */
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

    const running = this.jumpCarrySpeed > 0.5;
    this.fadeTo('jumpStart', { restart: true, blend: running ? 0.1 : BLEND_TIME });
    if (running) {
      // С разбега не приседаем: пока солдат сидит, он бы ехал по земле на ногах.
      // Начинаем клип с момента отрыва стоп и сразу взлетаем.
      this.actions.jumpStart.time = JUMP_TAKEOFF_TIME;
      this.jumpPhase = 'air';
    } else {
      this.jumpPhase = 'start'; // с места — сначала присесть, взлёт по ходу клипа
    }
  }

  hit() {
    if (this.dead || this.jumpPhase) return;
    this.fadeTo('hit', { restart: true });
  }

  die() {
    if (this.dead) return;
    this.dead = true;
    this.jumpPhase = null;
    this.fadeTo('death', { restart: true });
  }

  /**
   * Двигаться по точкам маршрута, перепрыгивая препятствия jumpOver; в конце — endState.
   * moveState — чем двигаться: 'run' (бег) или 'walk' (шаг).
   */
  followRoute({ points, jumpOver = [], endState = 'idle', moveState = 'run' }) {
    // Длина каждого отрезка и всего маршрута
    const lengths = [];
    for (let i = 0; i < points.length - 1; i++) lengths.push(points[i].distanceTo(points[i + 1]));
    const total = lengths.reduce((a, b) => a + b, 0);

    this.route = {
      points,
      segment: 0, // на каком отрезке сейчас
      traveled: 0, // сколько уже пробежал вдоль маршрута
      total,
      endState,
      moveState,
      // Для каждого препятствия запоминаем, на каком расстоянии от старта оно стоит
      jumps: jumpOver.map((o) => ({ s: distanceAlong(points, lengths, o.position), height: o.height, done: false })),
    };

    this.position.copy(points[0]);
    _dir.subVectors(points[1], points[0]);
    this.root.rotation.y = Math.atan2(_dir.x, _dir.z); // сразу лицом по маршруту
    this.setState(moveState);
  }

  // ---------- Внутренняя логика ----------

  fadeTo(state, { restart = false, blend = BLEND_TIME } = {}) {
    if (this.current === state && !restart) return;
    const action = this.actions[state];
    // Разовые клипы и клипы, которые сейчас не звучат, начинаем с первого кадра.
    // Зацикленный клип, который ещё не успел затухнуть, продолжаем с того же места — так плавнее.
    if (restart || ONE_SHOT.has(state) || this.weights[state] === 0) action.reset();
    action.play();
    action.setEffectiveWeight(this.weights[state]); // вес растёт с текущего значения, а не скачком
    this.current = state;
    this.blendTime = blend;
  }

  onClipFinished(action) {
    const state = Object.keys(this.actions).find((s) => this.actions[s] === action);
    if (state !== this.current) return; // клип, от которого уже ушли, нас не интересует

    if (state === 'jumpStart') {
      this.fadeTo('jumpAir'); // толчок доигран — поза полёта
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
    const step = dt / this.blendTime;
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

  /** С какой скоростью ноги в этом клипе «отталкивают» землю. */
  clipSpeed(state) {
    if (state === 'run') return RUN_SPEED;
    if (state === 'walk') return WALK_SPEED;
    if (state === 'jumpStart' || state === 'jumpAir') return this.jumpCarrySpeed;
    // Приземлился и приседает (стопы на земле) — стоим. Сразу побежал дальше — сохраняем скорость.
    if (state === 'jumpLand') return this.jumpPhase === 'land' ? 0 : this.jumpCarrySpeed;
    return 0; // idle, стрельба, присед, урон, смерть — на месте
  }

  /**
   * Скорость движения по полу = смесь скоростей клипов с теми же весами, что и у анимаций.
   * Пока Idle плавно переходит в бег (вес бега 0 → 1), скорость так же плавно растёт 0 → 3.4 м/с,
   * и ноги не скользят даже во время перехода.
   */
  groundSpeed() {
    let speed = 0;
    for (const state in this.weights) speed += this.weights[state] * this.clipSpeed(state);
    return speed;
  }

  moveAlongRoute(dt) {
    const route = this.route;
    if (!route) return;
    const speed = this.groundSpeed();

    // Сдвигаемся вдоль маршрута; если за кадр проскочили точку — продолжаем по следующему отрезку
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

    // Прыжок запускаем не по времени, а по расстоянию до препятствия.
    // В воздухе солдат летит airTime секунд со скоростью speed и пролетает speed·airTime метров.
    // Отталкиваемся за половину этого расстояния — тогда вершина прыжка точно над препятствием.
    const next = route.jumps.find((j) => !j.done);
    if (next && !this.jumpPhase && this.current === route.moveState) {
      const jumpHeight = next.height + JUMP_CLEARANCE;
      const takeoffDistance = (speed * jumpParams(jumpHeight).airTime) / 2;
      const toObstacle = next.s - route.traveled;
      if (toObstacle <= takeoffDistance) {
        next.done = true;
        if (toObstacle > -0.3) this.jump(jumpHeight); // уже пробежали мимо — не прыгаем
      }
    }

    // Тормозим заранее: пока бег (шаг) плавно переходит в Idle (BLEND_TIME), скорость линейно
    // падает до нуля, и солдат успевает пройти ещё скорость·BLEND_TIME/2 метров.
    const remaining = route.total - route.traveled;
    const brakingDistance = (this.clipSpeed(route.moveState) * BLEND_TIME) / 2;
    if (!this.jumpPhase && this.baseState === route.moveState && remaining <= brakingDistance) {
      this.setState(route.endState);
    }
    // Дошёл до конца — или затормозил в паре сантиметров от него
    const stopped = this.baseState !== route.moveState && speed < 0.01 && remaining < 0.5;
    if (route.segment >= route.points.length - 1 || stopped) this.route = null;
  }

  turnTowards(dir, dt) {
    const target = Math.atan2(dir.x, dir.z); // модель смотрит вдоль +Z
    let diff = target - this.root.rotation.y;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff)); // кратчайший поворот (−π…π)
    const maxTurn = TURN_SPEED * dt;
    this.root.rotation.y += THREE.MathUtils.clamp(diff, -maxTurn, maxTurn);
  }

  updateJump(dt) {
    // С места: отрываемся, когда в клипе Jump стопы уходят от земли
    if (this.jumpPhase === 'start' && this.actions.jumpStart.time >= JUMP_TAKEOFF_TIME) {
      this.jumpPhase = 'air';
    }
    if (this.jumpPhase !== 'air') return;

    this.jumpTime += dt;
    // Клип приземления включаем заранее: в нём ноги как раз тянутся к земле
    if (this.current !== 'jumpLand' && this.jumpTime >= this.jumpAirTime - LAND_TOUCH_TIME) {
      this.fadeTo('jumpLand', { restart: true, blend: 0.1 });
    }
    if (this.jumpTime >= this.jumpAirTime) {
      // Коснулись земли. С разбега и если дальше бежать — сразу в бег, без приседания на месте.
      if (this.jumpCarrySpeed > 0.5 && this.baseState === 'run') {
        this.jumpPhase = null;
        this.fadeTo('run', { blend: 0.15 });
      } else {
        this.jumpPhase = 'land'; // доиграть приседание, потом onClipFinished вернёт базовое состояние
      }
    }
  }

  /** На сколько нижняя стопа сейчас выше своего «стоячего» положения — по текущей позе. */
  footLift() {
    this.root.updateMatrixWorld(true);
    let lowest = Infinity;
    for (const foot of this.feet) lowest = Math.min(lowest, foot.getWorldPosition(_v).y);
    return lowest - this.root.position.y - FOOT_REST;
  }

  updateTransform(dt) {
    if (this.jumpPhase === 'air') {
      // Стопы летят по параболе h(t) — её задаёт код. Анимация задаёт только позу:
      // она сама поднимает и поджимает ноги. Поэтому ставим модель так, чтобы нижняя стопа
      // была ровно на высоте h(t). Первые 0.1 с включаем это плавно, чтобы не было рывка.
      const t = this.jumpTime;
      const h = Math.max(0, this.jumpVelocity * t - (GRAVITY * t * t) / 2);
      const ease = Math.min(1, t / 0.1);
      this.yOffset = h - this.footLift() * ease;
    } else {
      this.yOffset *= Math.exp(-dt / 0.05); // после приземления плавно возвращаемся на пол
    }
    this.root.position.set(this.position.x, this.position.y + this.yOffset, this.position.z);
  }

  /** Где сейчас цель: позиция солдата или просто точка. */
  targetPosition() {
    if (!this.target) return null;
    return this.target.isVector3 ? this.target : this.target.position;
  }

  updateAim(dt) {
    if (this.baseState !== 'shoot' || !this.target || this.dead) return;
    if (this.target.dead) {
      this.setState('idle'); // цель убита — прекращаем огонь
      return;
    }
    if (!this.jumpPhase) this.turnTowards(_dir.subVectors(this.targetPosition(), this.position), dt);
  }

  /** Не стрелять seconds секунд (остаётся в позе стрельбы и продолжает целиться). */
  holdFire(seconds) {
    this.holdFireTime = seconds;
  }

  /** Стреляем, только если играет стрельба и ствол смотрит почти на цель. */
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
    this.updateAim(dt);
    this.updateWeights(dt);
    this.mixer.update(dt);

    // Присед: держим клип в нижней точке, не даём ему «встать»
    const duck = this.actions.duck;
    if (this.current === 'duck' && duck.time >= DUCK_HOLD_TIME) {
      duck.time = DUCK_HOLD_TIME;
      duck.paused = true;
    }

    this.moveAlongRoute(dt);
    this.updateJump(dt);
    this.updateTransform(dt);

    // Выстрел — после того как поза и положение на этот кадр готовы: дуло там, где его видно
    if (this.pendingShot) {
      this.pendingShot = false;
      if (this.canFire() && this.onFire) {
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
