// Проверки правил и бота (паритет с крейтом `ofc`). Запуск: node scripts/run-bot-sim.mjs --check
import { arrangeFantasy, applyMove, candidateMoves, emptyBoard, isFoul, qualifiesFantasy, scoreBoards, staysFantasy } from "../src/lib/ofcBot";
import type { Board } from "../src/lib/ofc";

const id = (s: string) => "23456789TJQKA".indexOf(s[0]) * 4 + "shdc".indexOf(s[1]);
const cs = (s: string) => s.split(" ").map(id);
const board = (t: string, m: string, b: string): Board => ({ top: cs(t), middle: cs(m), bottom: cs(b) });
let fails = 0;
const eq = (got: unknown, want: unknown, name: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(got)} != ${JSON.stringify(want)}`}`);
};

const a = board("Qh Qd 2c", "Ks Kc 7d 6d 3c", "Ah Ad As 8h 8d");
const b = board("Jh Td 2s", "Jc Jd 5s 4s 3s", "Tc Ts 9c 9s 4h");
const s = scoreBoards(a, b);
eq(s.lines, [1, 1, 1], "линии");
eq(s.scoop, 3, "скуп");
eq(s.royalties[0], [7, 0, 6], "роялти A");
eq(s.total, 19, "итог");
eq(scoreBoards(b, a).total, -19, "нулевая сумма");
const foul = board("Ah Ad Ac", "2s 3c 4d 5h 7s", "Ks Qd 8h 6c 9c");
eq(isFoul(foul), true, "фол");
eq(scoreBoards(a, foul).total, 19, "против фола");
eq(scoreBoards(foul, foul).total, 0, "оба фол");
eq(isFoul(board("Qh Qd Ah", "Qs Qc As 5d 3c", "Kh Kd Ks 2s 2d")), false, "верх QQA ≤ середина QQA53");
eq(isFoul(board("Qh Qd Kh", "Qs Qc Js 5d 3c", "Ah Ad As 2s 2d")), true, "верх QQK > середина QQJ");
eq(isFoul(board("5h 5d 5s", "Ks Kc Qs Qd 3c", "Ah Ad As 2s 2d")), true, "тройка над двумя парами");
eq([qualifiesFantasy(a), staysFantasy(a)], [true, false], "QQ → ФЛ, не остаётся");
eq(qualifiesFantasy(board("Jh Jd 2c", "Ks Kc 7d 6d 3c", "Ah Ad As 8h 8d")), false, "JJ — нет ФЛ");
eq(staysFantasy(board("4h 2d 3c", "Ks Kc 7d 6d 2c", "Ah Ad As Ac 8d")), true, "каре внизу — остаётся");

eq(candidateMoves(emptyBoard(), cs("As Kd Qh Jc Ts"), 0).length, 232, "ходов на первой улице");
eq(candidateMoves(board("2s", "3s 4s", "5s 6s"), cs("As Kd Qh"), 1).length, 27, "ходов на улице из трёх карт");

// Фэнтезиленд: 300 случайных рук по 14 карт — раскладка всегда без фола и ровно 13+1.
let flFouls = 0;
for (let i = 0; i < 300; i++) {
  const deck = Array.from({ length: 52 }, (_, k) => k).sort(() => Math.random() - 0.5).slice(0, 14);
  const m = arrangeFantasy(deck);
  const bd = applyMove(emptyBoard(), m);
  if (m.place.length !== 13 || m.discard.length !== 1 || bd.top.length !== 3 || isFoul(bd)) flFouls++;
}
eq(flFouls, 0, "ФЛ-раскладка: 300 рук без фола");
if (fails) process.exit(1);
