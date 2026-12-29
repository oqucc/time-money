// Проверки правил «5-го элемента» v2. Запуск: node scripts/run-bot-sim.mjs --fifth2-check (входит в npm run test:bot).
import { CARDS, MARKET_POOL, REACTIONS, STARTER, describe } from "../src/lib/fifth2/cards";
import { act, allCards, DEFAULT_PARAMS, legalActions, newGame, nextEvent, type Game } from "../src/lib/fifth2/engine";
import { chooseAction, greedyAction } from "../src/lib/fifth2/bot";

let fails = 0;
const eq = (got: unknown, want: unknown, name: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(got)} != ${JSON.stringify(want)}`}`);
};
function rng(seed: number) { let x = seed || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; }; }
const byName = (n: string) => CARDS.find((c) => c.name === n && !c.starter)!.id;

/** Игрок 0 ходит, в руке нужные карты, событий не будет. */
function setup(els: [0 | 1 | 2 | 3, 0 | 1 | 2 | 3], hand: string[]): Game {
  const g = newGame(els, rng(1), DEFAULT_PARAMS, 0);
  g.toEvent = 99;
  g.turnNo = 2; // не первый ход
  g.p[0].hand = hand.map(byName);
  g.p[0].actions = 2;
  g.p[1].wall = 0;
  return g;
}
const play = (g: Game, i = 0) => act(g, { kind: "play", idx: i });

eq(MARKET_POOL.length, 48, "рынок: 4×10 карт стихий + 8 карт Времени");
eq(CARDS.every((c) => describe(c).length === c.ops.length), true, "у каждой карты есть описание каждого эффекта");
eq(REACTIONS.length, 6, "шесть реакций — по одной на пару стихий");

let g = newGame([0, 1], rng(2), DEFAULT_PARAMS, 0);
eq([g.p[0].hand.length, g.p[1].hand.length, allCards(g.p[0]).length], [5, 5, 10], "старт: рука 5 карт, колода 10");
eq(g.p[0].actions, DEFAULT_PARAMS.firstTurnActions, "у первого игрока в первый ход одно действие");
eq(g.p[1].ess[1] - g.p[0].ess[1], DEFAULT_PARAMS.secondBonus - 1, "второй игрок: +2 эссенции своей стихии (у первого — +1 доход источника своей стихии)");
eq(allCards(g.p[0]).every((id) => CARDS[id].starter && CARDS[id].el === 0), true, "стартовая колода — в стихии своей башни");

g = setup([3, 3], ["Искра", "Ледяная стрела"]);
play(g, 0);
eq(g.p[1].mark, 0, "атака огня оставляет след огня");
const before = g.p[1].tower;
play(g, 0);
// Ледяная стрела 5 → вода по земле ×1,25 = 6; Пар: прямой 5 (Время ×1).
eq([before - g.p[1].tower, g.p[1].mark], [6 + 5, null], "вода по следу огня — реакция «Пар»: +5 прямого урона, след снят");
eq(g.log.some((e) => e.t === "reaction" && e.r === 0), true, "реакция записана в журнал");

g = setup([3, 3], ["Искра", "Головня"]);
play(g, 0);
play(g, 0);
eq(g.p[1].mark, 0, "та же стихия реакцию не вызывает, след остаётся");

g = setup([3, 3], ["Искра"]);
play(g);
act(g, { kind: "end" }); // ход соперника
act(g, { kind: "end" }); // наш ход — след ещё держится
eq(g.p[1].mark, 0, "след держится до конца следующего хода ударившего");
act(g, { kind: "end" });
eq(g.p[1].mark, null, "потом след исчезает");

g = setup([0, 0], ["Искра", "Искра", "Искра"]);
act(g, { kind: "loan" });
eq(g.p[0].actions, 3, "долг времени: +1 действие сейчас");
eq(legalActions(g).some((a) => a.kind === "loan"), false, "занять можно раз за ход");
act(g, { kind: "end" });
act(g, { kind: "end" });
eq(g.p[0].actions, DEFAULT_PARAMS.actions - 1, "в следующий ход на одно действие меньше");

g = setup([0, 0], []);
const ev = nextEvent(g)!;
g.p[0].ess = [5, 5, 5, 5];
act(g, { kind: "hasten" });
eq(g.log.some((e) => e.t === "event" && e.ev === ev.id), true, "ускорение запускает ровно то событие, что было видно");

g = setup([0, 0], []);
g.p[0].ess = [20, 20, 20, 20];
const id = g.market[0];
const deckBefore = allCards(g.p[0]).length;
act(g, { kind: "buy", idx: 0 });
eq([allCards(g.p[0]).length, g.p[0].discard.includes(id), g.market[0] !== id], [deckBefore + 1, true, true], "покупка: карта в сброс, место рынка пополняется");

g = newGame([0, 0], rng(4), DEFAULT_PARAMS, 0);
g.p[0].actions = 2;
act(g, { kind: "burn", idx: 0 });
eq([allCards(g.p[0]).length, g.p[0].actions], [9, 1], "сжечь карту стоит действие и убирает её из колоды");
g.p[0].draw = g.p[0].draw.slice(0, 1); // колода 6 — меньше нельзя
g.p[0].hand.push(STARTER[0].strike);
eq(legalActions(g).some((a) => a.kind === "burn"), false, "сжигать нельзя, если в колоде останется меньше 7 карт");

// Боты: допустимые ходы, партии заканчиваются.
let finished = 0;
for (let i = 0; i < 200; i++) {
  const gg = newGame([(i % 4) as 0, ((i >> 2) % 4) as 0], rng(100 + i));
  let guard = 0;
  while (gg.winner === -1 && guard++ < 3000) act(gg, i % 10 === 0 ? chooseAction(gg, { level: "hard", maxSamples: 4, budgetMs: 0, seed: i }) : greedyAction(gg));
  if (gg.winner !== -1) finished++;
}
eq(finished, 200, "200 партий ботов — все заканчиваются");

console.log(fails ? `\n${fails} FAIL` : "\nВсе проверки v2 прошли");
if (fails) process.exit(1);
