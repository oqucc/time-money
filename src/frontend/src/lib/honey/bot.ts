/**
 * ИИ «Медового боя». Работает в браузере.
 * - «Новичок» — лучший ход на сейчас с шумом.
 * - «Любитель» — лучший ход на сейчас (средний по нескольким вариантам падения новых фишек).
 * - «Мастер» — смотрит и на ответ: что останется сопернику после хода (ход минус лучший ответ).
 * Будущие фишки неизвестны никому — бот каждый раз подставляет случайные.
 */
import { cloneGame, legalMoves, play, type Game, type Move } from "./engine";

export type Level = "random" | "easy" | "medium" | "hard";

function rng(seed: number) {
  let x = seed >>> 0 || 0x9e3779b9;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

/** Позиция глазами игрока pi. */
export function evaluate(g: Game, pi: 0 | 1): number {
  if (g.winner === pi) return 1000;
  if (g.winner === 1 - pi) return -1000;
  if (g.winner === 2) return 0;
  const P = g.params;
  const side = (i: 0 | 1) => {
    const b = g.p[i];
    return b.hp + 0.75 * b.shield + (0.75 * b.charge * P.swarmDmg) / P.swarmAt;
  };
  return side(pi) - side((1 - pi) as 0 | 1);
}

/** Сыграть ход на копии со своей случайностью и вернуть позицию. */
function after(g: Game, mv: Move, seed: number): Game {
  const c = cloneGame(g);
  c.rand = rng(seed);
  // Видимые фишки очереди оставляем, скрытые за ними — заново случайные.
  const k = g.params.preview;
  for (const q of c.queue) for (let i = k; i < q.length; i++) q[i] = Math.floor(c.rand() * 5);
  play(c, mv);
  return c;
}

/** Оценка хода: позиция после него; если ход остался за нами (доп. ход) — плюс лучший следующий. */
function quick(g: Game, mv: Move, seed: number, pi: 0 | 1): number {
  const c = after(g, mv, seed);
  if (c.winner === -1 && c.turn === pi) {
    let best = -Infinity;
    for (const m of legalMoves(c.board)) best = Math.max(best, evaluate(after(c, m, seed + 1), pi));
    return best;
  }
  return evaluate(c, pi);
}

export type BotOptions = { level: Level; samples?: number; width?: number; seed?: number };

export function chooseMove(g: Game, opt: BotOptions): Move {
  const pi = g.turn;
  const moves = legalMoves(g.board);
  if (moves.length === 1) return moves[0];
  const r = rng(opt.seed ?? Math.floor(Math.random() * 2 ** 32));
  if (opt.level === "random") return moves[Math.floor(r() * moves.length)];
  const S = opt.samples ?? (opt.level === "hard" ? 4 : 3);
  const seeds = Array.from({ length: S }, () => Math.floor(r() * 2 ** 32));
  const scored = moves.map((m) => {
    let v = 0;
    for (const s of seeds) v += quick(g, m, s, pi);
    return { m, v: v / S };
  });
  if (opt.level === "easy") {
    for (const x of scored) x.v += (r() - 0.5) * 16;
    scored.sort((a, b) => b.v - a.v);
    return scored[0].m;
  }
  scored.sort((a, b) => b.v - a.v);
  if (opt.level === "medium") return scored[0].m;
  // «Мастер»: ход минус лучший ответ соперника на том поле, что останется.
  const top = scored.slice(0, opt.width ?? 8);
  let best = top[0];
  let bestV = -Infinity;
  for (const x of top) {
    let v = 0;
    for (const s of seeds) {
      const c = after(g, x.m, s);
      if (c.winner !== -1) {
        v += evaluate(c, pi);
        continue;
      }
      if (c.turn === pi) {
        // доп. ход: берём лучший свой следующий по быстрой оценке
        let bv = -Infinity;
        for (const m of legalMoves(c.board)) bv = Math.max(bv, evaluate(after(c, m, s + 7), pi));
        v += bv;
        continue;
      }
      // соперник отвечает лучшим для себя ходом
      let worst = Infinity;
      for (const m of legalMoves(c.board)) worst = Math.min(worst, -quick(c, m, s + 13, c.turn));
      v += worst;
    }
    v /= S;
    if (v > bestV) {
      bestV = v;
      best = x;
    }
  }
  return best.m;
}
