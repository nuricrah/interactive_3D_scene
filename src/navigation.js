import * as THREE from 'three';
import { CRATE_SIZE } from './crate.js';

const CELL = 0.25; // м — шаг сетки
const BODY_RADIUS = 0.5; // м — запас вокруг бойца: плечи и винтовка не задевают углы ящиков
const MAX_EXPANSIONS = 20000; // защита от зависания, если цель недостижима

const FREE = 1;
const BLOCKED = 2;
// 8 соседей клетки: [dx, dz, цена шага]
const NEIGHBORS = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/**
 * Поиск пути по арене (A* по сетке 25 см).
 * Клетка занята, если человек в ней задевает стену или ящик — это спрашиваем у физики, поэтому
 * разрушенные ящики сразу становятся проходимыми, а осколки на полу не мешают.
 * Физику опрашиваем лениво — только клетки, до которых дошёл поиск, и помним ответ до refresh().
 */
export class NavGrid {
  constructor(physics, { minX, maxX, minZ, maxZ }) {
    this.physics = physics;
    this.minX = minX;
    this.minZ = minZ;
    this.w = Math.ceil((maxX - minX) / CELL);
    this.h = Math.ceil((maxZ - minZ) / CELL);
    const n = this.w * this.h;
    this.cells = new Uint8Array(n); // 0 — ещё не спрашивали, FREE, BLOCKED
    this.cost = new Float32Array(n);
    this.parent = new Int32Array(n);
    this.seen = new Uint32Array(n); // номер поиска, в котором клетку уже открыли
    this.closed = new Uint32Array(n);
    this.search = 0;
    this.heap = new MinHeap();
  }

  /** Забыть занятость клеток: между решениями ящики могли разлететься. */
  refresh() {
    this.cells.fill(0);
  }

  /** Помещается ли боец в точке (x, z). */
  isPointFree(x, z) {
    return this.physics.isAreaFree(x, z, BODY_RADIUS);
  }

  /**
   * Путь от from до to в виде точек для Soldier.followRoute (первая — from, последняя — to).
   * Лишние повороты срезаны: остаются только точки, где без поворота упрёшься в препятствие.
   * null — дойти нельзя.
   */
  findPath(from, to) {
    const start = this.index(from.x, from.z);
    const goal = this.index(to.x, to.z);
    if (start < 0 || goal < 0) return null;

    const search = ++this.search;
    const { cost, parent, seen, closed, heap, w } = this;
    const gx = goal % w;
    const gz = (goal / w) | 0;
    const heuristic = (i) => {
      const dx = Math.abs((i % w) - gx);
      const dz = Math.abs(((i / w) | 0) - gz);
      return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz); // октильное расстояние
    };

    heap.clear();
    cost[start] = 0;
    parent[start] = -1;
    seen[start] = search;
    heap.push(start, heuristic(start));

    let found = false;
    for (let expansions = 0; heap.size > 0 && expansions < MAX_EXPANSIONS; expansions++) {
      const i = heap.pop();
      if (closed[i] === search) continue;
      closed[i] = search;
      if (i === goal) {
        found = true;
        break;
      }
      const x = i % w;
      const z = (i / w) | 0;
      for (const [dx, dz, step] of NEIGHBORS) {
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= w || nz >= this.h) continue;
        const j = nz * w + nx;
        if (closed[j] === search) continue;
        if (j !== goal && !this.isCellFree(j)) continue;
        // По диагонали — только если обе соседние клетки свободны: не срезаем угол ящика
        if (dx && dz && (!this.isCellFree(z * w + nx) || !this.isCellFree(nz * w + x))) continue;
        const c = cost[i] + step;
        if (seen[j] === search && c >= cost[j]) continue;
        seen[j] = search;
        cost[j] = c;
        parent[j] = i;
        heap.push(j, c + heuristic(j));
      }
    }
    if (!found) return null;

    const chain = [];
    for (let i = goal; i !== -1; i = parent[i]) chain.push(i);
    chain.reverse();
    return this.smooth(chain, from, to, start);
  }

  /** Срезаем углы «лесенки» по сетке: от каждой точки идём к самой дальней видимой по прямой. */
  smooth(chain, from, to, start) {
    const pointAt = (k) =>
      k === chain.length - 1 ? to : new THREE.Vector3(this.centerX(chain[k]), 0, this.centerZ(chain[k]));
    const points = [from.clone().setY(0)];
    let anchor = points[0];
    let k = 0;
    while (k < chain.length - 1) {
      let next = chain.length - 1;
      while (next > k + 1 && !this.isLineFree(anchor, pointAt(next), start)) next--;
      anchor = pointAt(next);
      points.push(anchor.clone().setY(0));
      k = next;
    }
    if (points.length === 1) points.push(to.clone().setY(0)); // уже на месте — маршрут из одного шага
    return points;
  }

  /** Прямая a→b проходит только по свободным клеткам (клетку старта не проверяем — боец уже в ней). */
  isLineFree(a, b, start) {
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.ceil(len / (CELL * 0.4));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const i = this.index(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
      if (i < 0) return false;
      if (i !== start && !this.isCellFree(i)) return false;
    }
    return true;
  }

  isCellFree(i) {
    if (this.cells[i] === 0) this.cells[i] = this.isPointFree(this.centerX(i), this.centerZ(i)) ? FREE : BLOCKED;
    return this.cells[i] === FREE;
  }

  index(x, z) {
    const cx = Math.floor((x - this.minX) / CELL);
    const cz = Math.floor((z - this.minZ) / CELL);
    if (cx < 0 || cz < 0 || cx >= this.w || cz >= this.h) return -1;
    return cz * this.w + cx;
  }

  centerX(i) {
    return this.minX + ((i % this.w) + 0.5) * CELL;
  }

  centerZ(i) {
    return this.minZ + (((i / this.w) | 0) + 0.5) * CELL;
  }
}

/**
 * Точка за ящиком, где он закрывает от угрозы: на продолжении линии угроза → центр ящика,
 * gap метров от стенки. angle — поворот этой линии вокруг ящика (если прямо за ним места нет).
 */
export function coverSpot(crate, threat, gap, angle = 0, out = new THREE.Vector3()) {
  const a = Math.atan2(crate.position.x - threat.x, crate.position.z - threat.z) + angle;
  const ux = Math.sin(a);
  const uz = Math.cos(a);
  // Ящик повёрнут на rotationY: переводим направление в его оси и находим, где оно выходит из стенки
  const r = crate.rotationY ?? 0;
  const lx = ux * Math.cos(r) - uz * Math.sin(r);
  const lz = ux * Math.sin(r) + uz * Math.cos(r);
  const toWall = Math.min(
    Math.abs(lx) > 1e-6 ? CRATE_SIZE.x / 2 / Math.abs(lx) : Infinity,
    Math.abs(lz) > 1e-6 ? CRATE_SIZE.z / 2 / Math.abs(lz) : Infinity,
  );
  return out.set(crate.position.x + ux * (toWall + gap), 0, crate.position.z + uz * (toWall + gap));
}

export function pathLength(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += points[i].distanceTo(points[i - 1]);
  return len;
}

/** Как близко путь проходит от точки p (по горизонтали). */
export function pathClearance(points, p) {
  const seg = new THREE.Line3();
  const closest = new THREE.Vector3();
  const flat = new THREE.Vector3(p.x, 0, p.z);
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    seg.set(points[i - 1], points[i]);
    seg.closestPointToPoint(flat, true, closest);
    best = Math.min(best, closest.distanceTo(flat));
  }
  return best;
}

/** Двоичная куча индексов клеток по приоритету — открытый список для A*. */
class MinHeap {
  constructor() {
    this.items = [];
    this.keys = [];
  }

  get size() {
    return this.items.length;
  }

  clear() {
    this.items.length = 0;
    this.keys.length = 0;
  }

  push(item, key) {
    const { items, keys } = this;
    let i = items.length;
    items.push(item);
    keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      items[i] = items[p];
      keys[i] = keys[p];
      i = p;
    }
    items[i] = item;
    keys[i] = key;
  }

  pop() {
    const { items, keys } = this;
    const top = items[0];
    const lastItem = items.pop();
    const lastKey = keys.pop();
    if (items.length > 0) {
      let i = 0;
      const n = items.length;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && keys[r] < keys[l] ? r : l;
        if (keys[c] >= lastKey) break;
        items[i] = items[c];
        keys[i] = keys[c];
        i = c;
      }
      items[i] = lastItem;
      keys[i] = lastKey;
    }
    return top;
  }
}
