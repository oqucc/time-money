// Прогон «Медового боя»: node scripts/run-bot-sim.mjs --honey <A> <B> [партий] [JSON параметров]; уровни easy|medium|hard.
import { DEFAULT_PARAMS, newGame, play, type Params } from "../src/lib/honey/engine";
import { chooseMove, type Level } from "../src/lib/honey/bot";
function rng(seed: number) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; }; }
const A = (process.argv[2] ?? "medium") as Level, B = (process.argv[3] ?? "medium") as Level;
const N = Number(process.argv[4] ?? 200);
const params: Params = { ...DEFAULT_PARAMS, ...(process.argv[5] ? JSON.parse(process.argv[5]) : {}) };
let aWins = 0, firstWins = 0, draws = 0, turns = 0, ko = 0, extras = 0, swarms = 0, hives = 0, seed = 5, hpLeft = 0;
const t0 = Date.now();
for (let i = 0; i < N; i++) {
  const g = newGame(rng(seed++), params);
  const aSeat = (i % 2) as 0 | 1; // A ходит первым в чётных партиях
  let moves = 0;
  while (g.winner === -1) {
    const lvl = g.turn === aSeat ? A : B;
    const mv = chooseMove(g, { level: lvl, seed: seed++ });
    const hive = g.board[mv.a] === 10 || g.board[mv.b] === 10;
    const gain = play(g, mv);
    moves++;
    if (hive) hives++;
    if (g.last?.extra) extras++;
    swarms += gain.swarms;
  }
  turns += moves;
  if (g.winner === 2) draws++;
  else {
    if (g.winner === aSeat) aWins++;
    if (g.winner === 0) firstWins++;
    if (g.p[1 - g.winner].hp <= 0) ko++;
    hpLeft += g.p[g.winner].hp;
  }
}
const pct = (x: number) => (100 * x / N).toFixed(1);
console.log(`${A} против ${B}: ${N} партий, ${((Date.now() - t0) / 1000).toFixed(0)} с`);
console.log(`Победы ${A}: ${pct(aWins + draws / 2)}% (ничьих ${pct(draws)}%); первый ход: ${pct(firstWins + draws / 2)}%`);
console.log(`Нокаут ${pct(ko)}%, по очкам ${pct(N - ko - draws)}%; ходов за партию ${(turns / N).toFixed(1)}; доп. ходов ${(extras / N).toFixed(1)}; роёв ${(swarms / N).toFixed(1)}; ульев ${(hives / N).toFixed(2)}; здоровья у победителя ${(hpLeft / (N - draws)).toFixed(1)}`);
