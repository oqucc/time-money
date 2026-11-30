/**
 * Карты и правила OFC Pineapple на стороне браузера — повторяют крейт `ofc` канистры.
 * Нужны для подсказок при раскладке (сила ряда, роялти, предупреждение о фоле)
 * и для независимой проверки раздачи по опубликованным семенам.
 */

export type Row = "top" | "middle" | "bottom";
export const ROWS: Row[] = ["top", "middle", "bottom"];
export const CAPACITY: Record<Row, number> = { top: 3, middle: 5, bottom: 5 };

const RANKS = "23456789TJQKA";
export const rank = (id: number) => Math.floor(id / 4);
export const suit = (id: number) => id % 4;
export const SUIT_SYMBOL = ["♠", "♥", "♦", "♣"];
export const SUIT_NAME = ["spade", "heart", "diamond", "club"];
export const rankLabel = (id: number) => (RANKS[rank(id)] === "T" ? "10" : RANKS[rank(id)]);
export const cardText = (id: number) => `${RANKS[rank(id)]}${"shdc"[suit(id)]}`;

/** Категории: 0 старшая карта … 8 стрит-флеш. */
export type Value = { cat: number; ranks: number[] };

/** Оценить 3 или 5 карт. Неполный ряд (`partial`) — только пары, тройки, каре:
 * флеш и стрит возможны лишь в полном ряду. */
export function evaluate(cards: number[], partial = false): Value {
  const counts = new Array(13).fill(0);
  cards.forEach((c) => counts[rank(c)]++);
  const g: [number, number][] = [];
  for (let r = 0; r < 13; r++) if (counts[r]) g.push([counts[r], r]);
  g.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const ranks = g.map((x) => x[1]);
  if (cards.length === 3) return { cat: g[0][0] === 3 ? 3 : g[0][0] === 2 ? 1 : 0, ranks };
  const flush = !partial && cards.every((c) => suit(c) === suit(cards[0]));
  let straight: number | null = null;
  if (!partial && g.length === 5) {
    if (ranks[0] - ranks[4] === 4) straight = ranks[0];
    else if (ranks.join() === "12,3,2,1,0") straight = 3;
  }
  if (straight !== null && flush) return { cat: 8, ranks: [straight] };
  if (g[0][0] === 4) return { cat: 7, ranks };
  if (g[0][0] === 3 && g[1]?.[0] === 2) return { cat: 6, ranks };
  if (flush) return { cat: 5, ranks };
  if (straight !== null) return { cat: 4, ranks: [straight] };
  if (g[0][0] === 3) return { cat: 3, ranks };
  if (g[0][0] === 2 && g[1]?.[0] === 2) return { cat: 2, ranks };
  if (g[0][0] === 2) return { cat: 1, ranks };
  return { cat: 0, ranks };
}

export function compare(a: Value, b: Value): number {
  if (a.cat !== b.cat) return a.cat - b.cat;
  for (let i = 0; i < Math.min(a.ranks.length, b.ranks.length); i++) {
    if (a.ranks[i] !== b.ranks[i]) return a.ranks[i] - b.ranks[i];
  }
  return a.ranks.length - b.ranks.length;
}

const CAT_RU = ["Старшая карта", "Пара", "Две пары", "Тройка", "Стрит", "Флеш", "Фулл-хаус", "Каре", "Стрит-флеш"];
const CAT_EN = ["High card", "Pair", "Two pair", "Trips", "Straight", "Flush", "Full house", "Quads", "Straight flush"];
const RANK_RU = ["двоек", "троек", "четвёрок", "пятёрок", "шестёрок", "семёрок", "восьмёрок", "девяток", "десяток", "валетов", "дам", "королей", "тузов"];
const RANK_EN = ["twos", "threes", "fours", "fives", "sixes", "sevens", "eights", "nines", "tens", "jacks", "queens", "kings", "aces"];

export function valueName(v: Value, lang: string): string {
  const ru = lang === "ru";
  if (v.cat === 8 && v.ranks[0] === 12) return ru ? "Роял-флеш" : "Royal flush";
  if (v.cat === 1 || v.cat === 3) return `${(ru ? CAT_RU : CAT_EN)[v.cat]} ${(ru ? RANK_RU : RANK_EN)[v.ranks[0]]}`;
  return (ru ? CAT_RU : CAT_EN)[v.cat];
}

export function royalty(row: Row, cards: number[]): number {
  if (cards.length !== CAPACITY[row]) return 0;
  const v = evaluate(cards);
  const royal = v.cat === 8 && v.ranks[0] === 12;
  if (row === "top") return v.cat === 3 ? 10 + v.ranks[0] : v.cat === 1 && v.ranks[0] >= 4 ? v.ranks[0] - 3 : 0;
  if (row === "middle") return royal ? 50 : [0, 0, 0, 2, 4, 8, 12, 20, 30][v.cat];
  return royal ? 25 : [0, 0, 0, 0, 2, 4, 6, 10, 15][v.cat];
}

export type Board = Record<Row, number[]>;

/** Фол по уже заполненным рядам (частичную раскладку проверяем только для полных пар рядов). */
export function foulWarning(b: Board): "top" | "middle" | null {
  const full = (r: Row) => b[r].length === CAPACITY[r];
  if (full("top") && full("middle") && compare(evaluate(b.top), evaluate(b.middle)) > 0) return "top";
  if (full("middle") && full("bottom") && compare(evaluate(b.middle), evaluate(b.bottom)) > 0) return "middle";
  return null;
}

// ───────────────────────────── Проверка раздачи ─────────────────────────────

async function word(seed: Uint8Array, j: number, c: number): Promise<bigint> {
  const buf = new Uint8Array(40);
  buf.set(seed, 0);
  new DataView(buf.buffer).setUint32(32, j);
  new DataView(buf.buffer).setUint32(36, c);
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return new DataView(d.buffer).getBigUint64(0);
}

const U64_MAX = (1n << 64n) - 1n;

/** Повторить сдачу: тот же алгоритм, что `ofc::deal::draw` в канистре. */
export async function draw(seed: Uint8Array, dealt: number[], k: number): Promise<number[]> {
  const used = new Set(dealt);
  const rest: number[] = [];
  for (let id = 0; id < 52; id++) if (!used.has(id)) rest.push(id);
  const out: number[] = [];
  for (let j = 0; j < k; j++) {
    const n = BigInt(rest.length);
    const zone = U64_MAX - (((U64_MAX % n) + 1n) % n);
    let c = 0;
    let h = await word(seed, j, c);
    while (h > zone) h = await word(seed, j, ++c);
    out.push(rest.splice(Number(h % n), 1)[0]);
  }
  return out;
}

export type DealLike = { seat: number; dealt_before: number; seed: Uint8Array; cards: Uint8Array };

/** true — все карты раздачи получены из опубликованных семян честным алгоритмом. */
export async function verifyDeals(deals: DealLike[]): Promise<boolean> {
  const dealt: number[] = [];
  for (const d of deals) {
    if (d.dealt_before !== dealt.length || d.seed.length !== 32) return false;
    const cards = await draw(d.seed, dealt, d.cards.length);
    if (cards.some((c, i) => c !== d.cards[i])) return false;
    dealt.push(...cards);
  }
  return true;
}
