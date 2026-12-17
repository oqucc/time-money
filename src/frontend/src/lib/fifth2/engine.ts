/**
 * «5-й элемент» v2 — правила. Чистые функции над состоянием, без DOM.
 *
 * Ход: доход → действия (по умолчанию 2: сыграть карту или сжечь карту из руки)
 * и покупки на рынке за эссенцию в любом порядке → конец хода (рука и сыгранное в сброс, набрать 5).
 * Реакции: атака оставляет на башне соперника след своей стихии; атака другой стихии по следу вызывает реакцию.
 * Время: следующее событие видно заранее; можно занять действие у следующего хода или ускорить событие.
 */
import { CARDS, EVENTS, MARKET_POOL, REACTIONS, STARTER, TIME, reactionOf, type Base, type Card, type El, type Op } from "./cards";

export type Params = {
  towerStart: number;
  wallStart: number;
  earthWallStart: number;
  essStart: number;
  /** Второму игроку — эссенция стихии своей башни сверх стартовой. */
  secondBonus: number;
  towerWin: number;
  quintWin: number;
  hand: number;
  actions: number;
  marketSize: number;
  starter: { strike: number; brick: number; sprout: number };
  mult: number[][];
  fireBonus: number;
  waterBonus: number;
  airBonus: number;
  earthBonus: number;
  eraDiscount: number;
  waterRegen: number;
  /** Событие каждые N ходов (ходов обоих игроков). */
  eventEvery: number;
  /** Сколько ходов держится след стихии (ходов обоих игроков, считая ход удара). */
  markTurns: number;
  /** Цена «ускорить событие»: столько эссенции каждой стихии. */
  hastenCost: number;
  minDeck: number;
  /** Действий у первого игрока в самый первый ход (компенсация первого хода). */
  firstTurnActions: number;
  /** Башня воздуха набирает на столько карт больше. */
  airHand: number;
  maxTurns: number;
  /** Включатели механик — чтобы прогон мерил вклад каждой. */
  reactions: boolean;
  loan: boolean;
  hasten: boolean;
  burn: boolean;
};

export const DEFAULT_PARAMS: Params = {
  towerStart: 25,
  wallStart: 8,
  earthWallStart: 10,
  essStart: 3,
  secondBonus: 2,
  towerWin: 65,
  quintWin: 25,
  hand: 5,
  actions: 2,
  marketSize: 6,
  starter: { strike: 5, brick: 3, sprout: 2 },
  mult: [
    [75, 150, 100, 100],
    [150, 75, 100, 125],
    [100, 100, 75, 75],
    [100, 100, 150, 75],
    [100, 100, 100, 100],
  ],
  fireBonus: 1,
  waterBonus: 2,
  airBonus: 1,
  earthBonus: 1,
  eraDiscount: 2,
  waterRegen: 0,
  eventEvery: 4,
  markTurns: 3,
  hastenCost: 1,
  minDeck: 7,
  firstTurnActions: 1,
  airHand: 1,
  maxTurns: 80,
  reactions: true,
  loan: true,
  hasten: true,
  burn: true,
};

export type Player = {
  el: Base;
  tower: number;
  wall: number;
  ess: number[];
  src: number[];
  draw: number[]; // колода добора, берём с конца
  hand: number[];
  played: number[];
  discard: number[];
  actions: number;
  /** Долг времени: столько действий будет меньше в следующий ход. */
  debt: number;
  frozen: boolean;
  skip: boolean;
  /** След стихии на башне этого игрока и номер хода, до которого он держится. */
  mark: Base | null;
  markUntil: number;
  takenTower: number;
  takenWall: number;
  burned: number;
};

export type WinBy = "destroy" | "tower" | "quint" | "limit";

export type LogEntry =
  | { t: "play"; p: 0 | 1; card: number }
  | { t: "buy"; p: 0 | 1; card: number }
  | { t: "burn"; p: 0 | 1; card: number }
  | { t: "loan"; p: 0 | 1 }
  | { t: "hasten"; p: 0 | 1 }
  | { t: "reaction"; p: 0 | 1; r: number }
  | { t: "event"; ev: number }
  | { t: "end"; p: 0 | 1 }
  | { t: "skip"; p: 0 | 1 };

export type Game = {
  params: Params;
  p: [Player, Player];
  turn: 0 | 1;
  /** Номер хода (растёт с каждым ходом любого игрока). */
  turnNo: number;
  market: number[]; // -1 — пусто
  marketDeck: number[];
  events: number[]; // берём с конца; последний — следующее событие (видно всем)
  era: Base | null;
  toEvent: number;
  loaned: boolean;
  hastened: boolean;
  /** Карты, сыгранные в этом ходу (для «Эха»). */
  playedThisTurn: number[];
  winner: -1 | 0 | 1 | 2;
  winBy: WinBy | null;
  log: LogEntry[];
  rand: () => number;
};

export function shuffle<T>(xs: T[], rand: () => number): T[] {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function newGame(els: [Base, Base], rand: () => number, params: Params = DEFAULT_PARAMS, first: 0 | 1 = 0): Game {
  const mk = (el: Base, second: boolean): Player => {
    const s = STARTER[el];
    const deck = [
      ...Array(params.starter.strike).fill(s.strike),
      ...Array(params.starter.brick).fill(s.brick),
      ...Array(params.starter.sprout).fill(s.sprout),
    ];
    return {
      el,
      tower: params.towerStart,
      wall: el === 3 ? params.earthWallStart : params.wallStart,
      ess: [0, 1, 2, 3].map((i) => params.essStart + (second && i === el ? params.secondBonus : 0)),
      src: [0, 1, 2, 3].map((i) => (i === el ? 2 : 1)),
      draw: shuffle(deck, rand),
      hand: [],
      played: [],
      discard: [],
      actions: 0,
      debt: 0,
      frozen: false,
      skip: false,
      mark: null,
      markUntil: -1,
      takenTower: 0,
      takenWall: 0,
      burned: 0,
    };
  };
  const g: Game = {
    params,
    p: [mk(els[0], first === 1), mk(els[1], first === 0)],
    turn: first,
    turnNo: 0,
    market: [],
    marketDeck: shuffle(MARKET_POOL, rand),
    events: shuffle(
      EVENTS.map((e) => e.id),
      rand,
    ),
    era: null,
    toEvent: params.eventEvery,
    loaned: false,
    hastened: false,
    playedThisTurn: [],
    winner: -1,
    winBy: null,
    log: [],
    rand,
  };
  for (let i = 0; i < params.marketSize; i++) g.market.push(g.marketDeck.pop() ?? -1);
  for (const p of g.p) drawN(g, p, params.hand + (p.el === 2 ? params.airHand : 0));
  startTurn(g);
  return g;
}

export function cloneGame(g: Game): Game {
  const cp = (p: Player): Player => ({
    ...p,
    ess: p.ess.slice(),
    src: p.src.slice(),
    draw: p.draw.slice(),
    hand: p.hand.slice(),
    played: p.played.slice(),
    discard: p.discard.slice(),
  });
  return {
    ...g,
    p: [cp(g.p[0]), cp(g.p[1])],
    market: g.market.slice(),
    marketDeck: g.marketDeck.slice(),
    events: g.events.slice(),
    playedThisTurn: g.playedThisTurn.slice(),
    log: g.log.slice(-60),
  };
}

function drawN(g: Game, p: Player, n: number) {
  for (let i = 0; i < n; i++) {
    if (p.draw.length === 0) {
      if (p.discard.length === 0) return;
      p.draw = shuffle(p.discard, g.rand);
      p.discard = [];
    }
    p.hand.push(p.draw.pop() as number);
  }
}

export const deckSize = (p: Player) => p.draw.length + p.hand.length + p.played.length + p.discard.length;
export const allCards = (p: Player) => [...p.draw, ...p.hand, ...p.played, ...p.discard];
export const nextEvent = (g: Game) => (g.events.length ? EVENTS[g.events[g.events.length - 1]] : null);

// ───────────────────────────── Цена ─────────────────────────────

export function buyCost(g: Game, card: Card): number {
  if (card.el !== TIME && g.era === card.el) return Math.max(1, card.cost - g.params.eraDiscount);
  return card.cost;
}

export function canBuy(g: Game, pi: 0 | 1, card: Card): boolean {
  const c = buyCost(g, card);
  const ess = g.p[pi].ess;
  return card.el === TIME ? ess.every((e) => e >= c) : ess[card.el] >= c;
}

// ───────────────────────────── Эффекты ─────────────────────────────

const ATTACK = new Set(["dmg", "direct", "wallDmg"]);
const BUILD = new Set(["tower", "wall"]);

function bonusFor(params: Params, ownerEl: Base, card: Card, op: Op, isMain: boolean): number {
  if (!isMain) return 0;
  const attack = ATTACK.has(op.k);
  const build = BUILD.has(op.k) && "n" in op && op.n > 0;
  if (!attack && !build) return 0;
  if (ownerEl === 0 && card.el === 0 && attack) return params.fireBonus;
  if (ownerEl === 1 && card.el === 1 && build) return params.waterBonus;
  if (ownerEl === 2 && (card.el === 0 || card.el === 1) && attack) return params.airBonus;
  if (ownerEl === 3 && card.el === 3) return params.earthBonus;
  return 0;
}

const mainIndex = (card: Card) => card.ops.findIndex((op) => ATTACK.has(op.k) || (BUILD.has(op.k) && "n" in op && op.n > 0));

function scaled(g: Game, el: El, target: Player, n: number) {
  return Math.max(1, Math.floor((n * g.params.mult[el][target.el]) / 100));
}

function hurt(t: Player, tower: number, wall: number) {
  t.tower -= tower;
  t.wall -= wall;
  t.takenTower += tower;
  t.takenWall += wall;
}

function applyOp(g: Game, si: 0 | 1, op: Op, el: El, bonus: number) {
  const self = g.p[si];
  const opp = g.p[1 - si];
  switch (op.k) {
    case "dmg": {
      const d = scaled(g, el, opp, op.n + bonus);
      const w = Math.min(opp.wall, d);
      hurt(opp, d - w, w);
      break;
    }
    case "direct":
      hurt(opp, scaled(g, el, opp, op.n + bonus), 0);
      break;
    case "wallDmg":
      hurt(opp, 0, Math.min(opp.wall, scaled(g, el, opp, op.n + bonus)));
      break;
    case "halveWall":
      hurt(opp, 0, Math.ceil(opp.wall / 2));
      break;
    case "tower":
      self.tower += op.n + bonus;
      break;
    case "wall":
      self.wall = Math.max(0, self.wall + op.n + (op.n > 0 ? bonus : 0));
      break;
    case "bothWalls":
      for (const p of g.p) p.wall = Math.max(0, p.wall - op.n);
      break;
    case "bothTowers":
      for (const p of g.p) p.tower += op.n;
      break;
    case "src":
      self.src[op.el] = Math.max(0, self.src[op.el] + op.n);
      break;
    case "srcLow": {
      let best = op.els[0];
      for (const e of op.els) if (self.src[e] < self.src[best]) best = e;
      self.src[best] += op.n;
      break;
    }
    case "srcAll":
      for (let i = 0; i < 4; i++) self.src[i] += op.n;
      break;
    case "oppSrcMax": {
      let best = 0;
      for (let i = 1; i < 4; i++) if (opp.src[i] > opp.src[best]) best = i;
      opp.src[best] = Math.max(0, opp.src[best] - op.n);
      break;
    }
    case "ess":
      self.ess[op.el] = Math.max(0, self.ess[op.el] + op.n);
      break;
    case "essAll":
      for (let i = 0; i < 4; i++) self.ess[i] = Math.max(0, self.ess[i] + op.n);
      break;
    case "oppEssOwn":
      opp.ess[opp.el] = Math.max(0, opp.ess[opp.el] - op.n);
      break;
    case "steal":
      for (let i = 0; i < 4; i++) {
        const t = Math.min(opp.ess[i], op.n);
        opp.ess[i] -= t;
        self.ess[i] += t;
      }
      break;
    case "freeze":
      opp.frozen = true;
      break;
    case "skip":
      opp.skip = true;
      break;
    case "oppDiscard":
      for (let k = 0; k < op.n && opp.hand.length; k++) {
        const i = Math.floor(g.rand() * opp.hand.length);
        opp.discard.push(opp.hand[i]);
        opp.hand.splice(i, 1);
      }
      break;
    case "action":
      self.actions += op.n;
      break;
    case "draw":
      drawN(g, self, op.n);
      break;
    case "income":
      for (let i = 0; i < 4; i++) self.ess[i] += self.src[i];
      break;
    case "phoenix":
      if (self.tower < op.below) self.tower += op.n;
      break;
    case "rewind":
      self.tower += self.takenTower;
      self.wall += self.takenWall;
      self.takenTower = 0;
      self.takenWall = 0;
      break;
    case "balance": {
      const each = Math.floor(self.ess.reduce((a, b) => a + b, 0) / 4);
      for (let i = 0; i < 4; i++) self.ess[i] = each;
      break;
    }
    case "echo": {
      const prev = g.playedThisTurn.slice(0, -1).reverse().find((id) => CARDS[id].ops.every((o) => o.k !== "echo"));
      if (prev !== undefined) cardEffects(g, si, CARDS[prev]);
      break;
    }
  }
}

/** След и реакция: вызывается один раз на карту, после её первой атаки. */
function markAndReact(g: Game, si: 0 | 1, el: Base) {
  if (!g.params.reactions) return;
  const opp = g.p[1 - si];
  if (opp.mark !== null && opp.mark !== el) {
    const r = reactionOf(opp.mark, el);
    opp.mark = null;
    if (r) {
      g.log.push({ t: "reaction", p: si, r: r.id });
      for (const op of r.ops) applyOp(g, si, op, TIME, 0);
    }
    return;
  }
  opp.mark = el;
  opp.markUntil = g.turnNo + g.params.markTurns - 1;
}

function cardEffects(g: Game, si: 0 | 1, card: Card) {
  const main = mainIndex(card);
  let marked = false;
  card.ops.forEach((op, i) => {
    if (g.winner !== -1) return;
    applyOp(g, si, op, card.el, bonusFor(g.params, g.p[si].el, card, op, i === main));
    if (!marked && ATTACK.has(op.k) && card.el !== TIME) {
      marked = true;
      markAndReact(g, si, card.el as Base);
    }
    checkWin(g);
  });
}

// ───────────────────────────── События ─────────────────────────────

export function fireEvent(g: Game) {
  if (g.events.length === 0)
    g.events = shuffle(
      EVENTS.map((e) => e.id),
      g.rand,
    );
  const ev = EVENTS[g.events.pop() as number];
  if (g.events.length === 0)
    g.events = shuffle(
      EVENTS.map((e) => e.id),
      g.rand,
    );
  g.log.push({ t: "event", ev: ev.id });
  g.era = ev.era ?? null;
  g.toEvent = g.params.eventEvery;
  for (const op of ev.ops ?? []) {
    if (op.k === "bothWalls" || op.k === "bothTowers") applyOp(g, 0, op, TIME, 0);
    else {
      applyOp(g, 0, op, TIME, 0);
      applyOp(g, 1, op, TIME, 0);
    }
  }
  if (ev.special === "drought") for (const p of g.p) p.frozen = true;
  if (ev.special === "shuffleHands")
    for (const p of g.p) {
      const n = p.hand.length;
      p.discard.push(...p.hand);
      p.hand = [];
      drawN(g, p, n);
    }
  checkWin(g);
}

// ───────────────────────────── Ход ─────────────────────────────

function checkWin(g: Game) {
  if (g.winner !== -1) return;
  const P = g.params;
  const res = [0, 1].map((i) => {
    const me = g.p[i];
    if (g.p[1 - i].tower <= 0) return "destroy" as WinBy;
    if (me.tower >= P.towerWin) return "tower" as WinBy;
    if (me.ess.every((e) => e >= P.quintWin)) return "quint" as WinBy;
    return null;
  });
  if (g.p[0].tower <= 0 && g.p[1].tower <= 0) {
    g.winner = g.turn;
    g.winBy = "destroy";
  } else if (res[g.turn]) {
    g.winner = g.turn;
    g.winBy = res[g.turn];
  } else if (res[1 - g.turn]) {
    g.winner = (1 - g.turn) as 0 | 1;
    g.winBy = res[1 - g.turn];
  }
}

function startTurn(g: Game) {
  for (;;) {
    if (g.winner !== -1) return;
    for (const p of g.p) if (p.mark !== null && g.turnNo > p.markUntil) p.mark = null;
    g.toEvent--;
    if (g.toEvent <= 0) fireEvent(g);
    if (g.winner !== -1) return;
    const me = g.p[g.turn];
    g.p[1 - g.turn].takenTower = 0;
    g.p[1 - g.turn].takenWall = 0;
    g.loaned = false;
    g.hastened = false;
    g.playedThisTurn = [];
    if (me.skip) {
      me.skip = false;
      me.debt = 0;
      g.log.push({ t: "skip", p: g.turn });
      g.turnNo++;
      g.turn = (1 - g.turn) as 0 | 1;
      continue;
    }
    if (me.frozen) me.frozen = false;
    else for (let i = 0; i < 4; i++) me.ess[i] += me.src[i];
    if (me.el === 1) me.tower += g.params.waterRegen;
    me.actions = Math.max(0, (g.turnNo === 0 ? g.params.firstTurnActions : g.params.actions) - me.debt);
    me.debt = 0;
    checkWin(g);
    return;
  }
}

export type Action =
  | { kind: "play"; idx: number }
  | { kind: "buy"; idx: number }
  | { kind: "burn"; idx: number }
  | { kind: "loan" }
  | { kind: "hasten" }
  | { kind: "end" };

export function canLoan(g: Game) {
  return g.params.loan && !g.loaned;
}
export function canHasten(g: Game) {
  const c = g.params.hastenCost;
  return g.params.hasten && !g.hastened && g.p[g.turn].ess.every((e) => e >= c);
}
export function canBurn(g: Game) {
  const me = g.p[g.turn];
  return g.params.burn && me.actions > 0 && deckSize(me) > g.params.minDeck;
}

export function legalActions(g: Game): Action[] {
  if (g.winner !== -1) return [];
  const me = g.p[g.turn];
  const out: Action[] = [{ kind: "end" }];
  const seenP = new Set<number>();
  if (me.actions > 0)
    me.hand.forEach((id, idx) => {
      if (seenP.has(id)) return;
      seenP.add(id);
      out.push({ kind: "play", idx });
    });
  const seenB = new Set<number>();
  if (canBurn(g))
    me.hand.forEach((id, idx) => {
      if (seenB.has(id)) return;
      seenB.add(id);
      out.push({ kind: "burn", idx });
    });
  g.market.forEach((id, idx) => {
    if (id >= 0 && canBuy(g, g.turn, CARDS[id])) out.push({ kind: "buy", idx });
  });
  if (canLoan(g)) out.push({ kind: "loan" });
  if (canHasten(g)) out.push({ kind: "hasten" });
  return out;
}

/** Применить действие текущего игрока. Возвращает true, если ход перешёл к сопернику (или партия окончена). */
export function act(g: Game, a: Action): boolean {
  if (g.winner !== -1) return true;
  const pi = g.turn;
  const me = g.p[pi];
  switch (a.kind) {
    case "play": {
      if (me.actions <= 0) throw new Error("Нет действий");
      const id = me.hand[a.idx];
      if (id === undefined) throw new Error("Нет такой карты");
      me.hand.splice(a.idx, 1);
      me.played.push(id);
      me.actions--;
      g.playedThisTurn.push(id);
      g.log.push({ t: "play", p: pi, card: id });
      cardEffects(g, pi, CARDS[id]);
      return g.winner !== -1;
    }
    case "burn": {
      if (!canBurn(g)) throw new Error("Нельзя сжечь");
      const id = me.hand[a.idx];
      if (id === undefined) throw new Error("Нет такой карты");
      me.hand.splice(a.idx, 1);
      me.actions--;
      me.burned++;
      g.log.push({ t: "burn", p: pi, card: id });
      return false;
    }
    case "buy": {
      const id = g.market[a.idx];
      if (id === undefined || id < 0) throw new Error("Пустое место рынка");
      const card = CARDS[id];
      if (!canBuy(g, pi, card)) throw new Error("Не хватает эссенции");
      const c = buyCost(g, card);
      if (card.el === TIME) for (let i = 0; i < 4; i++) me.ess[i] -= c;
      else me.ess[card.el] -= c;
      me.discard.push(id);
      g.market[a.idx] = g.marketDeck.pop() ?? -1;
      g.log.push({ t: "buy", p: pi, card: id });
      checkWin(g);
      return g.winner !== -1;
    }
    case "loan":
      if (!canLoan(g)) throw new Error("Уже заняли");
      g.loaned = true;
      me.actions++;
      me.debt++;
      g.log.push({ t: "loan", p: pi });
      return false;
    case "hasten":
      if (!canHasten(g)) throw new Error("Нельзя ускорить");
      g.hastened = true;
      for (let i = 0; i < 4; i++) me.ess[i] -= g.params.hastenCost;
      g.log.push({ t: "hasten", p: pi });
      fireEvent(g);
      return g.winner !== -1;
    case "end": {
      g.log.push({ t: "end", p: pi });
      me.discard.push(...me.hand, ...me.played);
      me.hand = [];
      me.played = [];
      me.actions = 0;
      drawN(g, me, g.params.hand + (me.el === 2 ? g.params.airHand : 0));
      g.turnNo++;
      if (g.turnNo >= g.params.maxTurns) {
        const [a0, a1] = [g.p[0].tower, g.p[1].tower];
        g.winner = a0 > a1 ? 0 : a1 > a0 ? 1 : 2;
        g.winBy = "limit";
        return true;
      }
      g.turn = (1 - pi) as 0 | 1;
      startTurn(g);
      return true;
    }
  }
}

export { CARDS, REACTIONS };
