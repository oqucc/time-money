// Доля решений, где «Мастер» не согласен с «Любителем» (v1). Запуск: node scripts/run-bot-sim.mjs --fifth-decide [партий]
import { type Base } from "../src/lib/fifth/cards";
import { act, newGame } from "../src/lib/fifth/engine";
import { chooseAction, greedyAction } from "../src/lib/fifth/bot";
function rng(seed: number) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; }; }
const N = Number(process.argv[2] ?? 40);
const SAMPLES = Number(process.env.SAMPLES ?? 24);
let seed = 3, decisions = 0, disagree = 0;
for (let i = 0; i < N; i++) {
  const g = newGame([(i % 4) as Base, (Math.floor(i / 4) % 4) as Base], rng(seed++));
  while (g.winner === -1) {
    const a = greedyAction(g, true, 0);
    if (g.turn === 0) {
      const m = chooseAction(g, { level: "hard", budgetMs: 0, maxSamples: SAMPLES, seed: seed++ });
      decisions++;
      const id = (x: typeof a) => `${x.kind}${g.p[g.turn].hand[x.idx]}`;
      if (id(m) !== id(a)) disagree++;
    }
    act(g, a);
  }
}
console.log(`v1: решений ${decisions}; Мастер не согласен с Любителем: ${(100 * disagree / decisions).toFixed(1)}%`);
