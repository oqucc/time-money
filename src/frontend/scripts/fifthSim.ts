// Прогон баланса «5-го элемента». Запуск: node scripts/run-bot-sim.mjs --fifth [игр на пару] [режим: greedy|mc] [вариант]
import { CARDS, EL_NAME, type Base } from "../src/lib/fifth/cards";
import { act, newGame, DEFAULT_PARAMS, type Params } from "../src/lib/fifth/engine";
import { chooseAction, greedyAction } from "../src/lib/fifth/bot";

function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
}

const N = Number(process.argv[2] ?? 200);
const mode = process.argv[3] ?? "greedy";
const variant = process.argv[4] ?? "base";
const params: Params = JSON.parse(JSON.stringify(DEFAULT_PARAMS));
if (variant.includes("erode")) params.mult[1][3] = 125;
const ov = process.argv[5] ? JSON.parse(process.argv[5]) : {};
Object.assign(params, ov);
if (ov.multSet) for (const [r, c, v] of ov.multSet) params.mult[r][c] = v;

const wins = Array.from({ length: 4 }, () => Array(4).fill(0));
const games = Array.from({ length: 4 }, () => Array(4).fill(0));
let firstWins = 0, total = 0, plies = 0;
const winBy: Record<string, number> = {};
const played = new Array(CARDS.length).fill(0), playedWin = new Array(CARDS.length).fill(0);
const discarded = new Array(CARDS.length).fill(0);
let seed = 7;
const t0 = Date.now();
for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) for (let i = 0; i < N; i++) {
  const first = (i % 2) as 0 | 1;
  const g = newGame([a as Base, b as Base], rng(seed++), params, first);
  const plays: [number, number][] = [];
  while (g.winner === -1) {
    const pi = g.turn;
    const useMc = mode === "mc" || (mode === "duel" && pi === 0);
    if (mode === "easyduel" || mode === "harddual") {
      const a = pi === 0
        ? (mode === "harddual" ? chooseAction(g, { level: "hard", seed: seed++ }) : greedyAction(g, true, 0))
        : (mode === "harddual" ? greedyAction(g, true, 0) : chooseAction(g, { level: "easy", seed: seed++ }));
      const id2 = g.p[pi].hand[a.idx];
      if (a.kind === "play") plays.push([pi, id2]); else discarded[id2]++;
      act(g, a);
      continue;
    }
    const act0 = useMc ? chooseAction(g, { level: "medium", budgetMs: 0, maxSamples: Number(process.env.SAMPLES ?? 24), depth: process.env.DEPTH ? Number(process.env.DEPTH) : undefined, seed: seed++ }) : greedyAction(g, true, 0);
    const id = g.p[pi].hand[act0.idx];
    if (act0.kind === "play") plays.push([pi, id]); else discarded[id]++;
    act(g, act0);
  }
  total++; plies += g.plies;
  winBy[g.winBy!] = (winBy[g.winBy!] ?? 0) + 1;
  games[a][b]++;
  if (g.winner === 0) wins[a][b]++;
  if (g.winner === 2) wins[a][b] += 0.5;
  if (g.winner === first) firstWins++;
  for (const [pi, id] of plays) { played[id]++; if (pi === g.winner) playedWin[id]++; }
}
const pct = (x: number) => (100 * x).toFixed(1);
console.log(`режим ${mode}, вариант ${variant}, ${total} партий, ${((Date.now() - t0) / 1000).toFixed(0)} с`);
console.log("Матрица: % побед башни строки против башни столбца");
console.log("          " + EL_NAME.slice(0, 4).map((s) => s.padStart(8)).join(""));
for (let a = 0; a < 4; a++) console.log(EL_NAME[a].padEnd(10) + [0, 1, 2, 3].map((b) => pct(wins[a][b] / games[a][b]).padStart(8)).join(""));
for (let e = 0; e < 4; e++) {
  let w = 0, n = 0;
  for (let o = 0; o < 4; o++) { if (o === e) continue; w += wins[e][o] + (games[o][e] - wins[o][e]); n += games[e][o] + games[o][e]; }
  console.log(`${EL_NAME[e]}: ${pct(w / n)}% побед против других башен`);
}
if (mode === "duel" || mode === "easyduel" || mode === "harddual") { let w = 0, n = 0; for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) { w += wins[a][b]; n += games[a][b]; } console.log(`Монте-Карло (место 0) против жадного: ${pct(w / n)}% побед`); }
console.log(`Первый ход: ${pct(firstWins / total)}%; средняя длина ${(plies / total).toFixed(1)} ходов`);
console.log("Как побеждали:", Object.entries(winBy).map(([k, v]) => `${k} ${pct(v / total)}%`).join(", "));
console.log("Карты: сыграна (раз на партию) / доля в победах / сброшена");
const rows = CARDS.map((c) => ({ c, p: played[c.id] / total, w: played[c.id] ? playedWin[c.id] / played[c.id] : 0, d: discarded[c.id] / total }));
for (const r of rows) console.log(`${EL_NAME[r.c.el].padEnd(7)} ${r.c.name.padEnd(18)} ${String(r.c.cost).padStart(2)}  ${r.p.toFixed(2).padStart(5)}  ${pct(r.w).padStart(5)}%  ${r.d.toFixed(2).padStart(5)}`);
