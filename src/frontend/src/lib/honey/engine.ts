/**
 * «Медовый бой» — дуэль «три в ряд» на одном поле 7×7. Игроки ходят по очереди.
 * Ход — поменять местами две соседние фишки так, чтобы сложился ряд из трёх и больше.
 * Собранные фишки работают на того, кто ходил (и при каскадах тоже).
 *
 * Фишки: мёд — урон; шишка — ломает щит (по 2), без щита — урон 1; соты — щит; цветок — здоровье; пчела — заряд роя.
 * Ряд из 4 или уголок (Г/Т) — бомба (взрыв 3×3); ряд из 5 — улей (меняется с любой фишкой и снимает весь её цвет).
 * Собрал особую фишку первым ходом волны — ещё один ход (раз за ход).
 * Чистые функции, без DOM; случайность — переданная функция (на канистре это будет raw_rand).
 */

export const W = 7;
export const N = W * W;
export const COLORS = 5;
/** 0 мёд, 1 шишка, 2 соты, 3 цветок, 4 пчела. */
export const HONEY = 0,
  CONE = 1,
  COMB = 2,
  FLOWER = 3,
  BEE = 4;
export const BOMB = 5; // 5..9 — бомба цвета (t − 5)
export const HIVE = 10;
export const EMPTY = -1;

export const TILE_NAME = ["Мёд", "Шишка", "Соты", "Цветок", "Пчела"];
export const TILE_TEXT = [
  "Урон по сопернику (сначала по щиту)",
  "Ломает щит по 2; без щита — урон 1",
  "Щит +1",
  "Здоровье +1",
  "Заряд роя +1",
];

export type Params = {
  hp: number;
  maxHp: number;
  maxShield: number;
  swarmAt: number; // заряд для роя
  swarmDmg: number; // урон роя в обход щита
  turns: number; // ходов у каждого
  secondShield: number; // щит второго игрока на старте
  extraTurn: boolean;
  /** Сколько следующих фишек над каждым столбцом видно обоим (случайность до решения). */
  preview: number;
  /** Доля силы фишек, снятых каскадом (не самим ходом). */
  cascade: number;
};

export const DEFAULT_PARAMS: Params = {
  hp: 50,
  maxHp: 50,
  maxShield: 12,
  swarmAt: 8,
  swarmDmg: 6,
  turns: 15,
  secondShield: 7,
  extraTurn: true,
  preview: 3,
  cascade: 0.5,
};

export type Bear = { hp: number; shield: number; charge: number };

export type Gain = { tiles: number[]; cascade: number; dmg: number; shieldBroken: number; heal: number; shield: number; swarms: number; specials: number };

export type Game = {
  params: Params;
  board: number[];
  p: [Bear, Bear];
  turn: 0 | 1;
  /** Сколько ходов сделал каждый (дополнительный ход не считается). */
  made: [number, number];
  extraUsed: boolean;
  winner: -1 | 0 | 1 | 2;
  last: { a: number; b: number; gain: Gain; extra: boolean; by: 0 | 1 } | null;
  shuffles: number;
  /** Очередь фишек над каждым столбцом: [0] упадёт первой. Видны первые params.preview. */
  queue: number[][];
  rand: () => number;
};

export const colorOf = (t: number) => (t < 0 ? -1 : t < BOMB ? t : t < HIVE ? t - BOMB : -2);
const rc = (i: number) => [Math.floor(i / W), i % W];
export const adjacent = (a: number, b: number) => {
  const [r1, c1] = rc(a);
  const [r2, c2] = rc(b);
  return Math.abs(r1 - r2) + Math.abs(c1 - c2) === 1;
};

function randTile(rand: () => number) {
  return Math.floor(rand() * COLORS);
}

/** Поле без готовых рядов и с хотя бы одним ходом. */
export function freshBoard(rand: () => number): number[] {
  for (;;) {
    const b = new Array(N).fill(EMPTY);
    for (let i = 0; i < N; i++) {
      const [r, c] = rc(i);
      let t: number;
      do t = randTile(rand);
      while ((c >= 2 && b[i - 1] === t && b[i - 2] === t) || (r >= 2 && b[i - W] === t && b[i - 2 * W] === t));
      b[i] = t;
    }
    if (legalMoves(b).length > 0) return b;
  }
}

export function newGame(rand: () => number, params: Params = DEFAULT_PARAMS): Game {
  return {
    params,
    board: freshBoard(rand),
    p: [
      { hp: params.hp, shield: 0, charge: 0 },
      { hp: params.hp, shield: params.secondShield, charge: 0 },
    ],
    turn: 0,
    made: [0, 0],
    extraUsed: false,
    winner: -1,
    last: null,
    shuffles: 0,
    queue: Array.from({ length: W }, () => Array.from({ length: W }, () => randTile(rand))),
    rand,
  };
}

export function cloneGame(g: Game): Game {
  return { ...g, board: g.board.slice(), p: [{ ...g.p[0] }, { ...g.p[1] }], made: [g.made[0], g.made[1]], queue: g.queue.map((q) => q.slice()) };
}

// ───────────────────────────── Ряды ─────────────────────────────

type Run = { cells: number[]; color: number; dir: "h" | "v" };

function findRuns(b: number[]): Run[] {
  const runs: Run[] = [];
  for (let r = 0; r < W; r++) {
    let c = 0;
    while (c < W) {
      const col = colorOf(b[r * W + c]);
      let e = c + 1;
      while (col >= 0 && e < W && colorOf(b[r * W + e]) === col) e++;
      if (col >= 0 && e - c >= 3) runs.push({ cells: Array.from({ length: e - c }, (_, k) => r * W + c + k), color: col, dir: "h" });
      c = e;
    }
  }
  for (let c = 0; c < W; c++) {
    let r = 0;
    while (r < W) {
      const col = colorOf(b[r * W + c]);
      let e = r + 1;
      while (col >= 0 && e < W && colorOf(b[e * W + c]) === col) e++;
      if (col >= 0 && e - r >= 3) runs.push({ cells: Array.from({ length: e - r }, (_, k) => (r + k) * W + c), color: col, dir: "v" });
      r = e;
    }
  }
  return runs;
}

/** Есть ли ряд, проходящий через клетку i (быстрая проверка хода). */
function makesRunAt(b: number[], i: number): boolean {
  const col = colorOf(b[i]);
  if (col < 0) return false;
  const [r, c] = rc(i);
  let h = 1;
  for (let k = c - 1; k >= 0 && colorOf(b[r * W + k]) === col; k--) h++;
  for (let k = c + 1; k < W && colorOf(b[r * W + k]) === col; k++) h++;
  if (h >= 3) return true;
  let v = 1;
  for (let k = r - 1; k >= 0 && colorOf(b[k * W + c]) === col; k--) v++;
  for (let k = r + 1; k < W && colorOf(b[k * W + c]) === col; k++) v++;
  return v >= 3;
}

export type Move = { a: number; b: number };

export function isLegal(b: number[], a: number, c: number): boolean {
  if (!adjacent(a, c) || b[a] < 0 || b[c] < 0) return false;
  if (b[a] === HIVE || b[c] === HIVE) return true;
  const x = b.slice();
  [x[a], x[c]] = [x[c], x[a]];
  return makesRunAt(x, a) || makesRunAt(x, c);
}

export function legalMoves(b: number[]): Move[] {
  const out: Move[] = [];
  for (let i = 0; i < N; i++) {
    const [r, c] = rc(i);
    if (c + 1 < W && isLegal(b, i, i + 1)) out.push({ a: i, b: i + 1 });
    if (r + 1 < W && isLegal(b, i, i + W)) out.push({ a: i, b: i + W });
  }
  return out;
}

// ───────────────────────────── Разрешение хода ─────────────────────────────

/** Снять отмеченные клетки (бомбы взрываются цепочкой), посчитать снятые фишки по цветам. */
function clearCells(b: number[], marked: Set<number>, count: number[]) {
  const queue = [...marked];
  const done = new Set<number>();
  while (queue.length) {
    const i = queue.pop() as number;
    if (done.has(i) || b[i] === EMPTY) continue;
    done.add(i);
    const t = b[i];
    const col = colorOf(t);
    if (col >= 0) count[col]++;
    b[i] = EMPTY;
    if (t >= BOMB && t < HIVE) {
      const [r, c] = rc(i);
      for (let dr = -1; dr <= 1; dr++)
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr,
            cc = c + dc;
          if (rr >= 0 && rr < W && cc >= 0 && cc < W) queue.push(rr * W + cc);
        }
    }
  }
}

function gravity(b: number[], g: Game) {
  for (let c = 0; c < W; c++) {
    let write = W - 1;
    for (let r = W - 1; r >= 0; r--) {
      const t = b[r * W + c];
      if (t !== EMPTY) {
        b[write * W + c] = t;
        if (write !== r) b[r * W + c] = EMPTY;
        write--;
      }
    }
    const q = g.queue[c];
    for (let r = write; r >= 0; r--) {
      b[r * W + c] = q.shift() ?? randTile(g.rand);
      while (q.length < W) q.push(randTile(g.rand));
    }
  }
}

/** Одна волна: ряды → особые фишки → снятие. Возвращает число созданных особых фишек или −1, если рядов нет. */
function wave(b: number[], count: number[], prefer: number[]): number {
  const runs = findRuns(b);
  if (!runs.length) return -1;
  const marked = new Set<number>();
  for (const run of runs) for (const i of run.cells) marked.add(i);
  // Клетки на пересечении горизонтального и вертикального ряда — уголок (Г/Т).
  const inH = new Set<number>(),
    inV = new Set<number>();
  for (const run of runs) for (const i of run.cells) (run.dir === "h" ? inH : inV).add(i);
  const create = new Map<number, number>();
  for (const run of runs) {
    if (run.cells.length < 4) continue;
    const at = run.cells.find((i) => prefer.includes(i)) ?? run.cells[Math.floor(run.cells.length / 2)];
    create.set(at, run.cells.length >= 5 ? HIVE : BOMB + run.color);
  }
  for (const i of inH)
    if (inV.has(i) && !create.has(i)) {
      create.set(i, BOMB + colorOf(b[i]));
    }
  for (const i of create.keys()) marked.delete(i);
  // Существующие особые фишки в отмеченных клетках снимаются (бомба взрывается).
  const before = create.size;
  for (const [i, t] of create) {
    const col = colorOf(b[i]);
    if (col >= 0) count[col]++; // фишка, ставшая особой, тоже засчитывается
    b[i] = t;
  }
  clearCells(b, marked, count);
  return before;
}

function applyGain(g: Game, me: Bear, opp: Bear, count: number[], gain: Gain) {
  const P = g.params;
  const heal = Math.min(count[FLOWER], P.maxHp - me.hp);
  me.hp += heal;
  gain.heal += heal;
  const sh = Math.min(count[COMB], P.maxShield - me.shield);
  me.shield += sh;
  gain.shield += sh;
  for (let k = 0; k < count[CONE]; k++) {
    if (opp.shield > 0) {
      const d = Math.min(2, opp.shield);
      opp.shield -= d;
      gain.shieldBroken += d;
    } else {
      opp.hp -= 1;
      gain.dmg += 1;
    }
  }
  for (let k = 0; k < count[HONEY]; k++) {
    if (opp.shield > 0) {
      opp.shield--;
      gain.shieldBroken++;
    } else {
      opp.hp--;
      gain.dmg++;
    }
  }
  me.charge += count[BEE];
  while (me.charge >= P.swarmAt) {
    me.charge -= P.swarmAt;
    opp.hp -= P.swarmDmg;
    gain.dmg += P.swarmDmg;
    gain.swarms++;
  }
}

/** Сделать ход текущего игрока. Бросает ошибку, если ход недопустим. */
export function play(g: Game, mv: Move): Gain {
  if (g.winner !== -1) throw new Error("Партия окончена");
  const b = g.board;
  if (!isLegal(b, mv.a, mv.b)) throw new Error("Такой ход не складывает ряд");
  const pi = g.turn;
  const me = g.p[pi];
  const opp = g.p[1 - pi];
  const count = [0, 0, 0, 0, 0];
  const gain: Gain = { tiles: count, cascade: 0, dmg: 0, shieldBroken: 0, heal: 0, shield: 0, swarms: 0, specials: 0 };

  let specials = 0;
  const ta = b[mv.a],
    tb = b[mv.b];
  if (ta === HIVE || tb === HIVE) {
    // Улей: снять весь цвет второй фишки (улей с ульем — всё поле).
    const other = ta === HIVE ? tb : ta;
    const col = colorOf(other);
    const marked = new Set<number>([mv.a, mv.b]);
    for (let i = 0; i < N; i++) if (other === HIVE || colorOf(b[i]) === col) marked.add(i);
    clearCells(b, marked, count);
    gravity(b, g);
  } else {
    [b[mv.a], b[mv.b]] = [b[mv.b], b[mv.a]];
    specials = wave(b, count, [mv.a, mv.b]);
    gravity(b, g);
  }
  // Каскады: считаются отдельно, с долей params.cascade.
  const casc = [0, 0, 0, 0, 0];
  for (let guard = 0; guard < 50; guard++) {
    if (wave(b, casc, []) < 0) break;
    gravity(b, g);
  }
  gain.cascade = casc.reduce((a, x) => a + x, 0);
  for (let k = 0; k < COLORS; k++) count[k] += Math.round(casc[k] * g.params.cascade);
  gain.specials = Math.max(0, specials);
  applyGain(g, me, opp, count, gain);

  const extra = g.params.extraTurn && specials > 0 && !g.extraUsed;
  g.last = { a: mv.a, b: mv.b, gain, extra, by: pi };
  // Нет ходов — перемешать.
  if (legalMoves(b).length === 0) {
    const nb = freshBoard(g.rand);
    for (let i = 0; i < N; i++) b[i] = nb[i];
    g.shuffles++;
  }
  if (opp.hp <= 0 || me.hp <= 0) {
    g.winner = opp.hp <= 0 && me.hp <= 0 ? pi : opp.hp <= 0 ? pi : ((1 - pi) as 0 | 1);
    return gain;
  }
  if (extra) {
    g.extraUsed = true;
    return gain;
  }
  g.extraUsed = false;
  g.made[pi]++;
  if (g.made[0] >= g.params.turns && g.made[1] >= g.params.turns) {
    const [a, c] = [g.p[0].hp, g.p[1].hp];
    g.winner = a > c ? 0 : c > a ? 1 : 2;
    return gain;
  }
  g.turn = (1 - pi) as 0 | 1;
  return gain;
}
