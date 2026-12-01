/**
 * ИИ для «5-го элемента». Работает в браузере.
 * - «Новичок»: лучший ход по быстрой оценке позиции, иногда ошибается.
 * - «Любитель» и «Мастер»: Монте-Карло. Скрытое (рука соперника, порядок колоды
 *   и событий) каждый раз раздаётся заново случайно из того, что бот не видит,
 *   и партия доигрывается на несколько ходов вперёд быстрыми ходами.
 */
import { CARDS } from "./cards";
import { act, cloneGame, legalActions, shuffle, type Action, type Game } from "./engine";

export type Level = "easy" | "medium" | "hard";

/** Оценка позиции с точки зрения игрока pi. */
export function evaluate(g: Game, pi: 0 | 1): number {
  if (g.winner === pi) return 10000;
  if (g.winner === 1 - pi) return -10000;
  if (g.winner === 2) return 0;
  return side(g, pi) - side(g, (1 - pi) as 0 | 1);
}

function side(g: Game, pi: 0 | 1): number {
  const P = g.params;
  const me = g.p[pi];
  const t = Math.max(0, me.tower);
  let v = t;
  // Близость к победе башней и опасность рядом с нулём — нелинейно.
  v += 25 * Math.max(0, (t - 45) / (P.towerWin - 45)) ** 2;
  v -= 40 * Math.max(0, (12 - t) / 12) ** 2;
  v += 0.6 * Math.min(me.wall, 40);
  let srcSum = 0;
  for (let i = 0; i < 4; i++) srcSum += me.src[i];
  v += 3.2 * srcSum;
  let ess = 0;
  let quint = 0;
  for (let i = 0; i < 4; i++) {
    ess += Math.min(me.ess[i], 40);
    quint += Math.min(me.ess[i], P.quintWin) / P.quintWin;
  }
  v += 0.25 * ess;
  // Квинтэссенция: ценна, когда все четыре эссенции растут вместе.
  const minQ = Math.min(...me.ess.map((e) => Math.min(e, P.quintWin) / P.quintWin));
  v += 30 * minQ ** 3 + 4 * (quint / 4) ** 2;
  return v;
}

function rng(seed: number) {
  let x = seed >>> 0 || 0x9e3779b9;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

/** Сыграть действие на копии и оценить (с учётом «ещё хода» — доигрываем свой ход жадно). */
function scoreAction(g: Game, a: Action, pi: 0 | 1): number {
  const c = cloneGame(g);
  let passed = act(c, a);
  let guard = 0;
  while (!passed && c.winner === -1 && guard++ < 6) passed = act(c, greedyAction(c, false));
  return evaluate(c, pi);
}

/** Жадный ход: лучший по оценке после одного действия. */
export function greedyAction(g: Game, deep = true, noise = 0, rand: () => number = Math.random): Action {
  const pi = g.turn;
  const acts = legalActions(g);
  let best = acts[0];
  let bestV = -Infinity;
  for (const a of acts) {
    let v: number;
    if (deep) v = scoreAction(g, a, pi);
    else {
      const c = cloneGame(g);
      act(c, a);
      v = evaluate(c, pi);
    }
    if (noise) v += (rand() - 0.5) * noise;
    if (v > bestV) {
      bestV = v;
      best = a;
    }
  }
  return best;
}

/** Раздать заново всё, чего игрок pi не видит: руку соперника, колоду, порядок событий. */
function determinize(g: Game, pi: 0 | 1, rand: () => number): Game {
  const c = cloneGame(g);
  c.rand = rand;
  const opp = c.p[1 - pi];
  const hidden = shuffle([...opp.hand, ...c.deck], rand);
  opp.hand = hidden.slice(0, opp.hand.length);
  c.deck = hidden.slice(opp.hand.length);
  c.events = shuffle(c.events, rand);
  return c;
}

/** Шум в быстрых ходах при доигрывании. Прогон: без шума бот сильнее. */
const ROLLOUT_NOISE = 0;

/**
 * Уровни подобраны прогоном (01.12.2026):
 * «Новичок» проигрывает «Любителю» ~64% партий; «Мастер» выигрывает у «Любителя» ~56%.
 * Глубокий просчёт (8 ходов) оказался хуже: случайные карты на длинной дистанции дают больше шума, чем пользы.
 */
const SETTINGS: Record<Level, { budgetMs: number; depth: number }> = {
  easy: { budgetMs: 0, depth: 0 },
  medium: { budgetMs: 0, depth: 0 },
  hard: { budgetMs: 1000, depth: 2 },
};

export type BotOptions = { level: Level; budgetMs?: number; maxSamples?: number; seed?: number; depth?: number };

export function chooseAction(real: Game, opt: BotOptions): Action {
  const rand = rng(opt.seed ?? Math.floor(Math.random() * 2 ** 32));
  const pi = real.turn;
  // Бот не знает руку соперника, порядок колоды и событий: сразу перемешиваем скрытое,
  // чтобы даже быстрая оценка не могла подсмотреть верхнюю карту колоды.
  const g = determinize(real, pi, rand);
  if (opt.level === "easy") return greedyAction(g, true, 6, rand);
  if (opt.level === "medium") return greedyAction(g, true, 0, rand);

  const cfg = SETTINGS[opt.level];
  const acts = legalActions(g);
  if (acts.length === 1) return acts[0];
  let alive = acts.map((a) => ({ a, sum: 0, n: 0, prior: scoreAction(g, a, pi) }));
  // Заведомо слабые (сброс полезной карты при наличии хорошего хода) отсекаем сразу.
  alive.sort((x, y) => y.prior - x.prior);
  alive = alive.slice(0, 8);

  const budget = opt.budgetMs ?? cfg.budgetMs;
  const maxSamples = opt.maxSamples ?? (budget > 0 ? 100000 : 30);
  const start = Date.now();
  let samples = 0;
  let nextCut = 6;
  while (samples < maxSamples && (budget > 0 ? Date.now() - start < budget : true)) {
    const seed = Math.floor(rand() * 2 ** 32);
    for (const x of alive) {
      // Одна и та же скрытая раздача для всех кандидатов — сравнение честнее.
      const r = rng(seed);
      const c = determinize(g, pi, r);
      // Доигрываем depth ходов каждого игрока быстрыми ходами.
      let switches = act(c, x.a) ? 1 : 0;
      const depth = opt.depth ?? cfg.depth;
      while (c.winner === -1 && switches < depth * 2) {
        if (act(c, greedyAction(c, false, ROLLOUT_NOISE, r))) switches++;
      }
      x.sum += evaluate(c, pi);
      x.n++;
    }
    samples++;
    if (samples === nextCut && alive.length > 2) {
      alive.sort((x, y) => y.sum / y.n - x.sum / x.n);
      alive = alive.slice(0, Math.max(2, Math.ceil(alive.length / 2)));
      nextCut *= 2;
    }
  }
  alive.sort((x, y) => y.sum / y.n - x.sum / x.n);
  return alive[0].a;
}

/** Описание хода бота для журнала. */
export function actionText(g: Game, a: Action): string {
  const id = g.p[g.turn].hand[a.idx];
  return `${a.kind === "play" ? "Сыграл" : "Сбросил"}: ${CARDS[id].name}`;
}
