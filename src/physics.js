import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';

// Физика всегда шагает ровно на 1/60 секунды, независимо от FPS монитора.
// Так симуляция стабильна и одинакова на 60, 144 и 30 Гц.
const FIXED_DT = 1 / 60;
// Если кадр «подвис», не догоняем больше 5 шагов за раз — иначе зависнем ещё сильнее.
const MAX_STEPS_PER_FRAME = 5;
// Сквозь что человек проходит при поиске пути
const PASSABLE = new Set(['floor', 'debris', 'soldier']);
const NO_ROTATION = { x: 0, y: 0, z: 0, w: 1 };

/**
 * Обёртка над миром Rapier.
 * Физика живёт сама по себе; three.js-меши только копируют из неё положение и поворот.
 */
export class Physics {
  /** Rapier — это WebAssembly, его нужно загрузить перед использованием. */
  static async create() {
    await RAPIER.init();
    return new Physics();
  }

  constructor() {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }); // гравитация в м/с²
    this.world.timestep = FIXED_DT;
    this.accumulator = 0;
    // Подвижные тела, у которых есть меш: { body, mesh, prevPos, prevQuat, currPos, currQuat }
    this.linked = [];
    // Что это за коллайдер — по его номеру (handle): { type: 'floor' | 'cover' | 'soldier' ..., owner }.
    // Так луч выстрела узнаёт, во что попал.
    this.info = new Map();
    this.probeShapes = new Map(); // цилиндры для isAreaFree, по радиусу
  }

  /** Неподвижный ящик-коллайдер (пол, стены, укрытие). half — половины размеров, quat — опциональный поворот. */
  addFixedBox(half, position, info = { type: 'static' }, quat = null) {
    const desc = RAPIER.RigidBodyDesc.fixed().setTranslation(position.x, position.y, position.z);
    if (quat) desc.setRotation(quat);
    const body = this.world.createRigidBody(desc);
    const collider = this.world.createCollider(RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z), body);
    this.info.set(collider.handle, info);
    return body;
  }

  /**
   * Капсула-хитбокс, которую двигает код, а не физика (kinematic): для солдат.
   * Возвращает и тело (чтобы двигать), и коллайдер (чтобы менять высоту и выключать).
   */
  addKinematicCapsule(halfHeight, radius, position, info) {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(position.x, position.y, position.z),
    );
    // Сенсор: лучи в него попадают, но физически он ни с чем не сталкивается. Иначе капсула,
    // которая каждый кадр чуть меняет высоту (дыхание в анимации), толкала бы лежащие рядом
    // осколки — и они бы никогда не успокоились.
    const collider = this.world.createCollider(RAPIER.ColliderDesc.capsule(halfHeight, radius).setSensor(true), body);
    this.info.set(collider.handle, info);
    return { body, collider };
  }

  /**
   * Луч из origin по направлению dir (длина 1) на maxDistance метров.
   * Возвращает первое попадание { point, normal, distance, info } или null, если луч ни во что не попал.
   * excludeBody — тело, которое луч игнорирует (сам стрелок).
   * Осколки луч пропускает: иначе мелкая щепка на полу закрывала бы солдата от пуль.
   */
  castRay(origin, dir, maxDistance, excludeBody) {
    const ray = new RAPIER.Ray(origin, dir);
    const notDebris = (collider) => this.info.get(collider.handle)?.type !== 'debris';
    const hit = this.world.castRayAndGetNormal(
      ray,
      maxDistance,
      true,
      undefined,
      undefined,
      undefined,
      excludeBody,
      notDebris,
    );
    if (!hit) return null;
    const t = hit.timeOfImpact;
    return {
      point: new THREE.Vector3(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t),
      normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
      distance: t,
      info: this.info.get(hit.collider.handle) ?? { type: 'unknown' },
    };
  }

  /**
   * Подвижный ящик, привязанный к мешу. Стартовое положение и поворот берутся из самого меша.
   * options: friction (трение), restitution (упругость), damping / angularDamping (затухание
   * движения и вращения), linvel / angvel (начальная скорость и вращение),
   * ccd (защита от пролёта сквозь пол для мелких быстрых тел), info (метка коллайдера).
   */
  addDynamicBox(mesh, half, options = {}) {
    const {
      friction = 0.7,
      restitution = 0.1,
      damping = 0.05,
      angularDamping = damping,
      linvel = null,
      angvel = null,
      ccd = false,
    } = options;

    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(mesh.position.x, mesh.position.y, mesh.position.z)
      .setRotation(mesh.quaternion)
      .setLinearDamping(damping)
      .setAngularDamping(angularDamping)
      .setCcdEnabled(ccd);
    if (linvel) desc.setLinvel(linvel.x, linvel.y, linvel.z);
    if (angvel) desc.setAngvel(angvel);
    const body = this.world.createRigidBody(desc);
    const collider = this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
        .setFriction(friction)
        .setRestitution(restitution),
      body,
    );
    this.info.set(collider.handle, options.info ?? { type: 'debris' });

    this.linked.push({
      body,
      mesh,
      prevPos: mesh.position.clone(),
      prevQuat: mesh.quaternion.clone(),
      currPos: mesh.position.clone(),
      currQuat: mesh.quaternion.clone(),
    });
    return body;
  }

  /**
   * Превратить подвижное тело в неподвижное: оно больше никогда не сдвинется и не считается.
   * Для осколков, которые уже легли.
   */
  freezeBody(body) {
    const item = this.linked.find((i) => i.body === body);
    if (item) {
      item.mesh.position.copy(item.currPos); // встать точно туда, где тело лежит
      item.mesh.quaternion.copy(item.currQuat);
      this.linked = this.linked.filter((i) => i !== item);
    }
    body.setBodyType(RAPIER.RigidBodyType.Fixed, false);
  }

  /**
   * Помещается ли тут человек: вертикальный цилиндр радиуса radius (от 0.1 до 1.1 м над полом)
   * ни с чем не пересекается. Пол, осколки и хитбоксы солдат не мешают — сквозь них можно пройти.
   */
  isAreaFree(x, z, radius) {
    let shape = this.probeShapes.get(radius);
    if (!shape) {
      shape = new RAPIER.Cylinder(0.5, radius);
      this.probeShapes.set(radius, shape);
    }
    const blocks = (collider) => !PASSABLE.has(this.info.get(collider.handle)?.type);
    const hit = this.world.intersectionWithShape(
      { x, y: 0.6, z },
      NO_ROTATION,
      shape,
      undefined,
      undefined,
      undefined,
      undefined,
      blocks,
    );
    return !hit;
  }

  /** Удаляет тело (вместе с его коллайдерами) из мира. Меш из сцены убирает вызывающий код. */
  removeBody(body) {
    for (let i = 0; i < body.numColliders(); i++) this.info.delete(body.collider(i).handle);
    this.world.removeRigidBody(body);
    this.linked = this.linked.filter((item) => item.body !== body);
  }

  /** Вызывается каждый кадр с реальным dt. */
  update(dt) {
    this.accumulator += dt;

    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
      // Запоминаем, где тела были до шага, — понадобится для плавной отрисовки
      for (const item of this.linked) {
        item.prevPos.copy(item.currPos);
        item.prevQuat.copy(item.currQuat);
      }

      this.world.step();

      for (const item of this.linked) {
        const t = item.body.translation();
        const r = item.body.rotation();
        item.currPos.set(t.x, t.y, t.z);
        item.currQuat.set(r.x, r.y, r.z, r.w);
      }

      this.accumulator -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = 0; // отставание не копим

    // Кадр почти всегда попадает «между» двумя шагами физики.
    // Рисуем промежуточное положение — иначе на 120–144 Гц мониторах движение дёргается.
    const alpha = this.accumulator / FIXED_DT;
    for (const item of this.linked) {
      item.mesh.position.lerpVectors(item.prevPos, item.currPos, alpha);
      item.mesh.quaternion.slerpQuaternions(item.prevQuat, item.currQuat, alpha);
    }
  }
}
