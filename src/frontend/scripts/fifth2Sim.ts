// Прогон «5-го элемента» v2. Запуск: node scripts/run-bot-sim.mjs --fifth2 <режим> [партий] [JSON параметров]
// Режимы: greedy (жадный против жадного: баланс, длина, стратегии), duel (Мастер против Любителя), easy (Любитель против Новичка),
//         decide (доля решений, где Мастер не согласен с Любителем).
import { CARDS, EL_NAME, REACTIONS, TIME, type Base } from "../src/lib/fifth2/cards";
import { act, allCards, DEFAULT_PARAMS, newGame, type Params } from "../src/lib/fifth2/engine";
import { chooseAction, greedyAction, mcScores } from "../src/lib/fifth2/bot";

function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
}

const mode = process.argv[2] ?? "greedy";
const N = Number(process.argv[3] ?? 100);
const params: Params = { ...DEFAULT_PARAMS, ...(process.argv[4] ? JSON.parse(process.argv[4]) : {}) };
const SAMPLES = Number(process.env.SAMPLES ?? 24);
const DEPTH = Number(process.env.DEPTH ?? 2);

const pct = (x: number) => (100 * x).toFixed(1);
const wins = Array.from({ length: 4 }, () => Array(4).fill(0));
const games = Array.from({ length: 4 }, () => Array(4).fill(0));
let total = 0, firstWins = 0, turns = 0, seat0 = 0, decisions = 0, disagree = 0, close = 0, actionsTotal = 0;
const winBy: Record<string, number> = {};
const reactions = new Array(REACTIONS.length).fill(0);
let loans = 0, hastens = 0, burns = 0, buys = 0;
const style: Record<string, { w: number; n: number }> = {};
const bought = new Array(CARDS.length).fill(0), boughtWin = new Array(CARDS.length).fill(0);
let seed = 11;
const t0 = Date.now();

/** Стиль колоды в конце партии: моно (≥60% купленных — одна стихия), смешанная, «время». */
function deckStyle(ids: number[]): string {
  const cnt = [0, 0, 0, 0, 0];
  let n = 0;
  for (const id of ids) if (!CARDS[id].starter) { cnt[CARDS[id].el]++; n++; }
  if (n < 3) return "почти без покупок";
  const top = cnt.indexOf(Math.max(...cnt));
  if (cnt[top] / n >= 0.6) return top === TIME ? "время" : `моно-${EL_NAME[top].toLowerCase()}`;
  const used = cnt.slice(0, 4).filter((c) => c / n >= 0.2).length;
  return used >= 3 ? "три-четыре стихии" : "две стихии";
}

for (let i = 0; i < N; i++) {
  const a = (i % 4) as Base, b = (Math.floor(i / 4) % 4) as Base;
  const first = (Math.floor(i / 16) % 2) as 0 | 1;
  const g = newGame([a, b], rng(seed++), params, first);
  const boughtBy: [number[], number[]] = [[], []];
  while (g.winner === -1) {
    const pi = g.turn;
    let action;
    if (mode === "greedy") action = greedyAction(g);
    else if (mode === "duel") action = pi === 0 ? chooseAction(g, { level: "hard", budgetMs: 0, maxSamples: SAMPLES, depth: DEPTH, seed: seed++ }) : greedyAction(g);
    else if (mode === "easy") action = pi === 0 ? greedyAction(g) : chooseAction(g, { level: "easy", seed: seed++ });
    else {
      // decide: оба играют жадно, но в каждом решении спрашиваем и Мастера
      action = greedyAction(g);
      if (pi === 0) {
        const sc = mcScores(g, { level: "hard", maxSamples: SAMPLES, depth: DEPTH, seed: seed++ });
        if (sc.length > 1) {
          decisions++;
          const same = (x: typeof action, y: typeof action) => JSON.stringify(x) === JSON.stringify(y);
          if (!same(sc[0].a, action)) disagree++;
          if (Math.abs(sc[0].v - sc[1].v) < 2) close++;
        }
      }
    }
    if (action.kind === "buy") { boughtBy[pi].push(g.market[action.idx]); buys++; }
    if (action.kind === "loan") loans++;
    if (action.kind === "hasten") hastens++;
    if (action.kind === "burn") burns++;
    actionsTotal++;
    act(g, action);
  }
  for (const e of g.log) if (e.t === "reaction") reactions[e.r]++;
  total++; turns += g.turnNo;
  winBy[g.winBy!] = (winBy[g.winBy!] ?? 0) + 1;
  games[a][b]++;
  if (g.winner === 0) { wins[a][b]++; seat0++; }
  if (g.winner === 2) { wins[a][b] += 0.5; seat0 += 0.5; }
  if (g.winner === first) firstWins++;
  for (const pi of [0, 1] as const) {
    const s = deckStyle(allCards(g.p[pi]));
    style[s] ??= { w: 0, n: 0 };
    style[s].n++;
    if (g.winner === pi) style[s].w++;
    for (const id of boughtBy[pi]) { bought[id]++; if (g.winner === pi) boughtWin[id]++; }
  }
}

console.log(`v2 режим ${mode}, ${total} партий, ${((Date.now() - t0) / 1000).toFixed(0)} с, SAMPLES=${SAMPLES} DEPTH=${DEPTH}`);
if (mode === "duel") console.log(`Мастер (место 0) против Любителя: ${pct(seat0 / total)}% побед`);
if (mode === "easy") console.log(`Любитель (место 0) против Новичка: ${pct(seat0 / total)}% побед`);
if (mode === "decide") console.log(`Решений с выбором: ${decisions}; Мастер не согласен с Любителем: ${pct(disagree / decisions)}%; близких (разница < 2): ${pct(close / decisions)}%`);
console.log(`Первый ход: ${pct(firstWins / total)}%; средняя длина ${(turns / total / 2).toFixed(1)} ходов на игрока; действий за ход ${(actionsTotal / turns).toFixed(1)}`);
console.log("Как побеждали:", Object.entries(winBy).map(([k, v]) => `${k} ${pct(v / total)}%`).join(", "));
if (mode === "greedy") {
  for (let e = 0; e < 4; e++) {
    let w = 0, n = 0;
    for (let o = 0; o < 4; o++) { if (o === e) continue; w += wins[e][o] + (games[o][e] - wins[o][e]); n += games[e][o] + games[o][e]; }
    console.log(`  башня ${EL_NAME[e]}: ${pct(w / n)}% против других`);
  }
}
console.log("Реакции за партию:", REACTIONS.map((r, i) => `${r.name} ${(reactions[i] / total).toFixed(2)}`).join(", "));
console.log(`За партию: покупок ${(buys / total).toFixed(1)}, сожжено ${(burns / total).toFixed(1)}, займов ${(loans / total).toFixed(2)}, ускорений ${(hastens / total).toFixed(2)}`);
console.log("Стиль колоды: доля / % побед");
for (const [k, v] of Object.entries(style).sort((x, y) => y[1].n - x[1].n)) console.log(`  ${k.padEnd(20)} ${pct(v.n / (2 * total)).padStart(5)}%  ${pct(v.w / v.n).padStart(5)}%`);
if (process.env.CARDS) {
  console.log("Карты рынка: куплена (раз на партию) / % побед купившего");
  for (const c of CARDS) if (!c.starter) console.log(`  ${EL_NAME[c.el].padEnd(7)} ${c.name.padEnd(18)} ${String(c.cost).padStart(2)} ${(bought[c.id] / total).toFixed(2).padStart(5)} ${bought[c.id] ? pct(boughtWin[c.id] / bought[c.id]).padStart(5) : "  —  "}%`);
}
