/**
 * Генератор случайных чисел с «зерном» (seed): при одном и том же seed выдаёт одну и ту же
 * последовательность. Нужен, чтобы после Reset бой повторялся так же, как в первый раз,
 * а не каждый раз по-новому (Math.random так не умеет). Алгоритм — mulberry32.
 */
export function createRandom(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; // 0 ≤ x < 1
  };
  next.between = (min, max) => min + (max - min) * next();
  return next;
}
