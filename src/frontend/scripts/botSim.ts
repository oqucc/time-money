// Проверка силы бота: уровни играют друг против друга. Запуск: node scripts/run-bot-sim.mjs
import { chooseMove, isFoul, type Level } from "../src/lib/ofcBot";
import { newSession, play, botView, startHand, type PracticeState } from "../src/lib/ofcPractice";

const BASE: Record<Level, number> = { easy: 0, medium: 450, hard: 1600 };
function match(a: Level, b: Level, hands: number, scale?: number) {
  let s: PracticeState = newSession();
  const levels: [Level, Level] = [a, b];
  let fouls = [0, 0], fl = [0, 0];
  let seed = 1;
  for (let h = 0; h < hands; h++) {
    if (h > 0) s = startHand(s);
    while (!s.result) {
      for (const seat of [0, 1] as const) {
        if (s.pending[seat]) {
          const v = botView(s, seat);
          s = play(s, seat, chooseMove({ ...v, level: levels[seat], budgetMs: scale === undefined ? undefined : BASE[levels[seat]] * scale, seed: seed++ }));
        }
      }
    }
    for (const x of [0, 1]) { if (isFoul(s.result.boards[x])) fouls[x]++; if (s.result.fantasyNext[x]) fl[x]++; }
  }
  return { a, b, hands, pointsA: s.total, perHand: (s.total / hands).toFixed(2), fouls, fantasy: fl };
}

const n = Number(process.argv[2] ?? 200);
const budget = process.argv[3] ? Number(process.argv[3]) : undefined; // доля от боевого бюджета времени
const only = process.argv[4]; // например: hard-medium
const pairs: [Level, Level][] = [["medium", "easy"], ["hard", "easy"], ["hard", "medium"]];
for (const [x, y] of pairs) if (!only || only === `${x}-${y}`) console.log(match(x, y, n, budget));
