/**
 * ИИ-соперник для «Ананаса» (режим тренировки). Работает целиком в браузере.
 *
 * Как думает бот:
 * 1. Перечисляет все допустимые ходы (≤27 на обычной улице, ~230 на первой).
 * 2. Быстрая оценка позиции (эвристика) отсекает заведомо слабые ходы.
 * 3. Метод Монте-Карло: для каждого оставшегося хода много раз мысленно доигрывает
 *    раздачу со случайными картами из ещё не вышедших и считает средний итог
 *    по настоящим правилам подсчёта. Слабые ходы по пути отбрасываются
 *    (последовательное деление пополам), выигрывает ход с лучшим средним.
 *
 * Бот знает ровно то же, что человек: свои карты и сброс, открытую раскладку соперника.
 * Сброс соперника и закрытую раскладку фэнтезиленда он не видит.
 */
import { CAPACITY, ROWS, compare, evaluate, rank, royalty, suit, type Board, type Row, type Value } from "./ofc";

export type Level = "easy" | "medium" | "hard";
export type Move = { place: [number, Row][]; discard: number[] };

export type BotInput = {
  me: Board;
  meFantasy: boolean;
  hand: number[];
  discardCount: number;
  /** Открытая раскладка соперника (пустая, если скрыта). */
  opp: Board;
  oppHidden: boolean;
  oppFantasy: boolean;
  /** Все карты, которые бот видит: свои ряды, рука, свой сброс, открытые ряды соперника. */
  known: number[];
  level: Level;
  /** Для тестов: свой бюджет времени и генератор случайных чисел. */
  budgetMs?: number;
  seed?: number;
};

// ───────────────────────────── Правила (повторяют крейт `ofc`) ─────────────────────────────

export const emptyBoard = (): Board => ({ top: [], middle: [], bottom: [] });
export const cloneBoard = (b: Board): Board => ({ top: b.top.slice(), middle: b.middle.slice(), bottom: b.bottom.slice() });
export const placedCount = (b: Board) => b.top.length + b.middle.length + b.bottom.length;
export const boardCards = (b: Board) => [...b.top, ...b.middle, ...b.bottom];

export function applyMove(b: Board, m: Move): Board {
  const out = cloneBoard(b);
  for (const [c, r] of m.place) out[r].push(c);
  return out;
}

export function isFoul(b: Board): boolean {
  const t = evaluate(b.top);
  const m = evaluate(b.middle);
  return compare(t, m) > 0 || compare(m, evaluate(b.bottom)) > 0;
}

export function royalties(b: Board): number[] {
  if (isFoul(b)) return [0, 0, 0];
  return ROWS.map((r) => royalty(r, b[r]));
}

export function qualifiesFantasy(b: Board): boolean {
  if (isFoul(b)) return false;
  const t = evaluate(b.top);
  return t.cat === 3 || (t.cat === 1 && t.ranks[0] >= 10);
}

export function staysFantasy(b: Board): boolean {
  if (isFoul(b)) return false;
  return evaluate(b.top).cat === 3 || evaluate(b.middle).cat >= 6 || evaluate(b.bottom).cat >= 7;
}

export type Score = { lines: number[]; scoop: number; royalties: [number[], number[]]; fouls: [boolean, boolean]; total: number };

/** Итог раздачи с точки зрения игрока A — как `ofc::score`. */
export function scoreBoards(a: Board, b: Board): Score {
  const fa = isFoul(a);
  const fb = isFoul(b);
  const ra = royalties(a);
  const rb = royalties(b);
  let lines: number[];
  if (fa && fb) lines = [0, 0, 0];
  else if (fa) lines = [-1, -1, -1];
  else if (fb) lines = [1, 1, 1];
  else lines = ROWS.map((r) => Math.sign(compare(evaluate(a[r]), evaluate(b[r]))));
  const won = lines[0] + lines[1] + lines[2];
  const scoop = won === 3 ? 3 : won === -3 ? -3 : 0;
  const total = won + scoop + ra[0] + ra[1] + ra[2] - rb[0] - rb[1] - rb[2];
  return { lines, scoop, royalties: [ra, rb], fouls: [fa, fb], total };
}

// ───────────────────────────── Ходы ─────────────────────────────

/** Все допустимые ходы: какие карты сбросить и в какой ряд положить остальные. */
export function candidateMoves(b: Board, hand: number[], discardCount: number): Move[] {
  const out: Move[] = [];
  const discardSets: number[][] = discardCount === 0 ? [[]] : combos(hand, discardCount);
  for (const discard of discardSets) {
    const keep = hand.filter((c) => !discard.includes(c));
    const free: Record<Row, number> = {
      top: CAPACITY.top - b.top.length,
      middle: CAPACITY.middle - b.middle.length,
      bottom: CAPACITY.bottom - b.bottom.length,
    };
    const assign: [number, Row][] = [];
    const rec = (i: number) => {
      if (i === keep.length) {
        out.push({ place: assign.slice(), discard });
        return;
      }
      for (const r of ROWS) {
        if (free[r] === 0) continue;
        free[r]--;
        assign.push([keep[i], r]);
        rec(i + 1);
        assign.pop();
        free[r]++;
      }
    };
    rec(0);
  }
  return out;
}

function combos<T>(xs: T[], k: number): T[][] {
  const out: T[][] = [];
  const cur: T[] = [];
  const rec = (start: number) => {
    if (cur.length === k) {
      out.push(cur.slice());
      return;
    }
    for (let i = start; i <= xs.length - (k - cur.length); i++) {
      cur.push(xs[i]);
      rec(i + 1);
      cur.pop();
    }
  };
  rec(0);
  return out;
}

// ───────────────────────────── Быстрая оценка позиции ─────────────────────────────

/** Ценность фэнтезиленда в очках: по опыту игры — около 8–12 очков за раздачу. */
const FANTASY_VALUE = 9;
/** Грубая вероятность собрать дро, когда не хватает k карт (с учётом сброса в «Ананасе»). */
const DRAW_P = [1, 0.35, 0.12, 0.04, 0.01, 0];

/** «Собранная» сила неполного ряда: пары и выше, иначе 0 (старшая карта в неполном ряду не опасна). */
function madeStrength(v: Value): number {
  return v.cat >= 1 ? v.cat + (v.ranks[0] ?? 0) / 13 : 0;
}

function rowEstimate(row: Row, cards: number[]): { made: number; ev: number; v: Value | null } {
  const n = cards.length;
  if (n === 0) return { made: 0, ev: 0, v: null };
  const free = CAPACITY[row] - n;
  const v = evaluate(cards, free > 0);
  const made = madeStrength(v);
  let ev = 0;
  if (free === 0) {
    ev += royalty(row, cards);
  } else if (row === "top") {
    if (v.cat === 1) ev += Math.max(0, v.ranks[0] - 3);
    if (v.cat === 3) ev += 10 + v.ranks[0];
  } else {
    const mid = row === "middle";
    if (v.cat === 3) ev += mid ? 2 : 0.5;
    if (v.cat === 7) ev += mid ? 20 : 10;
    if (v.cat === 0 && n >= 2) {
      const s0 = suit(cards[0]);
      if (cards.every((c) => suit(c) === s0)) ev += (mid ? 8 : 4) * DRAW_P[free];
      const rs = cards.map(rank);
      const lo = Math.min(...rs);
      const hi = Math.max(...rs);
      const wheel = rs.every((r) => r === 12 || r <= 3);
      if (hi - lo <= 4 || wheel) ev += (mid ? 4 : 2) * DRAW_P[free];
    }
  }
  return { made, ev, v };
}

/** Штраф за риск фола: нижний ряд (по силе) уже сильнее верхнего. */
function orderPenalty(
  lo: { made: number; v: Value | null },
  hi: { made: number; v: Value | null },
  loFull: boolean,
  hiFree: number,
): number {
  if (loFull && hiFree === 0 && lo.v && hi.v) return compare(lo.v, hi.v) > 0 ? 20 : 0;
  const gap = lo.made - hi.made;
  if (gap <= 0) return 0;
  return Math.min(20, 2.5 * gap * (6 - hiFree));
}

/** Эвристическая ценность частичной раскладки в очках. */
export function heuristic(b: Board, inFantasy = false): number {
  const t = rowEstimate("top", b.top);
  const m = rowEstimate("middle", b.middle);
  const bo = rowEstimate("bottom", b.bottom);
  let h = t.ev + m.ev + bo.ev;
  h += 0.25 * t.made + 0.35 * m.made + 0.35 * bo.made;
  // Пара дам и выше наверху — шанс на фэнтезиленд.
  if (!inFantasy && t.v && (t.v.cat === 3 || (t.v.cat === 1 && t.v.ranks[0] >= 10))) h += FANTASY_VALUE * 0.7;
  h -= orderPenalty(t, m, b.top.length === 3, 5 - b.middle.length);
  h -= orderPenalty(m, bo, b.middle.length === 5, 5 - b.bottom.length);
  return h;
}

/** Ход по быстрой оценке, без перебора будущего. */
export function greedyMove(b: Board, hand: number[], discardCount: number): Move {
  let best: Move | null = null;
  let bestH = -Infinity;
  for (const m of candidateMoves(b, hand, discardCount)) {
    const h = heuristic(applyMove(b, m));
    if (h > bestH) {
      bestH = h;
      best = m;
    }
  }
  return best as Move;
}

// ───────────────────────────── Фэнтезиленд: 14 карт сразу ─────────────────────────────

/** Лучшая раскладка 13 из 14 карт: перебор низа (лучшие кандидаты), середины и верха. */
export function arrangeFantasy(cards: number[], keepBottoms = 40): Move {
  const strength = (v: Value) => v.cat + (v.ranks[0] ?? 0) / 13;
  const bottoms = combos(cards, 5)
    .map((c) => ({ c, v: evaluate(c), key: royalty("bottom", c) + strength(evaluate(c)) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, keepBottoms);
  let best: { top: number[]; middle: number[]; bottom: number[]; discard: number } | null = null;
  let bestVal = -Infinity;
  for (const bo of bottoms) {
    const rest9 = cards.filter((c) => !bo.c.includes(c));
    for (const mid of combos(rest9, 5)) {
      const vm = evaluate(mid);
      if (compare(vm, bo.v) > 0) continue;
      const rest4 = rest9.filter((c) => !mid.includes(c));
      for (const top of combos(rest4, 3)) {
        const vt = evaluate(top);
        if (compare(vt, vm) > 0) continue;
        const board = { top, middle: mid, bottom: bo.c };
        const roy = royalty("top", top) + royalty("middle", mid) + royalty("bottom", bo.c);
        const stay = vt.cat === 3 || vm.cat >= 6 || bo.v.cat >= 7;
        const val = roy + (stay ? FANTASY_VALUE : 0) + 0.3 * (strength(vt) + strength(vm) + strength(bo.v));
        if (val > bestVal) {
          bestVal = val;
          best = { ...board, discard: rest4.find((c) => !top.includes(c)) as number };
        }
      }
    }
  }
  if (!best) {
    // Подстраховка (на практике не срабатывает): по силе карт снизу вверх.
    const sorted = cards.slice().sort((a, b) => rank(b) - rank(a));
    return {
      place: [
        ...sorted.slice(0, 5).map((c) => [c, "bottom"] as [number, Row]),
        ...sorted.slice(5, 10).map((c) => [c, "middle"] as [number, Row]),
        ...sorted.slice(10, 13).map((c) => [c, "top"] as [number, Row]),
      ],
      discard: [sorted[13]],
    };
  }
  const b = best;
  return {
    place: [
      ...b.top.map((c) => [c, "top"] as [number, Row]),
      ...b.middle.map((c) => [c, "middle"] as [number, Row]),
      ...b.bottom.map((c) => [c, "bottom"] as [number, Row]),
    ],
    discard: [b.discard],
  };
}

// ───────────────────────────── Монте-Карло ─────────────────────────────

/** Быстрый генератор случайных чисел (xorshift32) для симуляций. */
function rng(seed: number) {
  let x = seed >>> 0 || 0x9e3779b9;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

function shuffled(xs: number[], rand: () => number): number[] {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Доиграть раскладку до 13 карт быстрыми ходами, беря карты из колоды по порядку. */
function completeGreedy(b: Board, deck: number[], pos: { i: number }): Board {
  let board = b;
  while (placedCount(board) < 13) {
    const first = placedCount(board) === 0;
    const k = first ? 5 : 3;
    const hand = deck.slice(pos.i, pos.i + k);
    pos.i += k;
    board = applyMove(board, greedyMove(board, hand, first ? 0 : 1));
  }
  return board;
}

const SETTINGS: Record<Level, { budgetMs: number; keep: number; keepFirst: number; flKeep: number }> = {
  easy: { budgetMs: 0, keep: 0, keepFirst: 0, flKeep: 8 },
  medium: { budgetMs: 450, keep: 10, keepFirst: 6, flKeep: 25 },
  hard: { budgetMs: 1600, keep: 27, keepFirst: 14, flKeep: 60 },
};

export function chooseMove(inp: BotInput): Move {
  const cfg = SETTINGS[inp.level];
  const rand = rng(inp.seed ?? Math.floor(Math.random() * 2 ** 32));

  if (inp.hand.length === 14) return arrangeFantasy(inp.hand, cfg.flKeep);

  const all = candidateMoves(inp.me, inp.hand, inp.discardCount)
    .map((m) => ({ m, h: heuristic(applyMove(inp.me, m), inp.meFantasy) }))
    .sort((a, b) => b.h - a.h);

  if (inp.level === "easy") {
    // Новичок: обычно лучший по быстрой оценке ход, иногда второй-третий.
    const r = rand();
    const pick = r < 0.75 ? 0 : r < 0.95 ? 1 : 2;
    return all[Math.min(pick, all.length - 1)].m;
  }

  const first = placedCount(inp.me) === 0;
  let alive = all.slice(0, first ? cfg.keepFirst : cfg.keep).map((x) => ({ m: x.m, sum: 0, n: 0 }));
  if (alive.length === 1) return alive[0].m;

  const knownSet = new Set(inp.known);
  const pool: number[] = [];
  for (let c = 0; c < 52; c++) if (!knownSet.has(c)) pool.push(c);

  const budget = inp.budgetMs ?? cfg.budgetMs;
  const start = Date.now();
  let samples = 0;
  let nextCut = 8;
  while (Date.now() - start < budget && samples < 4000) {
    // Одна и та же колода для всех кандидатов — сравнение честнее и точнее.
    const deck = shuffled(pool, rand);
    const pos0 = { i: 0 };
    let oppBase: Board | null = null;
    if (inp.oppHidden && inp.oppFantasy) {
      const fl = arrangeFantasy(deck.slice(0, 14), 4);
      oppBase = applyMove(emptyBoard(), fl);
      pos0.i = 14;
    }
    for (const a of alive) {
      const pos = { i: pos0.i };
      const me = completeGreedy(applyMove(inp.me, a.m), deck, pos);
      const opp = oppBase ?? completeGreedy(inp.oppHidden ? emptyBoard() : inp.opp, deck, pos);
      let v = scoreBoards(me, opp).total;
      if (inp.meFantasy ? staysFantasy(me) : qualifiesFantasy(me)) v += FANTASY_VALUE;
      if (inp.oppFantasy ? staysFantasy(opp) : qualifiesFantasy(opp)) v -= FANTASY_VALUE;
      a.sum += v;
      a.n++;
    }
    samples++;
    if (samples === nextCut && alive.length > 2) {
      alive.sort((x, y) => y.sum / y.n - x.sum / x.n);
      alive = alive.slice(0, Math.max(2, Math.ceil(alive.length / 2)));
      nextCut *= 2;
    }
  }
  alive.sort((x, y) => y.sum / y.n - x.sum / x.n);
  return alive[0].m;
}
