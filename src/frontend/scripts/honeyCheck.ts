// Проверки правил «Медового боя». Запуск: node scripts/run-bot-sim.mjs --honey-check (входит в npm run test:bot).
import { BOMB, BEE, COMB, CONE, DEFAULT_PARAMS, EMPTY, FLOWER, HIVE, HONEY, N, W, freshBoard, isLegal, legalMoves, newGame, play, type Game } from "../src/lib/honey/engine";
import { chooseMove } from "../src/lib/honey/bot";

let fails = 0;
const eq = (got: unknown, want: unknown, name: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(got)} != ${JSON.stringify(want)}`}`);
};
function rng(seed: number) { let x = seed || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; }; }

/** Поле-шахматка из цветков и пчёл (готовых рядов нет), очередь — соты и шишки вперемешку. */
function blank(): Game {
  const g = newGame(rng(1), { ...DEFAULT_PARAMS, cascade: 1, secondShield: 0 });
  for (let i = 0; i < N; i++) g.board[i] = (Math.floor(i / W) + (i % W)) % 2 === 0 ? FLOWER : BEE;
  // очередь так, чтобы новые фишки не складывали рядов: чередуем соты/шишки по высоте
  g.queue = g.queue.map((_, c) => Array.from({ length: W }, (_, k) => ((c + k) % 2 ? COMB : CONE)));
  return g;
}

// 1. Стартовое поле
let ok = true;
for (let s = 1; s <= 200; s++) {
  const b = freshBoard(rng(s));
  if (legalMoves(b).length === 0) ok = false;
  for (let i = 0; i < N; i++) {
    const c = i % W;
    if (c >= 2 && b[i] === b[i - 1] && b[i] === b[i - 2]) ok = false;
    if (i >= 2 * W && b[i] === b[i - W] && b[i] === b[i - 2 * W]) ok = false;
  }
}
eq(ok, true, "стартовое поле: нет готовых рядов, есть хотя бы один ход (200 полей)");

// 2. Ход мёдом: три в ряд — урон 3
let g = blank();
// ряд 6 (нижний): H H _ H  ← поставить мёд и сдвинуть
const r6 = 6 * W;
g.board[r6] = HONEY; g.board[r6 + 1] = HONEY; g.board[r6 + 3] = HONEY;
eq(isLegal(g.board, r6 + 2, r6 + 3), true, "сдвиг, складывающий три в ряд, — допустимый ход");
eq(isLegal(g.board, r6 + 4, r6 + 5), false, "сдвиг без ряда — недопустим");
let gain = play(g, { a: r6 + 2, b: r6 + 3 });
eq([gain.tiles[HONEY] >= 3, g.p[1].hp <= DEFAULT_PARAMS.hp - 3, g.turn], [true, true, 1], "три мёда — урон 3 сопернику, ход переходит");

// 3. Щит поглощает мёд, шишка ломает щит по 2
g = blank();
g.p[1].shield = 4;
g.board[r6] = CONE; g.board[r6 + 1] = CONE; g.board[r6 + 3] = CONE;
gain = play(g, { a: r6 + 2, b: r6 + 3 });
eq(gain.tiles[CONE] >= 3 && g.p[1].shield === 0 && g.p[1].hp < DEFAULT_PARAMS.hp, true, "шишки: щит 4 сломан двумя, третья бьёт по здоровью");

// 4. Ряд из 4 — бомба и доп. ход
g = blank();
g.board[r6] = HONEY; g.board[r6 + 1] = HONEY; g.board[r6 + 2] = HONEY; g.board[r6 + 4] = HONEY;
gain = play(g, { a: r6 + 3, b: r6 + 4 });
eq([gain.specials, g.board.some((t) => t >= BOMB && t < HIVE), g.turn, g.last?.extra], [1, true, 0, true], "ряд из 4 — бомба и ещё один ход");

// 5. Ряд из 5 — улей; улей с фишкой снимает весь её цвет
g = blank();
for (const c of [0, 1, 3, 4]) g.board[r6 + c] = HONEY;
g.board[r6 + 2] = BEE;
g.board[5 * W + 2] = HONEY; // сверху над пустым местом
play(g, { a: 5 * W + 2, b: r6 + 2 });
const hiveAt = g.board.indexOf(HIVE);
eq(hiveAt >= 0, true, "ряд из 5 — улей");
g.turn = 0; g.extraUsed = true;
const nb = hiveAt % W < W - 1 ? hiveAt + 1 : hiveAt - 1;
const colorNb = g.board[nb] % 5;
const before = g.board.filter((t) => t >= 0 && t < HIVE && t % 5 === colorNb).length;
gain = play(g, { a: hiveAt, b: nb });
eq(gain.tiles[colorNb] >= before, true, "улей снимает все фишки цвета соседа");

// 6. Заряд роя
g = blank();
g.p[0].charge = DEFAULT_PARAMS.swarmAt - 1;
g.p[1].shield = 5;
g.board[r6] = BEE; g.board[r6 + 1] = BEE; g.board[r6 + 3] = BEE;
gain = play(g, { a: r6 + 2, b: r6 + 3 });
eq([gain.swarms, g.p[1].hp, g.p[1].shield], [1, DEFAULT_PARAMS.hp - DEFAULT_PARAMS.swarmDmg, 5], "рой бьёт в обход щита");

// 7. Видимая очередь — падает именно то, что показано
g = blank();
g.queue[0] = [HONEY, BEE, COMB, CONE, BEE, COMB, CONE];
g.board[r6] = FLOWER; g.board[5 * W] = FLOWER; g.board[3 * W] = FLOWER;
g.board[4 * W] = BEE;
play(g, { a: 3 * W, b: 4 * W }); // три цветка в столбце 0
eq([g.board[0], g.board[W], g.board[2 * W]].includes(EMPTY), false, "после хода поле без дыр");
eq(g.queue[0].length, W, "очередь столбца пополняется до 7");

// 8. Боты: партии заканчиваются, ходы допустимы
let finished = 0;
for (let i = 0; i < 60; i++) {
  const gg = newGame(rng(100 + i));
  let guard = 0;
  while (gg.winner === -1 && guard++ < 200) play(gg, chooseMove(gg, { level: i % 3 === 0 ? "hard" : i % 3 === 1 ? "medium" : "easy", seed: i * 7 + guard, samples: 2 }));
  if (gg.winner !== -1) finished++;
}
eq(finished, 60, "60 партий ботов — все заканчиваются");

console.log(fails ? `\n${fails} FAIL` : "\nВсе проверки «Медового боя» прошли");
if (fails) process.exit(1);
