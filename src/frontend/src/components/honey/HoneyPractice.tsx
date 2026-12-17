/**
 * «Медовый бой» — дуэль «три в ряд» на одном поле. Тренировка с ИИ, без ставок.
 * Тот же компонент собирается в отдельную страницу для пробы (scripts/honey-page.mjs).
 */
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import type { Level } from "../../lib/honey/bot";
import { adjacent, BEE, cloneGame, DEFAULT_PARAMS, HIVE, isLegal, N, newGame, play, TILE_NAME, TILE_TEXT, W, type Game, type Gain, type Move } from "../../lib/honey/engine";
import { TileIcon } from "./HoneyIcon";
import "./honey.css";

const P = DEFAULT_PARAMS;
const LEVELS: { id: Level; name: string; about: string }[] = [
  { id: "easy", name: "Медвежонок", about: "Ходит почти наугад" },
  { id: "medium", name: "Пасечник", about: "Берёт лучший ход на сейчас" },
  { id: "hard", name: "Старый медведь", about: "Смотрит, что вы ответите" },
];

function cryptoRand() {
  const buf = new Uint32Array(1);
  return () => {
    crypto.getRandomValues(buf);
    return buf[0] / 4294967296;
  };
}

declare global {
  // Отдельная страница кладёт сюда код потока ИИ; на сайте поток собирает Vite.
  var __HONEY_WORKER_SRC: string | undefined;
}

function makeWorker(): Worker {
  if (globalThis.__HONEY_WORKER_SRC) {
    const url = URL.createObjectURL(new Blob([globalThis.__HONEY_WORKER_SRC], { type: "text/javascript" }));
    return new Worker(url);
  }
  return new Worker(new URL("../../lib/honey/worker.ts", import.meta.url), { type: "module" });
}

function useBot() {
  const worker = useRef<Worker | null>(null);
  const waiting = useRef(new Map<number, (r: { move?: Move; error?: string }) => void>());
  const seq = useRef(0);
  useEffect(() => {
    const w = makeWorker();
    w.onmessage = (e: MessageEvent<{ id: number; move?: Move; error?: string }>) => {
      waiting.current.get(e.data.id)?.(e.data);
      waiting.current.delete(e.data.id);
    };
    worker.current = w;
    return () => w.terminate();
  }, []);
  return (g: Game, level: Level) =>
    new Promise<Move>((resolve, reject) => {
      const id = ++seq.current;
      waiting.current.set(id, (r) => (r.move ? resolve(r.move) : reject(new Error(r.error ?? "bot"))));
      const { rand: _r, ...plain } = g;
      worker.current?.postMessage({ id, game: plain, level });
    });
}

function gainText(g: Gain): string {
  const parts: string[] = [];
  if (g.dmg) parts.push(`урон ${g.dmg}`);
  if (g.shieldBroken) parts.push(`щит соперника −${g.shieldBroken}`);
  if (g.shield) parts.push(`свой щит +${g.shield}`);
  if (g.heal) parts.push(`здоровье +${g.heal}`);
  if (g.swarms) parts.push(g.swarms > 1 ? `рой ×${g.swarms}!` : "рой!");
  if (g.cascade) parts.push(`каскад ${g.cascade}`);
  return parts.join(" · ") || "без эффекта";
}

export function HoneyPractice({ onExit }: { onExit?: () => void }) {
  const [level, setLevel] = useState<Level>("medium");
  const [g, setG] = useState<Game | null>(null);
  const [score, setScore] = useState({ win: 0, loss: 0 });

  if (g)
    return (
      <Board
        g={g}
        setG={setG}
        level={level}
        score={score}
        onExit={onExit}
        onFinish={(w) => setScore((s) => (w === 0 ? { ...s, win: s.win + 1 } : w === 1 ? { ...s, loss: s.loss + 1 } : s))}
        onAgain={() => setG(null)}
      />
    );

  return (
    <section className="hb" aria-labelledby="hb-title">
      <header className="hb-head">
        <div>
          <h1 id="hb-title" className="hb-title">
            Медовый бой
          </h1>
          <p className="hb-muted">Дуэль «три в ряд» на одном поле · тренировка с ИИ, без ставок</p>
        </div>
        {onExit && (
          <button className="hb-btn hb-quiet" onClick={onExit}>
            Выйти
          </button>
        )}
      </header>
      <div className="hb-rules">
        <p>
          <b>Поле одно на двоих, ходите по очереди.</b> Поменяйте местами две соседние фишки, чтобы сложить три в ряд. Всё собранное работает на вас — и то,
          что сложится каскадом (каскад — вполсилы).
        </p>
        <ul className="hb-legend">
          {[0, 1, 2, 3, 4].map((t) => (
            <li key={t}>
              <TileIcon t={t} size={28} />
              <span>
                <b>{TILE_NAME[t]}</b> — {TILE_TEXT[t].toLowerCase()}
                {t === BEE && `; ${P.swarmAt} пчёл — рой: ${P.swarmDmg} урона в обход щита`}
              </span>
            </li>
          ))}
        </ul>
        <p>
          <b>Особые фишки.</b> Четыре в ряд или уголок — бомба (взрыв 3×3). Пять в ряд — улей: поменяйте его с любой фишкой, и с поля уйдёт весь её цвет.
          Собрали особую фишку — ещё один ход.
        </p>
        <p>
          <b>Будущее видно.</b> Над каждым столбцом — три следующие фишки, которые упадут. Думайте, что откроете сопернику.
        </p>
        <p>
          <b>Победа:</b> здоровье соперника 0 (у каждого {P.hp}) или больше здоровья после {P.turns} ходов каждого. Второй игрок начинает со щитом {P.secondShield}.
        </p>
      </div>
      <h2 className="hb-h2">Соперник</h2>
      <div className="hb-choice" role="radiogroup" aria-label="Уровень ИИ">
        {LEVELS.map((l) => (
          <button key={l.id} type="button" role="radio" aria-checked={level === l.id} className={`hb-opt${level === l.id ? " is-on" : ""}`} onClick={() => setLevel(l.id)}>
            <b>{l.name}</b>
            <small>{l.about}</small>
          </button>
        ))}
      </div>
      <p>
        <button
          className="hb-btn hb-primary"
          onClick={() => {
            const rand = cryptoRand();
            const ng = newGame(rand);
            // Кто первый — по жребию: если ИИ, отдаём ему место 0.
            setG(rand() < 0.5 ? ng : swapSeats(ng));
          }}
        >
          Начать бой
        </button>
      </p>
    </section>
  );
}

/** Человек всегда место 0. Если первым ходит ИИ — ход у места 1, а щит второго — у человека. */
function swapSeats(g: Game): Game {
  const c = cloneGame(g);
  c.p = [
    { ...c.p[1] },
    { ...c.p[0] },
  ];
  c.turn = 1;
  return c;
}

function Board({
  g,
  setG,
  level,
  score,
  onExit,
  onFinish,
  onAgain,
}: {
  g: Game;
  setG: (g: Game) => void;
  level: Level;
  score: { win: number; loss: number };
  onExit?: () => void;
  onFinish: (w: number) => void;
  onAgain: () => void;
}) {
  const ask = useBot();
  const [sel, setSel] = useState<number | null>(null);
  const [thinking, setThinking] = useState(false);
  const [shake, setShake] = useState<number | null>(null);
  const [gen, setGen] = useState(0);
  const prevBoard = useRef<number[]>(g.board);
  const counted = useRef(false);
  const drag = useRef<{ i: number; x: number; y: number } | null>(null);
  const over = g.winner !== -1;
  const myTurn = !over && g.turn === 0;

  useEffect(() => {
    if (over && !counted.current) {
      counted.current = true;
      onFinish(g.winner);
    }
  }, [over, g.winner, onFinish]);

  const apply = (mv: Move) => {
    const c = cloneGame(g);
    prevBoard.current = g.board;
    play(c, mv);
    setSel(null);
    setGen((x) => x + 1);
    setG(c);
  };

  useEffect(() => {
    if (over || g.turn !== 1) return;
    let cancelled = false;
    setThinking(true);
    const t0 = Date.now();
    ask(g, level)
      .then((mv) => new Promise<Move>((r) => setTimeout(() => r(mv), Math.max(0, 900 - (Date.now() - t0)))))
      .then((mv) => !cancelled && apply(mv))
      .catch(() => {})
      .finally(() => !cancelled && setThinking(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g]);

  const tryMove = (a: number, b: number) => {
    if (!myTurn) return;
    if (!adjacent(a, b)) {
      setSel(b);
      return;
    }
    if (!isLegal(g.board, a, b)) {
      setShake(b);
      setTimeout(() => setShake(null), 350);
      setSel(null);
      return;
    }
    apply({ a, b });
  };

  const onDown = (i: number, e: RPointerEvent) => {
    if (!myTurn) return;
    drag.current = { i, x: e.clientX, y: e.clientY };
  };
  const onUp = (i: number, e: RPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!myTurn || !d) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (Math.hypot(dx, dy) > 18) {
      // свайп
      const r = Math.floor(d.i / W),
        c = d.i % W;
      const t = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? (c < W - 1 ? d.i + 1 : -1) : c > 0 ? d.i - 1 : -1) : dy > 0 ? (r < W - 1 ? d.i + W : -1) : r > 0 ? d.i - W : -1;
      if (t >= 0) tryMove(d.i, t);
      return;
    }
    if (sel === null) setSel(i);
    else if (sel === i) setSel(null);
    else tryMove(sel, i);
  };

  // Клавиши: стрелки двигают выбор, Enter/пробел — выбрать и поменять.
  const [cursor, setCursor] = useState(24);
  const onKey = (e: React.KeyboardEvent) => {
    const r = Math.floor(cursor / W),
      c = cursor % W;
    const move: Record<string, number> = { ArrowLeft: c > 0 ? -1 : 0, ArrowRight: c < W - 1 ? 1 : 0, ArrowUp: r > 0 ? -W : 0, ArrowDown: r < W - 1 ? W : 0 };
    if (e.key in move) {
      e.preventDefault();
      const next = cursor + move[e.key];
      if (sel !== null && next !== cursor) tryMove(sel, next);
      setCursor(next);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (sel === null) setSel(cursor);
      else if (sel === cursor) setSel(null);
      else tryMove(sel, cursor);
    } else if (e.key === "Escape") setSel(null);
  };

  const last = g.last;
  const me = g.p[0],
    ai = g.p[1];
  const changed = (i: number) => prevBoard.current[i] !== g.board[i];

  return (
    <section className="hb" aria-label="Медовый бой">
      <header className="hb-head">
        <div>
          <h1 className="hb-title">Медовый бой</h1>
          <p className="hb-muted">
            ИИ: {LEVELS.find((l) => l.id === level)?.name} · счёт {score.win}:{score.loss}
          </p>
        </div>
        <div className="hb-head-btns">
          <button className="hb-btn hb-quiet" onClick={onAgain}>
            {over ? "К выбору" : "Сдаться"}
          </button>
          {onExit && (
            <button className="hb-btn hb-quiet" onClick={onExit}>
              Выйти
            </button>
          )}
        </div>
      </header>

      <div className="hb-arena">
        <BearPanel name="ИИ" b={ai} left={P.turns - g.made[1]} active={!over && g.turn === 1} thinking={thinking} />

        <div className="hb-field">
          <div className="hb-queue" aria-label="Следующие фишки над столбцами">
            {Array.from({ length: W }, (_, c) => (
              <div key={c} className="hb-qcol">
                {g.queue[c]
                  .slice(0, P.preview)
                  .reverse()
                  .map((t, k) => (
                    <span key={k} className="hb-qtile" style={{ opacity: 0.45 + 0.2 * k }}>
                      <TileIcon t={t} size={20} />
                    </span>
                  ))}
              </div>
            ))}
          </div>
          <div
            className={`hb-grid${myTurn ? " is-mine" : ""}`}
            role="grid"
            aria-label="Поле 7 на 7"
            tabIndex={0}
            onKeyDown={onKey}
            onPointerLeave={() => (drag.current = null)}
          >
            {Array.from({ length: N }, (_, i) => {
              const t = g.board[i];
              const isLast = last && (last.a === i || last.b === i);
              const cls = [
                "hb-cell",
                sel === i && "is-sel",
                cursor === i && "is-cursor",
                isLast && "is-last",
                shake === i && "is-shake",
                t === HIVE && "is-hive",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <button
                  key={`${i}-${changed(i) ? gen : 0}`}
                  type="button"
                  role="gridcell"
                  tabIndex={-1}
                  className={`${cls}${changed(i) ? " is-new" : ""}`}
                  style={{ animationDelay: `${(Math.floor(i / W) * 25).toFixed(0)}ms` }}
                  aria-label={t === HIVE ? "Улей" : TILE_NAME[t % 5] + (t >= 5 && t < HIVE ? ", бомба" : "")}
                  onPointerDown={(e) => onDown(i, e)}
                  onPointerUp={(e) => onUp(i, e)}
                >
                  <TileIcon t={t} />
                </button>
              );
            })}
          </div>
        </div>

        <BearPanel name="Вы" b={me} left={P.turns - g.made[0]} active={myTurn} />
      </div>

      <p className="hb-status" aria-live="polite">
        {over ? (
          <b>{g.winner === 0 ? "Победа!" : g.winner === 1 ? "Поражение" : "Ничья"}</b>
        ) : myTurn ? (
          g.extraUsed ? (
            <b>Ещё один ход!</b>
          ) : (
            "Ваш ход: поменяйте две соседние фишки (нажатием или свайпом)"
          )
        ) : (
          "Ход ИИ…"
        )}
        {last && (
          <span className="hb-muted">
            {" "}
            · {last.by === 0 ? "Вы" : "ИИ"}: {gainText(last.gain)}
            {last.extra ? " · ещё ход" : ""}
          </span>
        )}
      </p>
      {over && (
        <p>
          <button className="hb-btn hb-primary" onClick={onAgain} autoFocus>
            Ещё бой
          </button>
        </p>
      )}
      <p className="hb-muted hb-small">Клавиатура: стрелки — курсор, Enter — выбрать, стрелка после выбора — поменять.</p>
    </section>
  );
}

function BearPanel({ name, b, left, active, thinking }: { name: string; b: { hp: number; shield: number; charge: number }; left: number; active: boolean; thinking?: boolean }) {
  return (
    <div className={`hb-bear${active ? " is-turn" : ""}`}>
      <div className="hb-bear-head">
        <b>{name}</b>
        {thinking && <span className="hb-dot" aria-hidden="true" />}
        <span className="hb-muted">ходов: {Math.max(0, left)}</span>
      </div>
      <div className="hb-meter" title={`Здоровье ${Math.max(0, b.hp)} из ${P.maxHp}`}>
        <i className="hb-hp" style={{ width: `${(100 * Math.max(0, b.hp)) / P.maxHp}%` }} />
        <span>
          Здоровье <b>{Math.max(0, b.hp)}</b>
        </span>
      </div>
      <div className="hb-row">
        <span className="hb-pill" title="Щит поглощает мёд; шишка ломает его по 2">
          <TileIcon t={2} size={18} /> щит <b>{b.shield}</b>
        </span>
        <span className="hb-pill hb-charge" title={`Рой при ${P.swarmAt} пчёлах`}>
          <TileIcon t={4} size={18} /> рой{" "}
          <span className="hb-bar">
            <i style={{ width: `${(100 * b.charge) / P.swarmAt}%` }} />
          </span>{" "}
          <b>
            {b.charge}/{P.swarmAt}
          </b>
        </span>
      </div>
    </div>
  );
}
