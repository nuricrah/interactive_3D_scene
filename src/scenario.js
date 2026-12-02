import { createRandom } from './random.js';

// Сколько противник сидит за ящиком и сколько выглядывает (случайно в пределах, секунды)
const FIRST_HIDE = [1.2, 1.6]; // после того как атакующий открыл огонь
const HIDE_TIME = [1.3, 1.9];
const PEEK_TIME = [1.4, 1.8]; // с учётом плавного подъёма с колена (standUp ~0.5 с) + очередь в ответ
// «Сюжетная броня» — обычный приём постановочных сцен. Пока ящик цел, противника можно ранить,
// но не убить: иначе при неудачном разбросе он погибал бы на выглядывании, и ящик так и не
// разлетался бы. Атакующий в сценарии не погибает вовсе. В ручном режиме брони нет.
const DEFENDER_MIN_HEALTH_IN_COVER = 10;
const ATTACKER_MIN_HEALTH = 1;
// Ящик разлетелся — атакующий на секунду прекращает огонь (пыль, обломки), а противник
// успевает встать и отстреливаться без укрытия. Иначе его иногда добивали за 0.4 с.
const HOLD_FIRE_AFTER_BREAK = 0.8;
// После победы атакующий выжидает секунду и проходит шагом через место, где стоял ящик:
// коллизии там больше нет — это требование ТЗ, и так его видно глазами.
const VICTORY_PAUSE = 1.0;
const VICTORY_STEP_PAST_CRATE = 0.8; // м за центром ящика — не доходя до тела противника

const STATUS = {
  waiting: 'прячется',
  hide: 'прячется',
  peek: 'выглядывает и стреляет',
  exposed: 'укрытия нет — отстреливается',
  won: 'убит',
  advance: 'убит — солдат проходит через место, где стоял ящик',
  done: 'бой окончен',
  manual: 'ручное управление (Reset — вернуть сценарий)',
};

/**
 * Режиссёр боя: решает, что делает обороняющийся, и ведёт финал. Атакующий бежит по маршруту
 * и в конце стреляет (это задано маршрутом). Обороняющийся — простой конечный автомат:
 *
 *   waiting ──(атакующий открыл огонь)──► hide ──(время вышло)──► peek ──(время вышло / ранили)──► hide …
 *      любое состояние ──(ящик разрушен)──► exposed (стоит и отстреливается до конца)
 *      обороняющийся убит ──► won (пауза) ──► advance (атакующий идёт через место ящика) ──► done
 *      атакующий убит (только в ручном режиме) ──► done
 */
export class Scenario {
  constructor({ attacker, defender, crate, seed = 7 }) {
    this.attacker = attacker;
    this.defender = defender;
    this.crate = crate;
    this.seed = seed;
    this.victoryPoint = crate.position.clone().setX(crate.position.x + VICTORY_STEP_PAST_CRATE);
    this.reset();
  }

  /** Вызывать после reset() солдат и ящика. */
  reset() {
    this.random = createRandom(this.seed); // те же паузы и выглядывания, что в прошлый раз
    this.phase = 'waiting';
    this.timer = 0;
    this.manual = false;
    this.wasHit = false;
    this.lastHealth = this.defender.health;
    this.defender.minHealth = DEFENDER_MIN_HEALTH_IN_COVER;
    this.attacker.minHealth = ATTACKER_MIN_HEALTH;
  }

  /** Клавиши 1–7 и клик управляют солдатами вручную — режиссёр не мешает до Reset. */
  takeManualControl() {
    this.manual = true;
    this.defender.minHealth = 0;
    this.attacker.minHealth = 0;
  }

  get status() {
    return STATUS[this.manual ? 'manual' : this.phase];
  }

  update(dt) {
    if (this.manual || this.phase === 'done') return;
    const d = this.defender;

    if (this.attacker.dead) {
      this.phase = 'done';
      return;
    }
    if (d.dead) {
      this.updateVictory(dt);
      return;
    }

    // Ранили — запоминаем: досидит реакцию на попадание и сразу спрячется
    if (d.health < this.lastHealth) this.wasHit = true;
    this.lastHealth = d.health;
    // Пока играет реакция на попадание, команд не даём — иначе анимация оборвётся
    if (d.current === 'hit') return;

    if (this.crate.broken && this.phase !== 'exposed') {
      this.phase = 'exposed'; // прятаться негде: встаёт и стреляет до конца
      d.minHealth = 0; // и теперь его можно убить
      d.setState('shoot');
      this.attacker.holdFire(HOLD_FIRE_AFTER_BREAK);
      return;
    }

    switch (this.phase) {
      case 'waiting':
        if (this.attacker.current === 'shoot') this.hide(FIRST_HIDE);
        break;
      case 'hide':
        this.timer -= dt;
        if (this.timer <= 0) this.peek();
        break;
      case 'peek':
        this.timer -= dt;
        if (this.timer <= 0 || this.wasHit) this.hide(HIDE_TIME);
        break;
    }
  }

  updateVictory(dt) {
    const a = this.attacker;
    if (this.phase !== 'won' && this.phase !== 'advance') {
      this.phase = 'won'; // атакующий сам опускает оружие: цель мертва
      this.timer = VICTORY_PAUSE;
    } else if (this.phase === 'won') {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.phase = 'advance';
        a.followRoute({ points: [a.position.clone(), this.victoryPoint], moveState: 'walk', endState: 'idle' });
      }
    } else if (!a.route && a.baseState === 'idle') {
      this.phase = 'done'; // дошёл и остановился
    }
  }

  hide(range) {
    this.phase = 'hide';
    this.timer = this.random.between(...range);
    this.wasHit = false;
    this.defender.setState('duck');
  }

  peek() {
    this.phase = 'peek';
    this.timer = this.random.between(...PEEK_TIME);
    this.wasHit = false;
    this.defender.setState('shoot'); // встаёт из-за ящика, целится и стреляет
  }
}
