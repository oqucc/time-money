/**
 * «5-й элемент» — правила игры. Чистые функции над состоянием, без DOM.
 * Случайность — только в порядке колоды и событий (их тасует вызывающий код),
 * поэтому в канистре раздачу можно будет сделать проверяемой, как в «Ананасе».
 */
import { AIR, CARDS, EARTH, EVENTS, EVENT_EVERY, FIRE, TIME, WATER, type Base, type Card, type El, type Op } from "./cards";

export type Params = {
  towerStart: number;
  wallStart: number;
  earthWallStart: number;
  essStart: number;
  secondBonus: number;
  towerWin: number;
  quintWin: number;
  hand: number;
  /** Множитель урона в процентах: [стихия карты][стихия башни]. */
  mult: number[][];
  /** Бонусы башен. */
  fireBonus: number;
  waterBonus: number;
  airBonus: number;
  earthBonus: number;
  eraDiscount: number;
  /** Башня воды восстанавливается в начале каждого своего хода. */
  waterRegen: number;
  maxPlies: number;
};

/** Параметры v1.0 — подобраны прогоном баланса (16 000 партий бот против бота). */
export const DEFAULT_PARAMS: Params = {
  towerStart: 20,
  wallStart: 10,
  earthWallStart: 17,
  essStart: 5,
  secondBonus: 1,
  towerWin: 50,
  quintWin: 20,
  hand: 6,
  //          огонь вода воздух земля   ← башня
  mult: [
    [75, 150, 100, 100], // карта огня
    [150, 75, 100, 125], // карта воды: «вода точит камень»
    [100, 100, 75, 75], // карта воздуха
    [100, 100, 150, 75], // карта земли: «земля гасит ветер»
    [100, 100, 100, 100], // карта времени
  ],
  fireBonus: 2,
  waterBonus: 1,
  airBonus: 2,
  earthBonus: 1,
  eraDiscount: 2,
  waterRegen: 1,
  maxPlies: 300,
};

export type Player = {
  el: Base;
  tower: number;
  wall: number;
  ess: number[];
  src: number[];
  hand: number[];
  frozen: boolean;
  skip: boolean;
  /** Урон, полученный за последний ход соперника (для «Отката»). */
  takenTower: number;
  takenWall: number;
};

export type WinBy = "destroy" | "tower" | "quint" | "limit";

export type LogEntry =
  | { t: "play"; p: 0 | 1; card: number; free?: boolean }
  | { t: "discard"; p: 0 | 1; card: number }
  | { t: "event"; ev: number }
  | { t: "skip"; p: 0 | 1 };

export type Game = {
  params: Params;
  p: [Player, Player];
  turn: 0 | 1;
  deck: number[]; // берём с конца
  discard: number[];
  events: number[]; // берём с конца
  era: Base | null;
  /** Ходов до следующего события. */
  toEvent: number;
  plies: number;
  /** Ход начат (доход получен), ждём действие игрока. */
  awaiting: boolean;
  winner: -1 | 0 | 1 | 2; // 2 — ничья
  winBy: WinBy | null;
  log: LogEntry[];
  /** Источник случайности для перетасовки при пустой колоде. */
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
  const mk = (el: Base, second: boolean): Player => ({
    el,
    tower: params.towerStart,
    wall: el === EARTH ? params.earthWallStart : params.wallStart,
    ess: [0, 1, 2, 3].map(() => params.essStart + (second ? params.secondBonus : 0)),
    src: [0, 1, 2, 3].map((i) => (i === el ? 2 : 1)),
    hand: [],
    frozen: false,
    skip: false,
    takenTower: 0,
    takenWall: 0,
  });
  const g: Game = {
    params,
    p: [mk(els[0], first === 1), mk(els[1], first === 0)],
    turn: first,
    deck: shuffle(
      CARDS.map((c) => c.id),
      rand,
    ),
    discard: [],
    events: shuffle(
      EVENTS.map((e) => e.id),
      rand,
    ),
    era: null,
    toEvent: EVENT_EVERY,
    plies: 0,
    awaiting: false,
    winner: -1,
    winBy: null,
    log: [],
    rand,
  };
  for (let i = 0; i < params.hand; i++) {
    g.p[0].hand.push(draw(g));
    g.p[1].hand.push(draw(g));
  }
  startTurn(g);
  return g;
}

export function cloneGame(g: Game): Game {
  const cp = (p: Player): Player => ({ ...p, ess: p.ess.slice(), src: p.src.slice(), hand: p.hand.slice() });
  return {
    ...g,
    p: [cp(g.p[0]), cp(g.p[1])],
    deck: g.deck.slice(),
    discard: g.discard.slice(),
    events: g.events.slice(),
    log: g.log.slice(-40),
  };
}

function draw(g: Game): number {
  if (g.deck.length === 0) {
    g.deck = shuffle(g.discard, g.rand);
    g.discard = [];
  }
  return g.deck.pop() as number;
}

// ───────────────────────────── Цена и доступность ─────────────────────────────

export function costOf(g: Game, card: Card): number {
  if (card.el !== TIME && g.era === card.el) return Math.max(0, card.cost - g.params.eraDiscount);
  return card.cost;
}

export function canAfford(g: Game, pi: 0 | 1, card: Card): boolean {
  const c = costOf(g, card);
  const ess = g.p[pi].ess;
  if (card.el === TIME) return ess.every((e) => e >= c);
  return ess[card.el] >= c;
}

function pay(g: Game, pi: 0 | 1, card: Card) {
  const c = costOf(g, card);
  const ess = g.p[pi].ess;
  if (card.el === TIME) for (let i = 0; i < 4; i++) ess[i] -= c;
  else ess[card.el] -= c;
}

// ───────────────────────────── Эффекты ─────────────────────────────

const ATTACK = new Set(["dmg", "direct", "wallDmg"]);
const BUILD = new Set(["tower", "wall"]);

/** Бонус башни к «главному» числу карты (первая атака или постройка). */
export function bonusFor(params: Params, ownerEl: Base, card: Card, op: Op, isMain: boolean): number {
  if (!isMain) return 0;
  const attack = ATTACK.has(op.k);
  const build = BUILD.has(op.k) && "n" in op && op.n > 0;
  if (!attack && !build) return 0;
  if (ownerEl === FIRE && card.el === FIRE && attack) return params.fireBonus;
  if (ownerEl === WATER && card.el === WATER && build) return params.waterBonus;
  if (ownerEl === AIR && (card.el === FIRE || card.el === WATER)) return params.airBonus;
  if (ownerEl === EARTH && card.el === EARTH) return params.earthBonus;
  return 0;
}

function mainIndex(card: Card): number {
  return card.ops.findIndex((op) => ATTACK.has(op.k) || (BUILD.has(op.k) && "n" in op && op.n > 0));
}

function scaled(g: Game, cardEl: El, target: Player, n: number): number {
  const v = Math.floor((n * g.params.mult[cardEl][target.el]) / 100);
  return Math.max(1, v);
}

function hurt(target: Player, tower: number, wall: number) {
  target.tower -= tower;
  target.wall -= wall;
  target.takenTower += tower;
  target.takenWall += wall;
}

/** Применить одну операцию: self — кто играет, cardEl — стихия источника (для множителя). */
function applyOp(g: Game, si: 0 | 1, op: Op, cardEl: El, bonus: number) {
  const self = g.p[si];
  const opp = g.p[1 - si];
  switch (op.k) {
    case "dmg": {
      const d = scaled(g, cardEl, opp, op.n + bonus);
      const w = Math.min(opp.wall, d);
      hurt(opp, d - w, w);
      break;
    }
    case "direct":
      hurt(opp, scaled(g, cardEl, opp, op.n + bonus), 0);
      break;
    case "wallDmg": {
      const d = Math.min(opp.wall, scaled(g, cardEl, opp, op.n + bonus));
      hurt(opp, 0, d);
      break;
    }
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
    case "oppSrcOwn":
      opp.src[opp.el] = Math.max(0, opp.src[opp.el] - op.n);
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
      if (opp.hand.length) {
        const i = Math.floor(g.rand() * opp.hand.length);
        g.discard.push(opp.hand[i]);
        opp.hand.splice(i, 1);
        opp.hand.push(draw(g));
      }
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
      const sum = self.ess.reduce((a, b) => a + b, 0);
      const each = Math.floor(sum / 4);
      for (let i = 0; i < 4; i++) self.ess[i] = each;
      break;
    }
    case "chance": {
      const id = draw(g);
      g.log.push({ t: "play", p: si, card: id, free: true });
      const extra = playEffects(g, si, CARDS[id]);
      g.discard.push(id);
      if (extra) pendingAgain = true;
      break;
    }
    case "hasten":
      fireEvent(g);
      break;
    case "again":
      pendingAgain = true;
      break;
  }
}

/** Флаг «ещё ход», выставленный во время розыгрыша. */
let pendingAgain = false;

/** Сыграть эффекты карты; возвращает, дала ли карта «ещё ход». */
function playEffects(g: Game, si: 0 | 1, card: Card): boolean {
  const before = pendingAgain;
  pendingAgain = false;
  const main = mainIndex(card);
  card.ops.forEach((op, i) => {
    if (g.winner !== -1) return;
    applyOp(g, si, op, card.el, bonusFor(g.params, g.p[si].el, card, op, i === main));
    checkWin(g);
  });
  const again = pendingAgain;
  pendingAgain = before;
  return again;
}

// ───────────────────────────── События ─────────────────────────────

export function fireEvent(g: Game) {
  if (g.events.length === 0) g.events = shuffle(
    EVENTS.map((e) => e.id),
    g.rand,
  );
  const ev = EVENTS[g.events.pop() as number];
  g.log.push({ t: "event", ev: ev.id });
  g.era = ev.era ?? null;
  g.toEvent = EVENT_EVERY;
  if (ev.ops) {
    for (const op of ev.ops) {
      if (op.k === "bothWalls" || op.k === "bothTowers") applyOp(g, 0, op, TIME, 0);
      else {
        applyOp(g, 0, op, TIME, 0);
        applyOp(g, 1, op, TIME, 0);
      }
    }
  }
  if (ev.special === "drought") {
    g.p[0].frozen = true;
    g.p[1].frozen = true;
  }
  if (ev.special === "shuffleHands") {
    for (const p of g.p) {
      g.discard.push(...p.hand);
      p.hand = [];
    }
    for (let i = 0; i < g.params.hand; i++) for (const p of g.p) p.hand.push(draw(g));
  }
  checkWin(g);
}

// ───────────────────────────── Ход ─────────────────────────────

function checkWin(g: Game) {
  if (g.winner !== -1) return;
  const P = g.params;
  const res = [0, 1].map((i) => {
    const me = g.p[i];
    const op = g.p[1 - i];
    if (op.tower <= 0) return "destroy" as WinBy;
    if (me.tower >= P.towerWin) return "tower" as WinBy;
    if (me.ess.every((e) => e >= P.quintWin)) return "quint" as WinBy;
    return null;
  });
  const lost = [g.p[0].tower <= 0, g.p[1].tower <= 0];
  if (lost[0] && lost[1]) {
    g.winner = g.turn;
    g.winBy = "destroy";
    return;
  }
  if (res[g.turn]) {
    g.winner = g.turn;
    g.winBy = res[g.turn];
  } else if (res[1 - g.turn]) {
    g.winner = (1 - g.turn) as 0 | 1;
    g.winBy = res[1 - g.turn];
  }
}

/** Начало хода g.turn: событие по таймеру, пропуск, доход. */
function startTurn(g: Game) {
  for (;;) {
    if (g.winner !== -1) return;
    g.toEvent--;
    if (g.toEvent <= 0) fireEvent(g);
    if (g.winner !== -1) return;
    const me = g.p[g.turn];
    // Урон «за прошлый ход соперника» считается заново с каждого хода соперника.
    g.p[1 - g.turn].takenTower = 0;
    g.p[1 - g.turn].takenWall = 0;
    if (me.skip) {
      me.skip = false;
      g.log.push({ t: "skip", p: g.turn });
      g.plies++;
      g.turn = (1 - g.turn) as 0 | 1;
      continue;
    }
    if (me.frozen) me.frozen = false;
    else for (let i = 0; i < 4; i++) me.ess[i] += me.src[i];
    if (me.el === WATER) me.tower += g.params.waterRegen;
    checkWin(g);
    g.awaiting = true;
    return;
  }
}

export type Action = { kind: "play" | "discard"; idx: number };

export function legalActions(g: Game): Action[] {
  if (g.winner !== -1) return [];
  const me = g.p[g.turn];
  const out: Action[] = [];
  const seen = new Set<string>();
  me.hand.forEach((id, idx) => {
    if (canAfford(g, g.turn, CARDS[id]) && !seen.has(`p${id}`)) {
      seen.add(`p${id}`);
      out.push({ kind: "play", idx });
    }
    if (!seen.has(`d${id}`)) {
      seen.add(`d${id}`);
      out.push({ kind: "discard", idx });
    }
  });
  return out;
}

/** Применить действие текущего игрока. Возвращает true, если ход перешёл к сопернику. */
export function act(g: Game, a: Action): boolean {
  if (g.winner !== -1) return true;
  const pi = g.turn;
  const me = g.p[pi];
  const id = me.hand[a.idx];
  if (id === undefined) throw new Error("Нет такой карты");
  const card = CARDS[id];
  me.hand.splice(a.idx, 1);
  let again = false;
  if (a.kind === "play") {
    if (!canAfford(g, pi, card)) throw new Error("Не хватает эссенции");
    pay(g, pi, card);
    g.log.push({ t: "play", p: pi, card: id });
    again = playEffects(g, pi, card);
  } else {
    g.log.push({ t: "discard", p: pi, card: id });
  }
  g.discard.push(id);
  me.hand.push(draw(g));
  g.plies++;
  if (g.winner !== -1) return true;
  if (g.plies >= g.params.maxPlies) {
    const [a0, a1] = [g.p[0].tower, g.p[1].tower];
    g.winner = a0 > a1 ? 0 : a1 > a0 ? 1 : 2;
    g.winBy = "limit";
    return true;
  }
  if (again) return false;
  g.awaiting = false;
  g.turn = (1 - pi) as 0 | 1;
  startTurn(g);
  return true;
}

export { CARDS };
