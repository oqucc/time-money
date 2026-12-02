/**
 * ИИ для «5-го элемента» v2. Работает в браузере.
 * - «Новичок» — жадный с шумом; «Любитель» — жадный: лучшее действие на сейчас.
 * - «Мастер» — Монте-Карло: всё скрытое (рука и колода соперника, порядок своей колоды,
 *   рынка и событий, кроме видимого следующего) раздаётся заново, ход доигрывается быстрой политикой.
 */
import { CARDS, TIME, type Card } from "./cards";
import { act, allCards, buyCost, canBuy, cloneGame, legalActions, shuffle, type Action, type Game, type Player } from "./engine";

export type Level = "easy" | "medium" | "hard";

/** Ценность карты в колоде: покупная цена (карты Времени стоят по N каждой стихии). Стартовые — 1. */
export function cardValue(c: Card): number {
  if (c.starter) return 1;
  return c.el === TIME ? c.cost * 3 : c.cost;
}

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
  v += 25 * Math.max(0, (t - (P.towerWin - 8)) / 8) ** 2;
  v -= 40 * Math.max(0, (12 - t) / 12) ** 2;
  v += 0.6 * Math.min(me.wall, 40);
  let src = 0;
  for (let i = 0; i < 4; i++) src += me.src[i];
  v += 3 * src;
  let ess = 0;
  for (let i = 0; i < 4; i++) ess += Math.min(me.ess[i], 30);
  v += 0.3 * ess;
  const minQ = Math.min(...me.ess.map((e) => Math.min(e, P.quintWin) / P.quintWin));
  v += 30 * minQ ** 3;
  // Качество колоды: средняя ценность карты × вес.
  const cards = allCards(me);
  let sum = 0;
  for (const id of cards) sum += cardValue(CARDS[id]);
  v += 7 * (sum / Math.max(1, cards.length));
  if (me.skip) v -= 8;
  if (me.frozen) v -= src;
  v -= 2.5 * me.debt;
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

/** Жадное действие: лучшее по оценке сразу после него. */
export function greedyAction(g: Game, noise = 0, rand: () => number = Math.random): Action {
  const pi = g.turn;
  const acts = legalActions(g);
  let best = acts[0];
  let bestV = -Infinity;
  for (const a of acts) {
    // Конец хода оцениваем по позиции до доходов соперника — иначе сравнение с другими действиями нечестное.
    let v: number;
    if (a.kind === "end") v = evaluate(g, pi) + 0.01;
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

// ───────────── Быстрая политика для доигрывания (без копирования состояния) ─────────────

function quickPlayValue(c: Card): number {
  let v = 0;
  for (const op of c.ops) {
    switch (op.k) {
      case "dmg":
      case "direct":
        v += op.n * (op.k === "direct" ? 1.3 : 1);
        break;
      case "wallDmg":
        v += op.n * 0.5;
        break;
      case "tower":
        v += op.n;
        break;
      case "wall":
        v += op.n * 0.6;
        break;
      case "action":
      case "draw":
        v += 50; // играть первыми — они дают ещё ход или карты
        break;
      default:
        v += 4;
    }
  }
  return v;
}

function fastTurn(g: Game) {
  const pi = g.turn;
  const me: Player = g.p[pi];
  let guard = 0;
  while (g.winner === -1 && me.actions > 0 && me.hand.length && guard++ < 20) {
    let bi = 0;
    for (let i = 1; i < me.hand.length; i++) if (quickPlayValue(CARDS[me.hand[i]]) > quickPlayValue(CARDS[me.hand[bi]])) bi = i;
    if (act(g, { kind: "play", idx: bi })) return;
  }
  guard = 0;
  while (g.winner === -1 && guard++ < 6) {
    let bi = -1;
    let bv = 0;
    g.market.forEach((id, i) => {
      if (id < 0 || !canBuy(g, pi, CARDS[id])) return;
      const v = cardValue(CARDS[id]) - (CARDS[id].el === TIME ? 0 : 0.01 * buyCost(g, CARDS[id]));
      if (v > bv) {
        bv = v;
        bi = i;
      }
    });
    if (bi < 0 || bv < 2) break;
    act(g, { kind: "buy", idx: bi });
  }
  if (g.winner === -1) act(g, { kind: "end" });
}

/** Раздать заново всё, чего игрок pi не видит. Следующее событие видно всем — его не трогаем. */
function determinize(g: Game, pi: 0 | 1, rand: () => number): Game {
  const c = cloneGame(g);
  c.rand = rand;
  const opp = c.p[1 - pi];
  const hidden = shuffle([...opp.hand, ...opp.draw], rand);
  opp.hand = hidden.slice(0, opp.hand.length);
  opp.draw = hidden.slice(opp.hand.length);
  c.p[pi].draw = shuffle(c.p[pi].draw, rand);
  c.marketDeck = shuffle(c.marketDeck, rand);
  if (c.events.length > 1) {
    const top = c.events[c.events.length - 1];
    c.events = [...shuffle(c.events.slice(0, -1), rand), top];
  }
  return c;
}

export type BotOptions = { level: Level; budgetMs?: number; maxSamples?: number; seed?: number; depth?: number; width?: number };

/** Оценки кандидатов Монте-Карло (для прогона: насколько ход очевиден). */
export function mcScores(real: Game, opt: BotOptions): { a: Action; v: number }[] {
  const rand = rng(opt.seed ?? Math.floor(Math.random() * 2 ** 32));
  const pi = real.turn;
  const g = determinize(real, pi, rand);
  const acts = legalActions(g);
  if (acts.length === 1) return [{ a: acts[0], v: 0 }];
  let alive = acts.map((a) => {
    if (a.kind === "end") return { a, sum: 0, n: 0, prior: evaluate(g, pi) };
    const c = cloneGame(g);
    act(c, a);
    return { a, sum: 0, n: 0, prior: evaluate(c, pi) };
  });
  alive.sort((x, y) => y.prior - x.prior);
  alive = alive.slice(0, opt.width ?? 8);
  const budget = opt.budgetMs ?? 0;
  const maxSamples = opt.maxSamples ?? (budget > 0 ? 100000 : 40);
  const depth = opt.depth ?? 2;
  const start = Date.now();
  let samples = 0;
  let nextCut = 8;
  while (samples < maxSamples && (budget > 0 ? Date.now() - start < budget : true)) {
    const seed = Math.floor(rand() * 2 ** 32);
    for (const x of alive) {
      const r = rng(seed);
      const c = determinize(g, pi, r);
      let switches = act(c, x.a) ? 1 : 0;
      let guard = 0;
      while (c.winner === -1 && switches < depth * 2 && guard++ < 40) {
        const before = c.turnNo;
        fastTurn(c);
        if (c.turnNo !== before || c.winner !== -1) switches++;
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
  return alive.map((x) => ({ a: x.a, v: x.sum / Math.max(1, x.n) })).sort((x, y) => y.v - x.v);
}

export function chooseAction(real: Game, opt: BotOptions): Action {
  const rand = rng(opt.seed ?? Math.floor(Math.random() * 2 ** 32));
  const g = determinize(real, real.turn, rand);
  if (opt.level === "easy") return greedyAction(g, 8, rand);
  if (opt.level === "medium") return greedyAction(g, 0, rand);
  return mcScores(real, { budgetMs: 700, ...opt })[0].a;
}

export function actionText(g: Game, a: Action): string {
  const me = g.p[g.turn];
  switch (a.kind) {
    case "play":
      return `Сыграл: ${CARDS[me.hand[a.idx]].name}`;
    case "burn":
      return `Сжёг: ${CARDS[me.hand[a.idx]].name}`;
    case "buy":
      return `Купил: ${CARDS[g.market[a.idx]].name}`;
    case "loan":
      return "Занял время";
    case "hasten":
      return "Ускорил событие";
    case "end":
      return "Закончил ход";
  }
}
