// Проверки правил «5-го элемента». Запускаются в CI через npm run test:bot.
import { CARDS, describe, EVENTS, type Base } from "../src/lib/fifth/cards";
import { act, cloneGame, DEFAULT_PARAMS, legalActions, newGame, type Game } from "../src/lib/fifth/engine";
import { chooseAction, greedyAction } from "../src/lib/fifth/bot";

let fails = 0;
const eq = (got: unknown, want: unknown, name: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(got)} != ${JSON.stringify(want)}`}`);
};
function rng(seed: number) { let x = seed || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; }; }
const byName = (n: string) => CARDS.find((c) => c.name === n)!.id;

/** Игра, где у игрока 0 в руке ровно нужная карта, много эссенции, событий не будет. */
function setup(els: [Base, Base], card: string): Game {
  const g = newGame(els, rng(1), DEFAULT_PARAMS, 0);
  g.toEvent = 99;
  g.p[0].hand[0] = byName(card);
  g.p[0].ess = [19, 19, 19, 19]; // меньше 20 — иначе это уже победа Квинтэссенцией
  return g;
}
const play = (g: Game) => act(g, { kind: "play", idx: 0 });

eq(CARDS.length, 56, "56 карт: 4×12 + 8 карт Времени");
eq(EVENTS.length, 12, "12 событий Времени");
eq(CARDS.every((c) => describe(c).length === c.ops.length), true, "у каждой карты есть описание каждого эффекта");

let g = setup([1, 1], "Ледяная стрела"); // вода по воде ×0,75; бонус воды только к постройке
play(g); eq([g.p[1].wall, g.p[1].tower], [10 - 3, 20 + 1], "урон 5 по башне своей стихии ×0,75 = 3 по стене; башня воды +1 в начале хода");
g = setup([0, 1], "Огненный шар"); // огонь +2, по воде ×1,5 → 18
play(g); eq([g.p[1].wall, g.p[1].tower], [0, 20 + 1 - 8], "огонь по воде: (10+2)×1,5 = 18; стена 10, башня −8 (вода +1 за ход)");
g = setup([2, 3], "Молния"); // воздух по земле ×0,75, прямой
play(g); eq(g.p[1].tower, 20 - 2, "прямой урон в обход стены: 3×0,75 = 2");
g = setup([3, 2], "Камнепад"); // земля +1, по воздуху ×1,5
play(g); eq(g.p[1].wall, 10 - 9, "земля по воздуху: (5+1)×1,5 = 9");
g = setup([0, 0], "Порыв");
eq(play(g), false, "«ещё ход» оставляет ход за игроком");
g = setup([0, 0], "Остановка времени"); play(g);
eq(g.turn, 0, "«Остановка времени»: соперник пропускает ход");
g = setup([0, 0], "Круговорот"); g.p[0].ess = [18, 2, 2, 4]; act(g, { kind: "play", idx: 0 });
eq(g.p[0].ess, [4, 4, 4, 4], "«Круговорот»: после оплаты по 2 (16+0+0+2 = 18) — по 4, остаток теряется");
g = newGame([0, 1], rng(3), DEFAULT_PARAMS, 0); g.p[0].ess = [19, 20, 20, 20]; g.p[0].src = [1, 0, 0, 0];
g.toEvent = 99;
act(g, { kind: "discard", idx: 0 }); // мы сбросили
act(g, { kind: "discard", idx: 0 }); // соперник сбросил; в начале нашего хода огонь +1 = 20
eq([g.winner, g.winBy], [0, "quint"], "Квинтэссенция засчитывается с дохода");
// Событие наступает каждые 4 хода.
g = newGame([0, 1], rng(5), DEFAULT_PARAMS, 0);
let events = 0;
for (let i = 0; i < 16 && g.winner === -1; i++) { act(g, { kind: "discard", idx: 0 }); }
events = g.log.filter((e) => e.t === "event").length;
eq(events >= 3, true, "события Времени наступают по таймеру");
// Бот не меняет настоящую игру и возвращает допустимый ход.
g = newGame([2, 3], rng(9), DEFAULT_PARAMS, 0);
const before = JSON.stringify(cloneGame(g).p);
const a = chooseAction(g, { level: "medium", budgetMs: 0, maxSamples: 6, seed: 1 });
eq(JSON.stringify(g.p), before, "бот не меняет состояние партии");
eq(legalActions(g).some((x) => x.kind === a.kind && g.p[0].hand[x.idx] === g.p[0].hand[a.idx]), true, "ход бота допустим");
// 300 партий жадный против жадного — без исключений, все заканчиваются.
let done = 0;
for (let i = 0; i < 300; i++) {
  const x = newGame([(i % 4) as Base, ((i >> 2) % 4) as Base], rng(100 + i), DEFAULT_PARAMS, (i % 2) as 0 | 1);
  while (x.winner === -1) act(x, greedyAction(x, false, 3, rng(i)));
  if (x.winner !== -1) done++;
}
eq(done, 300, "300 партий доиграны до конца");
if (fails) process.exit(1);
