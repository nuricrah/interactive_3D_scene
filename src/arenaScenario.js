import * as THREE from 'three';
import { createRandom } from './random.js';
import { NavGrid, coverSpot, pathLength, pathClearance } from './navigation.js';

const DEFENDER_MIN_HEALTH_IN_COVER = 10;
const ATTACKER_MIN_HEALTH = 1;
const HOLD_FIRE_AFTER_BREAK = 0.7;
const VICTORY_PAUSE = 1.0;

// ---- Поиск нового укрытия, когда ящик разнесли ----
const REACTION_TIME = 0.25; // с: боец понимает, что ящика больше нет, и срывается с места
const COVER_GAP = 1.2; // м от стенки ящика до бойца — как на стартовых позициях
const SPOT_ANGLES = [0, 0.2, -0.2, 0.35, -0.35]; // рад: если прямо за ящиком места нет — чуть в сторону
const MIN_ENEMY_DISTANCE = 4.5; // м: не прячемся вплотную к противнику
const MIN_PASS_DISTANCE = 2.5; // м: и не бежим мимо него
const CLOSE_PENALTY_FROM = 7; // м: укрытие ближе к противнику хуже — штраф за каждый метр ближе
const CLOSE_PENALTY = 2;

// Ритм перестрелки: сколько сидеть в укрытии и сколько стрелять, выглянув.
// Противник прячется от попадания, но не раньше, чем через hideOnHitAfter секунд, — успевает дать
// очередь в ответ (иначе первая же пуля загоняла его обратно и он почти не стрелял).
const TIMING = {
  attacker: { firstHide: 0.55, peek: [2.2, 2.8], hide: [0.75, 1.15], hideOnHitAfter: Infinity },
  defender: { firstHide: 1.45, peek: [1.7, 2.3], hide: [1.0, 1.5], hideOnHitAfter: 1.1 },
};

const _dir = new THREE.Vector3();

const STATUS = {
  entry: 'бойцы выходят из-за углов и занимают укрытия',
  fight: 'перестрелка из-за укрытий',
  exposed: 'противнику негде спрятаться — добивание',
  won: 'противник убит',
  advance: 'солдат проходит через разрушенное укрытие',
  done: 'бой на арене окончен',
  manual: 'ручное управление (Reset — вернуть сценарий)',
};

/**
 * Режиссёр второго сценария (Арена):
 * 1. Оба солдата одновременно выбегают из противоположных углов арены и прячутся за свои ящики.
 * 2. Ведут перестрелку из-за укрытий (поочерёдно выглядывают, стреляют, прячутся), разнося ящики.
 * 3. Если ящик бойца разлетелся — он сразу ищет целый ящик (кратчайший путь в обход стен и ящиков,
 *    не вплотную к противнику и не мимо него), перебегает и прячется за ним с дальней от врага стороны.
 * 4. Когда противнику больше негде спрятаться, он остаётся открыт и погибает; солдат проходит
 *    сквозь место, где стоял его последний ящик.
 *
 * Состояния бойца: entry (бежит из угла) → hide ⇄ peek (сидит / выглянул и стреляет) →
 * react (ящик разлетелся) → relocate (перебегает) → hide …; exposed — укрыться негде;
 * finish — атакующий добивает стоя.
 */
export class ArenaScenario {
  constructor({ attacker, defender, coverA, coverB, crates, physics, bounds, seed = 19 }) {
    this.attacker = attacker;
    this.defender = defender;
    this.coverA = coverA;
    this.coverB = coverB;
    this.crates = crates;
    this.nav = new NavGrid(physics, bounds);
    this.seed = seed;
    this.reset();
  }

  reset() {
    this.random = createRandom(this.seed);
    this.phase = 'entry';
    this.manual = false;
    this.timer = 0;

    this.attacker.minHealth = ATTACKER_MIN_HEALTH;
    this.defender.minHealth = DEFENDER_MIN_HEALTH_IN_COVER;

    this.a = this.makeFighter(this.attacker, this.coverA, TIMING.attacker);
    this.d = this.makeFighter(this.defender, this.coverB, TIMING.defender);
    this.a.enemy = this.d;
    this.d.enemy = this.a;
    this.fighters = [this.a, this.d];
  }

  makeFighter(unit, cover, timing) {
    return { unit, cover, timing, state: 'entry', timer: 0, peekTime: 0, wasHit: false, lastHealth: unit.health, enemy: null };
  }

  takeManualControl() {
    this.manual = true;
    this.attacker.minHealth = 0;
    this.defender.minHealth = 0;
  }

  get status() {
    if (this.manual) return STATUS.manual;
    if (this.phase === 'fight') {
      const runner = this.fighters.find((f) => f.state === 'react' || f.state === 'relocate');
      if (runner) return `${runner.unit.name}: ящик разбит — перебегает к целому`;
      const open = this.fighters.find((f) => f.state === 'exposed');
      if (open) return `${open.unit.name}: целых ящиков не осталось — стреляет без укрытия`;
    }
    return STATUS[this.phase];
  }

  /** Для HUD: за каким ящиком каждый боец и сколько ящиков ещё цело. */
  get coverText() {
    const intact = this.crates.filter((c) => !c.broken).length;
    const covers = this.fighters.map((f) => {
      const open = f.state === 'exposed' || f.state === 'finish' || f.cover.broken;
      return `${f.unit.name} — ${open ? 'без укрытия' : `ящик ${f.cover.status}`}`;
    });
    return `Укрытия: ${covers.join(' · ')} · целых ящиков: ${intact} из ${this.crates.length}`;
  }

  update(dt) {
    if (this.manual || this.phase === 'done') return;

    const a = this.attacker;
    const d = this.defender;

    if (a.dead) {
      this.phase = 'done';
      return;
    }
    if (d.dead) {
      this.updateVictory(dt);
      return;
    }

    // Сидящий в укрытии боец плавно поворачивается лицом к врагу
    for (const f of this.fighters) {
      const u = f.unit;
      if (!u.route && u.current === 'duck') u.turnTowards(_dir.subVectors(f.enemy.unit.position, u.position), dt);
    }

    // Фаза 1: ждём, пока оба выбегут из углов и спрячутся за ящики
    if (this.phase === 'entry') {
      if (!a.route && !d.route) {
        this.phase = 'fight';
        // Небольшая пауза в укрытии — потом солдат первым выглядывает и открывает огонь
        for (const f of this.fighters) {
          f.state = 'hide';
          f.timer = f.timing.firstHide;
        }
      }
      return;
    }

    for (const f of this.fighters) this.updateFighter(f, dt);
  }

  updateFighter(f, dt) {
    const u = f.unit;
    if (u.health < f.lastHealth) f.wasHit = true;
    f.lastHealth = u.health;

    switch (f.state) {
      case 'exposed':
      case 'finish':
        return;
      case 'react':
        f.timer -= dt;
        if (f.timer <= 0) this.relocate(f);
        return;
      case 'relocate':
        if (f.cover.broken) {
          this.relocate(f); // новый ящик разнесли, пока бежал, — ищем следующий
        } else if (!u.route) {
          f.state = 'hide'; // добежал и присел
          f.timer = this.random.between(...f.timing.hide);
          f.wasHit = false;
        }
        return;
    }

    // Противнику прятаться негде — атакующий встаёт и добивает его
    if (this.phase === 'exposed' && f === this.a) {
      f.state = 'finish';
      standAndShoot(u);
      return;
    }

    // Ящик разлетелся — через мгновение бежим к другому
    if (f.cover.broken) {
      f.state = 'react';
      f.timer = REACTION_TIME;
      return;
    }

    // В укрытии: сидит ⇄ выглядывает и стреляет
    if (u.current === 'hit') return;
    f.timer -= dt;
    f.peekTime += dt;
    if (f.state === 'hide' && f.timer <= 0) {
      f.state = 'peek';
      f.timer = this.random.between(...f.timing.peek);
      f.peekTime = 0;
      f.wasHit = false;
      u.setState('shoot');
    } else if (f.state === 'peek' && (f.timer <= 0 || (f.wasHit && f.peekTime >= f.timing.hideOnHitAfter))) {
      f.state = 'hide';
      f.timer = this.random.between(...f.timing.hide);
      f.wasHit = false;
      u.setState('duck');
    }
  }

  /** Перебежать к ближайшему подходящему целому ящику; если такого нет — остаться без укрытия. */
  relocate(f) {
    const choice = this.pickCover(f);
    if (!choice) {
      this.expose(f);
      return;
    }
    f.cover = choice.crate;
    f.state = 'relocate';
    f.unit.followRoute({ points: choice.path, moveState: 'run', endState: 'duck', snapFacing: false });
  }

  /**
   * Выбор нового укрытия. Кандидаты — целые ящики, кроме ящика противника. Место — за ящиком
   * на линии «противник → ящик», чтобы ящик закрывал от его огня. Путь ищем в обход стен и ящиков.
   * Лучший — с самым коротким путём; ящики ближе 7 м к противнику получают штраф, ближе 4.5 м
   * и маршруты мимо противника (ближе 2.5 м) не подходят.
   */
  pickCover(f) {
    const threat = f.enemy.unit.position;
    const from = f.unit.position;
    this.nav.refresh();

    const candidates = [];
    for (const crate of this.crates) {
      if (crate.broken || crate === f.enemy.cover) continue;
      const spot = this.findSpot(crate, threat);
      if (!spot) continue;
      const penalty = CLOSE_PENALTY * Math.max(0, CLOSE_PENALTY_FROM - spot.distanceTo(threat));
      candidates.push({ crate, spot, penalty, estimate: from.distanceTo(spot) + penalty });
    }
    candidates.sort((x, y) => x.estimate - y.estimate);

    let best = null;
    for (const c of candidates) {
      if (best && c.estimate >= best.score) break; // путь не короче прямой — дальше лучше не будет
      const path = this.nav.findPath(from, c.spot);
      if (!path || pathClearance(path, threat) < MIN_PASS_DISTANCE) continue;
      const score = pathLength(path) + c.penalty;
      if (!best || score < best.score) best = { crate: c.crate, path, score };
    }
    return best;
  }

  /** Свободное место за ящиком, где он закрывает от угрозы; null — места нет или слишком близко к врагу. */
  findSpot(crate, threat) {
    for (const angle of SPOT_ANGLES) {
      const spot = coverSpot(crate, threat, COVER_GAP, angle);
      if (spot.distanceTo(threat) < MIN_ENEMY_DISTANCE) return null;
      if (this.nav.isPointFree(spot.x, spot.z)) return spot;
    }
    return null;
  }

  /** Целых ящиков не осталось: боец стреляет стоя. Если это противник — начинается добивание. */
  expose(f) {
    f.state = 'exposed';
    standAndShoot(f.unit);
    if (f === this.d) {
      this.phase = 'exposed';
      this.defender.minHealth = 0;
      this.attacker.holdFire(HOLD_FIRE_AFTER_BREAK); // даём противнику встать и ответить
    }
  }

  updateVictory(dt) {
    const a = this.attacker;
    if (this.phase !== 'won' && this.phase !== 'advance') {
      this.phase = 'won';
      this.timer = VICTORY_PAUSE;
    } else if (this.phase === 'won') {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.phase = 'advance';
        const goal = this.victoryPoint();
        this.nav.refresh();
        const points = this.nav.findPath(a.position, goal) ?? [a.position.clone(), goal];
        a.followRoute({ points, moveState: 'walk', endState: 'idle', snapFacing: false });
      }
    } else if (!a.route && a.baseState === 'idle') {
      this.phase = 'done';
    }
  }

  /** Финальная точка прохода: сквозь место последнего ящика противника (его коллизии уже нет). */
  victoryPoint() {
    const body = this.defender.position;
    const cover = this.d.cover;
    if (cover.broken && cover.position.distanceTo(body) < 3) {
      return cover.position.clone().lerp(body, 1 / 3).setY(0);
    }
    // Противник погиб не у ящика — подходим к нему на полтора метра
    _dir.subVectors(this.attacker.position, body).setY(0).normalize();
    return body.clone().addScaledVector(_dir, 1.5).setY(0);
  }
}

/** Встать и стрелять; если боец как раз отшатывается от попадания — встанет, когда доиграет. */
function standAndShoot(unit) {
  unit.route = null;
  if (unit.current === 'hit') unit.baseState = 'shoot';
  else unit.setState('shoot');
}
