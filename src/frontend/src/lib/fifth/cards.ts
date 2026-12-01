/**
 * «5-й элемент» — карты и события Времени.
 * Тексты карт строятся из их эффектов (describe), поэтому описание всегда совпадает с правилом.
 */

export const FIRE = 0;
export const WATER = 1;
export const AIR = 2;
export const EARTH = 3;
export const TIME = 4;
export type El = 0 | 1 | 2 | 3 | 4;
export type Base = 0 | 1 | 2 | 3;

export const EL_NAME = ["Огонь", "Вода", "Воздух", "Земля", "Время"] as const;
/** Родительный падеж: «эссенция огня», «башня воды». */
export const EL_GEN = ["огня", "воды", "воздуха", "земли", "времени"] as const;

export type Op =
  | { k: "dmg"; n: number } // урон: сначала стена, остаток — башня
  | { k: "direct"; n: number } // прямой урон по башне
  | { k: "wallDmg"; n: number } // урон только по стене
  | { k: "tower"; n: number } // своя башня +n
  | { k: "wall"; n: number } // своя стена ±n
  | { k: "bothWalls"; n: number } // обе стены −n
  | { k: "bothTowers"; n: number } // обе башни ±n (события)
  | { k: "src"; el: Base; n: number } // свой источник
  | { k: "srcLow"; els: Base[]; n: number } // свой самый слабый источник из перечисленных
  | { k: "srcAll"; n: number } // все свои источники
  | { k: "oppSrcOwn"; n: number } // источник соперника стихии его башни −n
  | { k: "oppSrcMax"; n: number } // самый сильный источник соперника −n
  | { k: "ess"; el: Base; n: number } // своя эссенция
  | { k: "essAll"; n: number } // все свои эссенции
  | { k: "oppEssOwn"; n: number } // соперник теряет эссенцию стихии своей башни
  | { k: "steal"; n: number } // забрать у соперника по n каждой стихии
  | { k: "freeze" } // соперник не получает доход в начале следующего хода
  | { k: "skip" } // соперник пропускает следующий ход
  | { k: "oppDiscard" } // соперник сбрасывает случайную карту
  | { k: "again" } // ещё ход
  | { k: "income" } // свои источники срабатывают ещё раз
  | { k: "phoenix"; below: number; n: number } // если своя башня ниже below — башня +n
  | { k: "rewind" } // вернуть себе урон, полученный за прошлый ход соперника
  | { k: "balance" } // свои эссенции делятся поровну между четырьмя стихиями
  | { k: "chance" } // сыграть бесплатно верхнюю карту колоды
  | { k: "hasten" }; // следующее событие Времени наступает сейчас

export type Card = {
  id: number;
  name: string;
  el: El;
  /** Цена в эссенции своей стихии; у карт Времени — столько каждой из четырёх. */
  cost: number;
  ops: Op[];
};

type Raw = [string, number, Op[]];

const FIRE_CARDS: Raw[] = [
  ["Искра", 1, [{ k: "dmg", n: 2 }]],
  ["Головня", 2, [{ k: "dmg", n: 4 }]],
  ["Поджог", 2, [{ k: "oppEssOwn", n: 4 }]],
  ["Огненная стрела", 4, [{ k: "direct", n: 3 }]],
  ["Пожар", 5, [{ k: "dmg", n: 8 }, { k: "wall", n: -2 }]],
  ["Горн", 6, [{ k: "src", el: 0, n: 1 }]],
  ["Огненный шар", 7, [{ k: "dmg", n: 10 }]],
  ["Пепел", 8, [{ k: "oppSrcOwn", n: 1 }]],
  ["Лава", 9, [{ k: "wallDmg", n: 16 }]],
  ["Огненный вихрь", 10, [{ k: "dmg", n: 14 }, { k: "wall", n: -4 }]],
  ["Феникс", 12, [{ k: "dmg", n: 10 }, { k: "phoenix", below: 15, n: 10 }]],
  ["Солнце", 15, [{ k: "dmg", n: 18 }]],
];

const WATER_CARDS: Raw[] = [
  ["Роса", 1, [{ k: "tower", n: 2 }]],
  ["Родник", 2, [{ k: "tower", n: 3 }]],
  ["Прилив", 3, [{ k: "tower", n: 3 }, { k: "wall", n: 2 }]],
  ["Ледяная стрела", 4, [{ k: "dmg", n: 5 }]],
  ["Целебный ключ", 5, [{ k: "tower", n: 7 }]],
  ["Водоворот", 6, [{ k: "steal", n: 2 }]],
  ["Исток", 6, [{ k: "src", el: 1, n: 1 }]],
  ["Ледяные оковы", 5, [{ k: "freeze" }, { k: "tower", n: 2 }]],
  ["Цунами", 9, [{ k: "dmg", n: 9 }, { k: "oppDiscard" }]],
  ["Живая вода", 10, [{ k: "tower", n: 12 }]],
  ["Океан", 13, [{ k: "tower", n: 10 }, { k: "wall", n: 8 }]],
  ["Ледник", 14, [{ k: "tower", n: 6 }, { k: "wall", n: 6 }, { k: "src", el: 1, n: 1 }]],
];

const AIR_CARDS: Raw[] = [
  ["Ветерок", 1, [{ k: "ess", el: 0, n: 1 }, { k: "again" }]],
  ["Порыв", 2, [{ k: "dmg", n: 2 }, { k: "again" }]],
  ["Молния", 3, [{ k: "direct", n: 3 }]],
  ["Попутный ветер", 4, [{ k: "ess", el: 0, n: 2 }, { k: "ess", el: 1, n: 2 }, { k: "again" }]],
  ["Вихрь", 5, [{ k: "dmg", n: 4 }, { k: "again" }]],
  ["Мехи", 6, [{ k: "src", el: 2, n: 1 }]],
  ["Буря", 7, [{ k: "direct", n: 6 }]],
  ["Катализ", 6, [{ k: "srcLow", els: [0, 1], n: 1 }]],
  ["Смерч", 9, [{ k: "dmg", n: 8 }, { k: "again" }]],
  ["Шторм", 10, [{ k: "direct", n: 8 }]],
  ["Цепная молния", 12, [{ k: "direct", n: 6 }, { k: "dmg", n: 6 }]],
  ["Небесный престол", 13, [{ k: "tower", n: 8 }, { k: "again" }]],
];

const EARTH_CARDS: Raw[] = [
  ["Камень", 1, [{ k: "wall", n: 3 }]],
  ["Глина", 2, [{ k: "wall", n: 4 }]],
  ["Насыпь", 3, [{ k: "wall", n: 6 }]],
  ["Камнепад", 4, [{ k: "dmg", n: 5 }]],
  ["Рудник", 5, [{ k: "src", el: 3, n: 1 }]],
  ["Крепостная стена", 6, [{ k: "wall", n: 10 }]],
  ["Землетрясение", 6, [{ k: "wallDmg", n: 10 }]],
  ["Корни", 7, [{ k: "wall", n: 6 }, { k: "tower", n: 3 }]],
  ["Оползень", 9, [{ k: "dmg", n: 12 }, { k: "wall", n: -3 }]],
  ["Твердыня", 10, [{ k: "wall", n: 15 }]],
  ["Горный хребет", 12, [{ k: "wall", n: 12 }, { k: "tower", n: 6 }]],
  ["Сердце горы", 15, [{ k: "srcAll", n: 1 }]],
];

/** Карты Времени: цена — столько эссенции каждой из четырёх стихий. */
const TIME_CARDS: Raw[] = [
  ["Миг", 1, [{ k: "tower", n: 3 }, { k: "again" }]],
  ["Случай", 1, [{ k: "chance" }]],
  ["Ускорение", 1, [{ k: "hasten" }, { k: "again" }]],
  ["Песочные часы", 2, [{ k: "income" }, { k: "again" }]],
  ["Круговорот", 2, [{ k: "balance" }, { k: "again" }]],
  ["Откат", 2, [{ k: "rewind" }]],
  ["Старение", 2, [{ k: "oppSrcMax", n: 1 }]],
  ["Остановка времени", 3, [{ k: "skip" }]],
];

export const CARDS: Card[] = [];
for (const [el, list] of [
  [FIRE, FIRE_CARDS],
  [WATER, WATER_CARDS],
  [AIR, AIR_CARDS],
  [EARTH, EARTH_CARDS],
  [TIME, TIME_CARDS],
] as [El, Raw[]][]) {
  // Внутри стихии карты идут по возрастанию цены; номер карты = её место в колоде.
  for (const [name, cost, ops] of [...list].sort((a, b) => a[1] - b[1])) CARDS.push({ id: CARDS.length, name, el, cost, ops });
}

// ───────────────────────────── События Времени ─────────────────────────────

export type GameEvent = {
  id: number;
  name: string;
  /** Эпоха: действует до следующего события — карты этой стихии дешевле на 2. */
  era?: Base;
  /** Мгновенный эффект для обоих игроков. */
  ops?: Op[];
  /** Особые события. */
  special?: "drought" | "shuffleHands";
  text: string;
};

export const EVENTS: GameEvent[] = [
  { id: 0, name: "Эпоха огня", era: 0, text: "До следующего события карты огня стоят на 2 дешевле." },
  { id: 1, name: "Эпоха воды", era: 1, text: "До следующего события карты воды стоят на 2 дешевле." },
  { id: 2, name: "Эпоха воздуха", era: 2, text: "До следующего события карты воздуха стоят на 2 дешевле." },
  { id: 3, name: "Эпоха земли", era: 3, text: "До следующего события карты земли стоят на 2 дешевле." },
  { id: 4, name: "Прилив времени", ops: [{ k: "essAll", n: 2 }], text: "Оба игрока получают по 2 эссенции каждой стихии." },
  { id: 5, name: "Звездопад", ops: [{ k: "bothTowers", n: -4 }], text: "Обе башни теряют 4." },
  { id: 6, name: "Оттепель", ops: [{ k: "bothTowers", n: 4 }], text: "Обе башни получают +4." },
  { id: 7, name: "Сдвиг земли", ops: [{ k: "bothWalls", n: 6 }], text: "Обе стены теряют 6." },
  { id: 8, name: "Затмение", ops: [{ k: "oppEssOwn", n: 3 }], text: "Каждый теряет 3 эссенции стихии своей башни." },
  { id: 9, name: "Равноденствие", ops: [{ k: "srcLow", els: [0, 1, 2, 3], n: 1 }], text: "У каждого самый слабый источник +1." },
  { id: 10, name: "Безвременье", special: "drought", text: "В следующий ход каждого источники не дают дохода." },
  { id: 11, name: "Ветер перемен", special: "shuffleHands", text: "Оба игрока сбрасывают руку и набирают новую." },
];

/** Событие наступает каждые EVENT_EVERY ходов (по ходу каждого игрока = 2 хода). */
export const EVENT_EVERY = 4;

// ───────────────────────────── Описания ─────────────────────────────

function signed(n: number) {
  return n > 0 ? `+${n}` : `−${-n}`;
}

export function describeOp(op: Op): string {
  switch (op.k) {
    case "dmg":
      return `Урон ${op.n}`;
    case "direct":
      return `Прямой урон ${op.n} — по башне в обход стены`;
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
      return `Свой источник ${EL_GEN[op.el]} ${signed(op.n)}`;
    case "srcLow":
      return op.els.length === 4
        ? `Самый слабый свой источник ${signed(op.n)}`
        : `Свой источник ${op.els.map((e) => EL_GEN[e]).join(" или ")} ${signed(op.n)} — тот, что слабее`;
    case "srcAll":
      return `Все четыре своих источника ${signed(op.n)}`;
    case "oppSrcOwn":
      return `Источник соперника стихии его башни −${op.n}`;
    case "oppSrcMax":
      return `Самый сильный источник соперника −${op.n}`;
    case "ess":
      return `Эссенция ${EL_GEN[op.el]} ${signed(op.n)}`;
    case "essAll":
      return `Эссенция каждой стихии ${signed(op.n)}`;
    case "oppEssOwn":
      return `Соперник теряет ${op.n} эссенции стихии своей башни`;
    case "steal":
      return `Забрать у соперника по ${op.n} эссенции каждой стихии`;
    case "freeze":
      return "Соперник не получает доход в начале следующего хода";
    case "skip":
      return "Соперник пропускает следующий ход";
    case "oppDiscard":
      return "Соперник сбрасывает случайную карту";
    case "again":
      return "Ещё ход";
    case "income":
      return "Ваши источники срабатывают ещё раз";
    case "phoenix":
      return `Если своя башня ниже ${op.below} — башня +${op.n}`;
    case "rewind":
      return "Вернуть башне и стене урон, полученный за прошлый ход соперника";
    case "balance":
      return "Ваши эссенции делятся поровну между четырьмя стихиями (остаток сгорает)";
    case "chance":
      return "Сыграть бесплатно верхнюю карту колоды";
    case "hasten":
      return "Следующее событие Времени наступает сейчас";
  }
}

export function describe(card: Card): string[] {
  return card.ops.map(describeOp);
}

export function costText(card: Card): string {
  return card.el === TIME ? `${card.cost} каждой стихии` : `${card.cost} ${EL_GEN[card.el]}`;
}
