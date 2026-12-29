/**
 * «5-й элемент» v2 — прототип: рынок стихий, реакции, долг времени, видимое будущее.
 * Тренировка с ИИ, без ставок. Тот же компонент собирается в отдельную страницу для пробы (scripts/fifth2-page.mjs).
 */
import { useEffect, useRef, useState } from "react";
import type { Level } from "../../lib/fifth2/bot";
import { CARDS, describe, EL_GEN, EL_NAME, EVENTS, REACTIONS, TIME, reactionOf, type Base, type Card } from "../../lib/fifth2/cards";
import {
  act,
  allCards,
  buyCost,
  canBuy,
  canBurn,
  canHasten,
  canLoan,
  cloneGame,
  DEFAULT_PARAMS,
  deckSize,
  newGame,
  nextEvent,
  type Action,
  type Game,
  type LogEntry,
} from "../../lib/fifth2/engine";
import { ElementIcon } from "../fifth/ElementIcon";
import "./fifth2.css";

const P = DEFAULT_PARAMS;
const LEVELS: { id: Level; name: string; about: string }[] = [
  { id: "easy", name: "Новичок", about: "Действует по первому впечатлению" },
  { id: "medium", name: "Любитель", about: "Лучшее действие на сейчас" },
  { id: "hard", name: "Мастер", about: "Просчитывает ход наперёд по сотням раскладов" },
];
const TOWERS: { el: Base; trait: string; plus: string }[] = [
  { el: 0, trait: "Ярость", plus: `Карты огня бьют на +${P.fireBonus}` },
  { el: 1, trait: "Жизнь", plus: `Карты воды строят на +${P.waterBonus}` },
  { el: 2, trait: "Простор", plus: `Рука на ${P.airHand} карту больше; огонь и вода бьют на +${P.airBonus}` },
  { el: 3, trait: "Стойкость", plus: `Стена ${P.earthWallStart} на старте, карты земли сильнее на +${P.earthBonus}` },
];

// ───────────── Открытые реакции: помнит этот браузер ─────────────
const DISC_KEY = "fifth2.discovered";
function loadDiscovered(): number[] {
  try {
    return JSON.parse(localStorage.getItem(DISC_KEY) ?? "[]");
  } catch {
    return [];
  }
}
function saveDiscovered(ids: number[]) {
  try {
    localStorage.setItem(DISC_KEY, JSON.stringify(ids));
  } catch {
    /* хранилище недоступно — открытия живут до перезагрузки */
  }
}

function cryptoRand() {
  const buf = new Uint32Array(1);
  return () => {
    crypto.getRandomValues(buf);
    return buf[0] / 4294967296;
  };
}

declare global {
  // Отдельная страница кладёт сюда код потока ИИ; на сайте поток собирает Vite.
  var __FIFTH2_WORKER_SRC: string | undefined;
}

function makeWorker(): Worker {
  if (globalThis.__FIFTH2_WORKER_SRC) {
    const url = URL.createObjectURL(new Blob([globalThis.__FIFTH2_WORKER_SRC], { type: "text/javascript" }));
    return new Worker(url);
  }
  return new Worker(new URL("../../lib/fifth2/worker.ts", import.meta.url), { type: "module" });
}

function useBot() {
  const worker = useRef<Worker | null>(null);
  const waiting = useRef(new Map<number, (r: { action?: Action; error?: string }) => void>());
  const seq = useRef(0);
  useEffect(() => {
    const w = makeWorker();
    w.onmessage = (e: MessageEvent<{ id: number; action?: Action; error?: string }>) => {
      waiting.current.get(e.data.id)?.(e.data);
      waiting.current.delete(e.data.id);
    };
    worker.current = w;
    return () => w.terminate();
  }, []);
  return (g: Game, level: Level) =>
    new Promise<Action>((resolve, reject) => {
      const id = ++seq.current;
      waiting.current.set(id, (r) => (r.action ? resolve(r.action) : reject(new Error(r.error ?? "bot"))));
      const { rand: _r, ...plain } = g;
      worker.current?.postMessage({ id, game: plain, level });
    });
}

// ───────────── Карта ─────────────

function F2Card({ card, price, can, sel, onClick, tag, hint }: { card: Card; price?: number; can?: boolean; sel?: boolean; onClick?: () => void; tag?: string; hint?: string }) {
  const body = (
    <>
      <span className="f2c-top">
        <ElementIcon el={card.el} size={14} />
        <span className="f2c-el">{EL_NAME[card.el]}</span>
        {price !== undefined && (
          <span className={`f2c-price${price < card.cost ? " is-cheap" : ""}`} title={card.el === TIME ? "Цена: столько эссенции каждой стихии" : `Цена в эссенции ${EL_GEN[card.el]}`}>
            {price}
            {card.el === TIME && <small>×4</small>}
          </span>
        )}
        {tag && <span className="f2c-tag">{tag}</span>}
      </span>
      <span className="f2c-name">{card.name}</span>
      <span className="f2c-text">
        {describe(card).map((t, i) => (
          <span key={i}>{t}</span>
        ))}
      </span>
      {hint && <span className="f2c-hint">{hint}</span>}
    </>
  );
  const cls = `f2c el-c-${card.el}${can === false ? " is-dim" : ""}${sel ? " is-sel" : ""}`;
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} aria-pressed={sel}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

const isAttack = (c: Card) => c.el !== TIME && c.ops.some((o) => o.k === "dmg" || o.k === "direct" || o.k === "wallDmg");

function LogLine({ e }: { e: LogEntry }) {
  const who = (p: 0 | 1) => (p === 0 ? "Вы" : "ИИ");
  switch (e.t) {
    case "play":
      return <>{who(e.p)}: «{CARDS[e.card].name}»</>;
    case "buy":
      return <>{e.p === 0 ? "Вы купили" : "ИИ купил"} «{CARDS[e.card].name}»</>;
    case "burn":
      return <>{e.p === 0 ? "Вы сожгли" : "ИИ сжёг"} «{CARDS[e.card].name}»</>;
    case "loan":
      return <>{e.p === 0 ? "Вы заняли" : "ИИ занял"} время: +1 действие сейчас, −1 в следующий ход</>;
    case "hasten":
      return <>{e.p === 0 ? "Вы ускорили" : "ИИ ускорил"} событие</>;
    case "reaction":
      return (
        <b className="f2-log-react">
          {who(e.p)}: реакция «{REACTIONS[e.r].name}» — {REACTIONS[e.r].text.toLowerCase()}
        </b>
      );
    case "event":
      return (
        <>
          Время: <b>{EVENTS[e.ev].name}</b> — {EVENTS[e.ev].text}
        </>
      );
    case "end":
      return <>{who(e.p)}: конец хода</>;
    case "skip":
      return <>{who(e.p)}: пропуск хода</>;
  }
}

// ───────────── Экран выбора ─────────────

export function Fifth2Practice({ onExit }: { onExit?: () => void }) {
  const [level, setLevel] = useState<Level>("medium");
  const [g, setG] = useState<Game | null>(null);
  const [score, setScore] = useState({ win: 0, loss: 0 });
  const [disc, setDisc] = useState<number[]>(loadDiscovered);

  const start = (el: Base) => {
    const rand = cryptoRand();
    const botEl = Math.floor(rand() * 4) as Base;
    setG(newGame([el, botEl], rand, DEFAULT_PARAMS, rand() < 0.5 ? 0 : 1));
  };
  const discover = (ids: number[]) =>
    setDisc((d) => {
      const n = [...new Set([...d, ...ids])];
      if (n.length !== d.length) saveDiscovered(n);
      return n;
    });

  if (g)
    return (
      <Board
        g={g}
        setG={setG}
        level={level}
        score={score}
        disc={disc}
        onDiscover={discover}
        onExit={onExit}
        onFinish={(won) => setScore((s) => (won ? { ...s, win: s.win + 1 } : { ...s, loss: s.loss + 1 }))}
        onAgain={() => setG(null)}
      />
    );

  return (
    <section className="f2" aria-labelledby="f2-title">
      <header className="f2-head">
        <div>
          <h1 id="f2-title" className="f2-title">
            5-й элемент <span className="f2-v">v2 · прототип</span>
          </h1>
          <p className="f2-muted">Тренировка с ИИ · без ставок</p>
        </div>
        {onExit && (
          <button className="f2-btn f2-quiet" onClick={onExit}>
            Выйти
          </button>
        )}
      </header>
      <div className="f2-rules">
        <p>
          <b>Колода растёт в бою.</b> У обоих одинаковые 10 слабых карт. Между вами — открытый рынок стихий: покупайте за эссенцию карты в свою колоду. Сильнее
          колода — сильнее следующие ходы.
        </p>
        <p>
          <b>Ход:</b> {P.actions} действия (сыграть карту или сжечь слабую), покупки — без ограничений, пока хватает эссенции. Рука и сыгранное уходят в сброс,
          набираете {P.hand} новых.
        </p>
        <p>
          <b>Реакции.</b> Атака оставляет на башне соперника след своей стихии. Ударьте по следу другой стихией — будет реакция. Какая — откройте сами.
        </p>
        <p>
          <b>Время.</b> Следующее событие видно заранее. Можно занять действие у следующего хода или ускорить событие, если оно вам на руку.
        </p>
        <p>
          <b>Победа:</b> разрушить башню соперника, достроить свою до {P.towerWin} или собрать по {P.quintWin} эссенции всех четырёх стихий.
        </p>
      </div>
      <Codex disc={disc} />
      <h2 className="f2-h2">Соперник</h2>
      <div className="f2-choice" role="radiogroup" aria-label="Уровень ИИ">
        {LEVELS.map((l) => (
          <button key={l.id} type="button" role="radio" aria-checked={level === l.id} className={`f2-opt${level === l.id ? " is-on" : ""}`} onClick={() => setLevel(l.id)}>
            <b>{l.name}</b>
            <small>{l.about}</small>
          </button>
        ))}
      </div>
      <h2 className="f2-h2">Ваша башня</h2>
      <div className="f2-choice f2-towers">
        {TOWERS.map((t) => (
          <button key={t.el} type="button" className={`f2-opt f2-tower el-c-${t.el}`} onClick={() => start(t.el)}>
            <span className="f2-tower-head">
              <ElementIcon el={t.el} size={26} />
              <span>
                <b>Башня {EL_GEN[t.el]}</b>
                <small>{t.trait}</small>
              </span>
            </span>
            <span>{t.plus}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Codex({ disc }: { disc: number[] }) {
  return (
    <details className="f2-codex">
      <summary>
        Гримуар реакций: открыто {disc.length} из {REACTIONS.length}
      </summary>
      <ul>
        {REACTIONS.map((r) => {
          const open = disc.includes(r.id);
          return (
            <li key={r.id} className={open ? "is-open" : undefined}>
              <span className="f2-pair">
                <ElementIcon el={r.a} size={16} />+<ElementIcon el={r.b} size={16} />
              </span>
              {open ? (
                <span>
                  <b>{r.name}</b> — {r.text}
                </span>
              ) : (
                <span className="f2-muted">ещё не открыта</span>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

// ───────────── Партия ─────────────

function Board({
  g,
  setG,
  level,
  score,
  disc,
  onDiscover,
  onExit,
  onFinish,
  onAgain,
}: {
  g: Game;
  setG: (g: Game) => void;
  level: Level;
  score: { win: number; loss: number };
  disc: number[];
  onDiscover: (ids: number[]) => void;
  onExit?: () => void;
  onFinish: (won: boolean) => void;
  onAgain: () => void;
}) {
  const ask = useBot();
  const [sel, setSel] = useState<number | null>(null);
  const [thinking, setThinking] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const counted = useRef(false);
  const seenLog = useRef(g.log.length);
  const over = g.winner !== -1;
  const myTurn = !over && g.turn === 0;
  const me = g.p[0];
  const ai = g.p[1];

  useEffect(() => {
    if (over && !counted.current) {
      counted.current = true;
      onFinish(g.winner === 0);
    }
  }, [over, g.winner, onFinish]);

  // Новые реакции: вспышка и запись в гримуар.
  useEffect(() => {
    const fresh = g.log.slice(seenLog.current);
    seenLog.current = g.log.length;
    const rs = fresh.filter((e): e is Extract<LogEntry, { t: "reaction" }> => e.t === "reaction");
    if (rs.length) {
      const r = REACTIONS[rs[rs.length - 1].r];
      const isNew = !disc.includes(r.id);
      setFlash(`${isNew ? "Открыта реакция! " : ""}${r.name}`);
      onDiscover(rs.map((x) => x.r));
      const t = setTimeout(() => setFlash(null), 2200);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g]);

  // Ход ИИ — по одному действию, с паузой, чтобы было видно.
  useEffect(() => {
    if (over || g.turn !== 1) return;
    let cancelled = false;
    setThinking(true);
    const t0 = Date.now();
    ask(g, level)
      .then((a) => new Promise<Action>((r) => setTimeout(() => r(a), Math.max(0, 650 - (Date.now() - t0)))))
      .then((a) => {
        if (cancelled) return;
        const c = cloneGame(g);
        act(c, a);
        setG(c);
      })
      .catch(() => {
        if (cancelled) return;
        const c = cloneGame(g);
        act(c, { kind: "end" });
        setG(c);
      })
      .finally(() => !cancelled && setThinking(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g]);

  const doAct = (a: Action) => {
    const c = cloneGame(g);
    act(c, a);
    setSel(null);
    setG(c);
  };

  // Клавиши: 1–6 — карта, Enter — сыграть, B — сжечь, E — конец хода.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!myTurn || e.target instanceof HTMLInputElement) return;
      const n = Number(e.key);
      if (n >= 1 && n <= me.hand.length) setSel((s) => (s === n - 1 ? null : n - 1));
      else if (e.key === "Enter" && sel !== null && me.actions > 0) doAct({ kind: "play", idx: sel });
      else if ((e.key === "b" || e.key === "и") && sel !== null && canBurn(g)) doAct({ kind: "burn", idx: sel });
      else if (e.key === "e" || e.key === "у") doAct({ kind: "end" });
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  const selCard = sel !== null && me.hand[sel] !== undefined ? CARDS[me.hand[sel]] : null;
  const ev = nextEvent(g);
  const reactHint = (c: Card) => {
    if (!isAttack(c) || ai.mark === null) return undefined;
    const r = reactionOf(ai.mark, c.el as Base);
    if (!r) return undefined;
    return disc.includes(r.id) ? `Реакция: ${r.name}` : "Реакция: ???";
  };
  const recent = g.log.filter((e) => e.t !== "end").slice(-6).reverse();

  return (
    <section className="f2" aria-label="5-й элемент v2">
      <header className="f2-head">
        <div>
          <h1 className="f2-title">
            5-й элемент <span className="f2-v">v2</span>
          </h1>
          <p className="f2-muted">
            ИИ: {LEVELS.find((l) => l.id === level)?.name} · счёт {score.win}:{score.loss} · ход {Math.floor(g.turnNo / 2) + 1}
          </p>
        </div>
        <div className="f2-head-btns">
          <button className="f2-btn f2-quiet" onClick={onAgain}>
            Сдаться
          </button>
          {onExit && (
            <button className="f2-btn f2-quiet" onClick={onExit}>
              Выйти
            </button>
          )}
        </div>
      </header>

      <Panel g={g} pi={1} name="ИИ" thinking={thinking} />

      <div className="f2-time" aria-live="polite">
        <ElementIcon el={4} size={20} />
        <div>
          <div>
            {g.era !== null ? (
              <>
                Сейчас <b>эпоха {EL_GEN[g.era]}</b>: карты {EL_GEN[g.era]} на рынке дешевле на {P.eraDiscount}.{" "}
              </>
            ) : null}
            {ev && (
              <>
                Через {g.toEvent} {g.toEvent === 1 ? "ход" : "хода"}: <b>{ev.name}</b> — {ev.text}
              </>
            )}
          </div>
        </div>
        {myTurn && (
          <button className="f2-btn f2-small" disabled={!canHasten(g)} onClick={() => doAct({ kind: "hasten" })} title="Событие наступит сейчас">
            Ускорить · {P.hastenCost} каждой
          </button>
        )}
      </div>

      <div className="f2-market-wrap">
        <h2 className="f2-h3">
          Рынок стихий <small className="f2-muted">осталось в запасе: {g.marketDeck.length}</small>
        </h2>
        <div className="f2-market">
          {g.market.map((id, i) =>
            id < 0 ? (
              <div key={i} className="f2c is-empty" />
            ) : (
              <F2Card
                key={`${id}-${i}`}
                card={CARDS[id]}
                price={buyCost(g, CARDS[id])}
                can={canBuy(g, 0, CARDS[id])}
                onClick={myTurn && canBuy(g, 0, CARDS[id]) ? () => doAct({ kind: "buy", idx: i }) : undefined}
                tag={myTurn && canBuy(g, 0, CARDS[id]) ? "купить" : undefined}
              />
            ),
          )}
        </div>
      </div>

      <ul className="f2-log">
        {recent.map((e, i) => (
          <li key={g.log.length - i}>
            <LogLine e={e} />
          </li>
        ))}
      </ul>
      {flash && (
        <div className="f2-flash" role="status">
          {flash}
        </div>
      )}

      <Panel g={g} pi={0} name="Вы" />

      {over ? (
        <div className="f2-over" role="status">
          <h2 className="f2-h2">{g.winner === 0 ? "Победа" : g.winner === 1 ? "Поражение" : "Ничья"}</h2>
          <p>
            {g.winBy === "destroy" && (g.winner === 0 ? "Башня ИИ разрушена." : "Ваша башня разрушена.")}
            {g.winBy === "tower" && `Башня достроена до ${P.towerWin}.`}
            {g.winBy === "quint" && `Квинтэссенция: по ${P.quintWin} эссенции всех четырёх стихий.`}
            {g.winBy === "limit" && "Ходы закончились — побеждает более высокая башня."} Ходов: {Math.ceil(g.turnNo / 2)}.
          </p>
          <button className="f2-btn f2-primary" onClick={onAgain} autoFocus>
            Новая партия
          </button>
        </div>
      ) : (
        <>
          <div className="f2-bar">
            <span className="f2-status">
              {myTurn ? (
                <>
                  Ваш ход · действий: <b>{me.actions}</b>
                  {me.debt > 0 && <> · долг {me.debt}</>}
                </>
              ) : thinking ? (
                "ИИ думает…"
              ) : (
                "Ход ИИ"
              )}
            </span>
            <span className="f2-bar-btns">
              <button className="f2-btn f2-quiet" disabled={!myTurn || !canLoan(g)} onClick={() => doAct({ kind: "loan" })} title="+1 действие сейчас, −1 в следующий ход">
                Занять время
              </button>
              <button className="f2-btn f2-quiet" disabled={!myTurn || sel === null || !canBurn(g)} onClick={() => sel !== null && doAct({ kind: "burn", idx: sel })} title={`Убрать карту из колоды навсегда (колода не меньше ${P.minDeck})`}>
                Сжечь
              </button>
              <button className="f2-btn f2-primary" disabled={!myTurn || sel === null || me.actions <= 0} onClick={() => sel !== null && doAct({ kind: "play", idx: sel })}>
                {me.actions <= 0 && myTurn ? "Нет действий" : "Сыграть"}
              </button>
              <button className="f2-btn f2-end" disabled={!myTurn} onClick={() => doAct({ kind: "end" })}>
                Конец хода
              </button>
            </span>
          </div>
          <div className="f2-hand" aria-label="Ваши карты">
            {me.hand.map((id, i) => (
              <F2Card
                key={`${id}-${i}`}
                card={CARDS[id]}
                can={myTurn && me.actions > 0}
                sel={sel === i}
                tag={CARDS[id].starter ? "старт" : undefined}
                hint={reactHint(CARDS[id])}
                onClick={myTurn ? () => setSel(sel === i ? null : i) : undefined}
              />
            ))}
            {me.played.map((id, i) => (
              <div key={`p${i}`} className="f2-played">
                <F2Card card={CARDS[id]} tag="сыграна" />
              </div>
            ))}
          </div>
          {selCard && <p className="f2-muted f2-tip">Нажмите «Сыграть» или Enter · клавиши 1–{me.hand.length} выбирают карту, E — конец хода</p>}
        </>
      )}
      <p className="f2-muted f2-deck">
        Ваша колода: {deckSize(me)} карт (в доборе {me.draw.length}, в сбросе {me.discard.length}) · у ИИ {allCards(ai).length} карт, на руке {ai.hand.length}
      </p>
    </section>
  );
}

function Panel({ g, pi, name, thinking }: { g: Game; pi: 0 | 1; name: string; thinking?: boolean }) {
  const p = g.p[pi];
  const active = g.winner === -1 && g.turn === pi;
  return (
    <div className={`f2-panel el-c-${p.el}${active ? " is-turn" : ""}`}>
      <div className="f2-panel-head">
        <ElementIcon el={p.el} size={20} />
        <b>
          {name} · башня {EL_GEN[p.el]}
        </b>
        {thinking && <span className="f2-dot" aria-hidden="true" />}
        {p.mark !== null && (
          <span className={`f2-mark el-c-${p.mark}`} title="След стихии: удар другой стихией вызовет реакцию">
            след: <ElementIcon el={p.mark} size={14} /> {EL_NAME[p.mark].toLowerCase()}
          </span>
        )}
        {p.skip && <span className="f2-badge">пропустит ход</span>}
        {p.frozen && <span className="f2-badge">без дохода</span>}
        {p.debt > 0 && <span className="f2-badge">долг времени {p.debt}</span>}
      </div>
      <div className="f2-stats">
        <span className="f2-stat">
          <small>Башня</small>
          <b>{Math.max(0, p.tower)}</b>
          <span className="f2-meter">
            <i style={{ width: `${Math.min(100, (100 * Math.max(0, p.tower)) / P.towerWin)}%` }} />
          </span>
        </span>
        <span className="f2-stat">
          <small>Стена</small>
          <b>{p.wall}</b>
        </span>
        {[0, 1, 2, 3].map((e) => (
          <span key={e} className={`f2-ess el-c-${e}`} title={`Эссенция ${EL_GEN[e]}: ${p.ess[e]}, источник +${p.src[e]} за ход`}>
            <ElementIcon el={e as Base} size={15} />
            <b>{p.ess[e]}</b>
            <small>+{p.src[e]}</small>
          </span>
        ))}
      </div>
    </div>
  );
}
