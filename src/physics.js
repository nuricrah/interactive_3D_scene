import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';

// Физика всегда шагает ровно на 1/60 секунды, независимо от FPS монитора.
// Так симуляция стабильна и одинакова на 60, 144 и 30 Гц.
const FIXED_DT = 1 / 60;
// Если кадр «подвис», не догоняем больше 5 шагов за раз — иначе зависнем ещё сильнее.
const MAX_STEPS_PER_FRAME = 5;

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
  }

  /** Неподвижный ящик-коллайдер (пол, стены, укрытие). half — половины размеров. */
  addFixedBox(half, position) {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(position.x, position.y, position.z),
    );
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z), body);
    return body;
  }

  /**
   * Подвижный ящик, привязанный к мешу. Стартовое положение и поворот берутся из самого меша.
   * options: friction (трение), restitution (упругость), damping (затухание движения).
   */
  addDynamicBox(mesh, half, options = {}) {
    const { friction = 0.7, restitution = 0.1, damping = 0.05 } = options;

    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(mesh.position.x, mesh.position.y, mesh.position.z)
        .setRotation(mesh.quaternion)
        .setLinearDamping(damping)
        .setAngularDamping(damping),
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
        .setFriction(friction)
        .setRestitution(restitution),
      body,
    );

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

  /** Удаляет тело (вместе с его коллайдерами) из мира. Меш из сцены убирает вызывающий код. */
  removeBody(body) {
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
