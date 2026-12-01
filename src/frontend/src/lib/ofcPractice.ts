/**
 * Тренировочная партия «Ананаса» против ИИ — целиком в браузере, без ставок.
 * Очерёдность и сдача повторяют канистру `game_pineapple`: фэнтезиленд получает
 * 14 карт сразу, обычные игроки ходят по очереди, первым — место без кнопки.
 * Место 0 — человек, место 1 — бот.
 */
import { CAPACITY, ROWS, type Board, type Row } from "./ofc";
import { boardCards, emptyBoard, placedCount, qualifiesFantasy, scoreBoards, staysFantasy, type Move, type Score } from "./ofcBot";

export type PracticeResult = {
  boards: [Board, Board];
  score: Score;
  fantasyNext: [boolean, boolean];
};

export type PracticeState = {
  hand: number;
  button: 0 | 1;
  deck: number[];
  pos: number;
  boards: [Board, Board];
  discards: [number[], number[]];
  pending: [number[] | null, number[] | null];
  street: [number, number];
  fantasy: [boolean, boolean];
  result: PracticeResult | null;
  /** Сумма очков человека за сессию. */
  total: number;
};

function shuffledDeck(): number[] {
  const a = Array.from({ length: 52 }, (_, i) => i);
  const r = new Uint32Array(52);
  crypto.getRandomValues(r);
  for (let i = 51; i > 0; i--) {
    const j = r[i] % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function newSession(): PracticeState {
  return startHand({
    hand: 0,
    button: 1,
    deck: [],
    pos: 0,
    boards: [emptyBoard(), emptyBoard()],
    discards: [[], []],
    pending: [null, null],
    street: [0, 0],
    fantasy: [false, false],
    result: null,
    total: 0,
  });
}

/** Новая раздача: кнопка переходит, фэнтезиленд — по итогам прошлой. */
export function startHand(s: PracticeState): PracticeState {
  const fantasy: [boolean, boolean] = s.result ? s.result.fantasyNext : s.fantasy;
  return deal({
    ...s,
    hand: s.hand + 1,
    button: s.hand === 0 ? s.button : ((1 - s.button) as 0 | 1),
    deck: shuffledDeck(),
    pos: 0,
    boards: [emptyBoard(), emptyBoard()],
    discards: [[], []],
    pending: [null, null],
    street: [0, 0],
    fantasy,
    result: null,
  });
}

const done = (s: PracticeState, seat: number) => placedCount(s.boards[seat]) === 13;

/** Сдать карты тем, кому они нужны сейчас (как `seats_to_deal` в канистре). */
function deal(s: PracticeState): PracticeState {
  const st = { ...s, pending: [...s.pending] as PracticeState["pending"] };
  const give = (seat: number, k: number) => {
    st.pending[seat] = st.deck.slice(st.pos, st.pos + k);
    st.pos += k;
  };
  for (const seat of [0, 1]) {
    if (st.fantasy[seat] && !st.pending[seat] && placedCount(st.boards[seat]) === 0 && st.street[seat] === 0) give(seat, 14);
  }
  const first = 1 - st.button;
  const order = [first, 1 - first];
  const candidates = order.filter((x) => !st.fantasy[x] && !done(st, x));
  if (candidates.length) {
    const actor = candidates.reduce((a, b) => (st.street[b] < st.street[a] ? b : a));
    const busyOther = order.some((o) => o !== actor && !st.fantasy[o] && st.pending[o]);
    if (!st.pending[actor] && !busyOther) give(actor, st.street[actor] === 0 ? 5 : 3);
  }
  return st;
}

export function discardCount(s: PracticeState, seat: number): number {
  const p = s.pending[seat];
  if (!p) return 0;
  return p.length === 5 ? 0 : 1;
}

/** Проверить и применить ход; при завершении обеих раскладок — подвести итог. */
export function play(s: PracticeState, seat: 0 | 1, m: Move): PracticeState {
  const hand = s.pending[seat];
  if (!hand) throw new Error("Сейчас не ваш ход");
  const need = discardCount(s, seat);
  const used = [...m.place.map((p) => p[0]), ...m.discard].sort((a, b) => a - b);
  if (m.discard.length !== need || used.join() !== hand.slice().sort((a, b) => a - b).join()) {
    throw new Error("Нужно разложить или сбросить каждую карту на руке");
  }
  const board: Board = { top: [...s.boards[seat].top], middle: [...s.boards[seat].middle], bottom: [...s.boards[seat].bottom] };
  for (const [c, r] of m.place) board[r as Row].push(c);
  if (ROWS.some((r) => board[r].length > CAPACITY[r])) throw new Error("В ряду нет места");

  const boards = [...s.boards] as [Board, Board];
  boards[seat] = board;
  const discards = [...s.discards] as [number[], number[]];
  discards[seat] = [...discards[seat], ...m.discard];
  const pending = [...s.pending] as PracticeState["pending"];
  pending[seat] = null;
  const street = [...s.street] as [number, number];
  street[seat] = s.fantasy[seat] ? 5 : street[seat] + 1;
  const next: PracticeState = { ...s, boards, discards, pending, street };

  if (done(next, 0) && done(next, 1)) {
    const score = scoreBoards(boards[0], boards[1]);
    const fantasyNext: [boolean, boolean] = [0, 1].map((x) =>
      s.fantasy[x] ? staysFantasy(boards[x]) : qualifiesFantasy(boards[x]),
    ) as [boolean, boolean];
    return { ...next, result: { boards, score, fantasyNext }, total: s.total + score.total };
  }
  return deal(next);
}

/** Что бот на месте `seat` имеет право знать. Сброс соперника и его закрытый фэнтезиленд — нет. */
export function botView(s: PracticeState, seat: 0 | 1 = 1) {
  const o = 1 - seat;
  const oppHidden = s.fantasy[o];
  const opp = oppHidden ? emptyBoard() : s.boards[o];
  return {
    me: s.boards[seat],
    meFantasy: s.fantasy[seat],
    hand: s.pending[seat] ?? [],
    discardCount: discardCount(s, seat),
    opp,
    oppHidden,
    oppFantasy: s.fantasy[o],
    known: [...boardCards(s.boards[seat]), ...(s.pending[seat] ?? []), ...s.discards[seat], ...boardCards(opp)],
  };
}
