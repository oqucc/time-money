/**
 * «5-й элемент» v2 (прототип) — рынок стихий, реакции, долг времени.
 * Колода у каждого своя и строится по ходу партии из общего открытого рынка.
 * Никто не владеет картами вне партии: у обоих один и тот же рынок.
 */
import { EL_GEN, EL_NAME, type Base, type El } from "../fifth/cards";

export { EL_GEN, EL_NAME };
export type { Base, El };
export const TIME = 4;

export type Op =
  | { k: "dmg"; n: number } // урон: сначала стена, остаток — башня
  | { k: "direct"; n: number } // прямой урон по башне
  | { k: "wallDmg"; n: number } // урон только по стене
  | { k: "tower"; n: number }
  | { k: "wall"; n: number }
  | { k: "bothWalls"; n: number }
  | { k: "bothTowers"; n: number }
  | { k: "src"; el: Base; n: number }
  | { k: "srcLow"; els: Base[]; n: number }
  | { k: "srcAll"; n: number }
  | { k: "oppSrcMax"; n: number }
  | { k: "ess"; el: Base; n: number }
  | { k: "essAll"; n: number }
  | { k: "oppEssOwn"; n: number }
  | { k: "steal"; n: number }
  | { k: "freeze" }
  | { k: "skip" }
  | { k: "oppDiscard"; n: number }
  | { k: "action"; n: number } // +n действий в этом ходу
  | { k: "draw"; n: number } // взять n карт
  | { k: "income" }
  | { k: "phoenix"; below: number; n: number }
  | { k: "rewind" }
  | { k: "balance" }
  | { k: "echo" } // повторить эффект предыдущей карты, сыгранной в этом ходу
  | { k: "halveWall" }; // стена соперника −половина (реакция «Магма»)

export type Card = {
  id: number;
  name: string;
  el: El;
  /** Цена покупки на рынке; у карт Времени — столько эссенции каждой из четырёх стихий. Стартовые карты не продаются (0). */
  cost: number;
  ops: Op[];
  starter?: boolean;
};

type Raw = [string, number, Op[]];

const FIRE: Raw[] = [
  ["Искра", 2, [{ k: "dmg", n: 3 }]],
  ["Головня", 3, [{ k: "dmg", n: 5 }]],
  ["Поджог", 3, [{ k: "dmg", n: 2 }, { k: "oppEssOwn", n: 3 }]],
  ["Огненная стрела", 4, [{ k: "direct", n: 4 }]],
  ["Горн", 4, [{ k: "src", el: 0, n: 1 }]],
  ["Пожар", 5, [{ k: "dmg", n: 8 }, { k: "wall", n: -2 }]],
  ["Огненный шар", 6, [{ k: "dmg", n: 10 }]],
  ["Лава", 6, [{ k: "wallDmg", n: 14 }]],
  ["Феникс", 7, [{ k: "dmg", n: 7 }, { k: "phoenix", below: 15, n: 8 }]],
  ["Солнце", 9, [{ k: "dmg", n: 15 }]],
];

const WATER: Raw[] = [
  ["Роса", 2, [{ k: "tower", n: 3 }]],
  ["Родник", 3, [{ k: "tower", n: 3 }, { k: "draw", n: 1 }]],
  ["Прилив", 3, [{ k: "tower", n: 3 }, { k: "wall", n: 3 }]],
  ["Ледяная стрела", 4, [{ k: "dmg", n: 5 }]],
  ["Исток", 4, [{ k: "src", el: 1, n: 1 }]],
  ["Ледяные оковы", 5, [{ k: "dmg", n: 2 }, { k: "freeze" }]],
  ["Водоворот", 5, [{ k: "steal", n: 2 }]],
  ["Целебный ключ", 6, [{ k: "tower", n: 8 }]],
  ["Цунами", 7, [{ k: "dmg", n: 8 }, { k: "oppDiscard", n: 1 }]],
  ["Океан", 9, [{ k: "tower", n: 10 }, { k: "wall", n: 8 }]],
];

const AIR: Raw[] = [
  ["Ветерок", 2, [{ k: "action", n: 1 }, { k: "draw", n: 1 }]],
  ["Порыв", 3, [{ k: "dmg", n: 3 }, { k: "action", n: 1 }]],
  ["Молния", 3, [{ k: "direct", n: 3 }]],
  ["Попутный ветер", 4, [{ k: "ess", el: 0, n: 2 }, { k: "ess", el: 1, n: 2 }, { k: "action", n: 1 }]],
  ["Мехи", 4, [{ k: "src", el: 2, n: 1 }]],
  ["Вихрь", 5, [{ k: "dmg", n: 4 }, { k: "draw", n: 2 }]],
  ["Катализ", 5, [{ k: "srcLow", els: [0, 1], n: 1 }]],
  ["Буря", 6, [{ k: "direct", n: 6 }]],
  ["Смерч", 7, [{ k: "dmg", n: 7 }, { k: "action", n: 1 }]],
  ["Цепная молния", 9, [{ k: "direct", n: 6 }, { k: "dmg", n: 6 }]],
];

const EARTH: Raw[] = [
  ["Камень", 2, [{ k: "wall", n: 4 }]],
  ["Глина", 3, [{ k: "wall", n: 6 }]],
  ["Камнепад", 4, [{ k: "dmg", n: 5 }]],
  ["Рудник", 4, [{ k: "src", el: 3, n: 1 }]],
  ["Насыпь", 4, [{ k: "wall", n: 8 }]],
  ["Корни", 5, [{ k: "wall", n: 6 }, { k: "tower", n: 3 }]],
  ["Землетрясение", 6, [{ k: "wallDmg", n: 12 }]],
  ["Крепостная стена", 6, [{ k: "wall", n: 12 }]],
  ["Оползень", 8, [{ k: "dmg", n: 12 }]],
  ["Сердце горы", 10, [{ k: "srcAll", n: 1 }]],
];

const TIMEC: Raw[] = [
  ["Миг", 1, [{ k: "tower", n: 3 }, { k: "action", n: 1 }]],
  ["Эхо", 1, [{ k: "echo" }]],
  ["Песочные часы", 2, [{ k: "income" }, { k: "action", n: 1 }]],
  ["Круговорот", 2, [{ k: "balance" }, { k: "action", n: 1 }]],
  ["Откат", 2, [{ k: "rewind" }]],
  ["Старение", 2, [{ k: "oppSrcMax", n: 1 }]],
  ["Остановка времени", 3, [{ k: "skip" }]],
  ["Вечность", 3, [{ k: "tower", n: 6 }, { k: "wall", n: 6 }, { k: "action", n: 1 }]],
];

export const CARDS: Card[] = [];
/** Номера карт рынка (без стартовых). */
export const MARKET_POOL: number[] = [];

for (const [el, list] of [
  [0, FIRE],
  [1, WATER],
  [2, AIR],
  [3, EARTH],
  [TIME, TIMEC],
] as [El, Raw[]][]) {
  for (const [name, cost, ops] of list) {
    MARKET_POOL.push(CARDS.length);
    CARDS.push({ id: CARDS.length, name, el, cost, ops });
  }
}

/** Стартовые карты — в стихии своей башни: удар, кладка, росток. */
export const STARTER: { strike: number; brick: number; sprout: number }[] = [];
const STRIKE_NAME = ["Уголёк", "Брызги", "Сквозняк", "Камешек"];
for (let el = 0; el < 4; el++) {
  const strike = CARDS.length;
  CARDS.push({ id: strike, name: STRIKE_NAME[el], el: el as Base, cost: 0, starter: true, ops: [{ k: "dmg", n: 2 }] });
  const brick = CARDS.length;
  CARDS.push({ id: brick, name: "Кладка", el: el as Base, cost: 0, starter: true, ops: [{ k: "wall", n: 3 }] });
  const sprout = CARDS.length;
  CARDS.push({ id: sprout, name: "Росток", el: el as Base, cost: 0, starter: true, ops: [{ k: "tower", n: 2 }] });
  STARTER.push({ strike, brick, sprout });
}

// ───────────────────────────── Реакции ─────────────────────────────

export type Reaction = { id: number; a: Base; b: Base; name: string; ops: Op[]; text: string };

/** Шесть реакций — по одной на пару стихий. След первой стихии на башне + удар второй. */
export const REACTIONS: Reaction[] = [
  { id: 0, a: 0, b: 1, name: "Пар", ops: [{ k: "direct", n: 5 }], text: "Прямой урон 5 по башне в обход стены" },
  { id: 1, a: 0, b: 2, name: "Пламя", ops: [{ k: "dmg", n: 6 }], text: "Дополнительный урон 6" },
  { id: 2, a: 0, b: 3, name: "Магма", ops: [{ k: "halveWall" }], text: "Стена соперника теряет половину" },
  { id: 3, a: 1, b: 2, name: "Гроза", ops: [{ k: "direct", n: 3 }, { k: "oppDiscard", n: 1 }], text: "Прямой урон 3, соперник сбрасывает случайную карту" },
  { id: 4, a: 1, b: 3, name: "Трясина", ops: [{ k: "freeze" }], text: "Соперник не получает доход в следующий ход" },
  { id: 5, a: 2, b: 3, name: "Песчаная буря", ops: [{ k: "steal", n: 2 }], text: "Забрать у соперника по 2 эссенции каждой стихии" },
];

export function reactionOf(x: Base, y: Base): Reaction | null {
  if (x === y) return null;
  return REACTIONS.find((r) => (r.a === x && r.b === y) || (r.a === y && r.b === x)) ?? null;
}

// ───────────────────────────── События ─────────────────────────────

export type GameEvent = {
  id: number;
  name: string;
  era?: Base;
  ops?: Op[];
  special?: "drought" | "shuffleHands";
  text: string;
};

export const EVENTS: GameEvent[] = [
  { id: 0, name: "Эпоха огня", era: 0, text: "До следующего события карты огня на рынке дешевле на 2." },
  { id: 1, name: "Эпоха воды", era: 1, text: "До следующего события карты воды на рынке дешевле на 2." },
  { id: 2, name: "Эпоха воздуха", era: 2, text: "До следующего события карты воздуха на рынке дешевле на 2." },
  { id: 3, name: "Эпоха земли", era: 3, text: "До следующего события карты земли на рынке дешевле на 2." },
  { id: 4, name: "Прилив времени", ops: [{ k: "essAll", n: 2 }], text: "Оба игрока получают по 2 эссенции каждой стихии." },
  { id: 5, name: "Звездопад", ops: [{ k: "bothTowers", n: -4 }], text: "Обе башни теряют 4." },
  { id: 6, name: "Оттепель", ops: [{ k: "bothTowers", n: 4 }], text: "Обе башни получают +4." },
  { id: 7, name: "Сдвиг земли", ops: [{ k: "bothWalls", n: 6 }], text: "Обе стены теряют 6." },
  { id: 8, name: "Затмение", ops: [{ k: "oppEssOwn", n: 3 }], text: "Каждый теряет 3 эссенции стихии своей башни." },
  { id: 9, name: "Равноденствие", ops: [{ k: "srcLow", els: [0, 1, 2, 3], n: 1 }], text: "У каждого самый слабый источник +1." },
  { id: 10, name: "Безвременье", special: "drought", text: "В следующий ход каждого источники не дают дохода." },
  { id: 11, name: "Ветер перемен", special: "shuffleHands", text: "Оба игрока сбрасывают руку и набирают новую." },
];

// ───────────────────────────── Описания ─────────────────────────────

const signed = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);

export function describeOp(op: Op): string {
  switch (op.k) {
    case "dmg":
      return `Урон ${op.n}`;
    case "direct":
      return `Прямой урон ${op.n} по башне`;
    case "wallDmg":
      return `Урон ${op.n} только по стене`;
    case "tower":
      return `Своя башня ${signed(op.n)}`;
    case "wall":
      return `Своя стена ${signed(op.n)}`;
    case "bothWalls":
      return `Обе стены −${op.n}`;
    case "bothTowers":
      return `Обе башни ${signed(op.n)}`;
    case "src":
      return `Источник ${EL_GEN[op.el]} ${signed(op.n)}`;
    case "srcLow":
      return op.els.length === 4 ? `Самый слабый источник ${signed(op.n)}` : `Источник ${op.els.map((e) => EL_GEN[e]).join(" или ")} ${signed(op.n)} (слабейший)`;
    case "srcAll":
      return `Все четыре источника ${signed(op.n)}`;
    case "oppSrcMax":
      return `Сильнейший источник соперника −${op.n}`;
    case "ess":
      return `Эссенция ${EL_GEN[op.el]} ${signed(op.n)}`;
    case "essAll":
      return `Эссенция каждой стихии ${signed(op.n)}`;
    case "oppEssOwn":
      return `Соперник теряет ${op.n} эссенции стихии своей башни`;
    case "steal":
      return `Забрать у соперника по ${op.n} эссенции каждой стихии`;
    case "freeze":
      return "Соперник без дохода в следующий ход";
    case "skip":
      return "Соперник пропускает следующий ход";
    case "oppDiscard":
      return op.n === 1 ? "Соперник сбрасывает случайную карту" : `Соперник сбрасывает ${op.n} случайные карты`;
    case "action":
      return `+${op.n} действие`;
    case "draw":
      return `Взять ${op.n} ${op.n === 1 ? "карту" : "карты"}`;
    case "income":
      return "Источники срабатывают ещё раз";
    case "phoenix":
      return `Если своя башня ниже ${op.below} — башня +${op.n}`;
    case "rewind":
      return "Вернуть урон, полученный за прошлый ход соперника";
    case "balance":
      return "Эссенции делятся поровну между стихиями";
    case "echo":
      return "Повторить предыдущую карту этого хода";
    case "halveWall":
      return "Стена соперника теряет половину";
  }
}

export const describe = (c: Card) => c.ops.map(describeOp);
