import { useEffect, useRef, useState } from "react";
import type { Level } from "../../lib/fifth/bot";
import { CARDS, EL_GEN, EL_NAME, EVENTS, type Base } from "../../lib/fifth/cards";
import { act, canAfford, cloneGame, costOf, DEFAULT_PARAMS, newGame, type Action, type Game, type LogEntry } from "../../lib/fifth/engine";
import { ElementIcon } from "./ElementIcon";
import { CardBackFifth, FifthCard } from "./FifthCard";
import { FifthGallery } from "./FifthGallery";

const LEVELS: { id: Level; name: string; about: string }[] = [
  { id: "easy", name: "Новичок", about: "Выбирает ход по первому впечатлению и ошибается" },
  { id: "medium", name: "Любитель", about: "Без ошибок выбирает лучший ход на сейчас" },
  { id: "hard", name: "Мастер", about: "Просчитывает ответ соперника по сотням раздач" },
];

const P = DEFAULT_PARAMS;
const TOWERS: { el: Base; trait: string; plus: string; minus: string }[] = [
  { el: 0, trait: "Ярость", plus: `Карты огня бьют на +${P.fireBonus}`, minus: "Вода бьёт её ×1,5" },
  { el: 1, trait: "Жизнь", plus: `Башня +${P.waterRegen} каждый ход, карты воды строят на +${P.waterBonus}`, minus: "Огонь бьёт её ×1,5" },
  { el: 2, trait: "Катализ", plus: `Карты огня и воды сильнее на +${P.airBonus}`, minus: "Земля бьёт её ×1,5" },
  { el: 3, trait: "Стойкость", plus: `Стена ${P.earthWallStart} на старте, карты земли сильнее на +${P.earthBonus}`, minus: "Вода точит её ×1,25" },
];

function cryptoRand() {
  const buf = new Uint32Array(1);
  return () => {
    crypto.getRandomValues(buf);
    return buf[0] / 4294967296;
  };
}

function useFifthBot() {
  const worker = useRef<Worker | null>(null);
  const waiting = useRef(new Map<number, (r: { action?: Action; error?: string }) => void>());
  const seq = useRef(0);
  useEffect(() => {
    const w = new Worker(new URL("../../lib/fifth/worker.ts", import.meta.url), { type: "module" });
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
      const { rand: _rand, ...plain } = g;
      worker.current?.postMessage({ id, game: plain, level });
    });
}

/** Название карты в журнале: наведите или нажмите — покажется сама карта. */
function CardRef({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="card-ref" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="card-ref-name" aria-expanded={open} onClick={() => setOpen((o) => !o)} onBlur={() => setOpen(false)}>
        «{CARDS[id].name}»
      </button>
      {open && (
        <span className="card-ref-pop" role="tooltip">
          <FifthCard card={CARDS[id]} />
        </span>
      )}
    </span>
  );
}

function LogLine({ e }: { e: LogEntry }) {
  const who = (p: 0 | 1) => (p === 0 ? "Вы" : "ИИ");
  switch (e.t) {
    case "play":
      return (
        <>
          {who(e.p)}: {e.free ? "«Случай» разыграл" : "сыграл"} <CardRef id={e.card} />
        </>
      );
    case "discard":
      return (
        <>
          {who(e.p)}: сбросил <CardRef id={e.card} />
        </>
      );
    case "event":
      return (
        <>
          Событие: <b>{EVENTS[e.ev].name}</b> — {EVENTS[e.ev].text}
        </>
      );
    case "skip":
      return <>{who(e.p)}: пропуск хода</>;
  }
}

export function FifthPractice({ onExit }: { onExit: () => void }) {
  const [level, setLevel] = useState<Level>("medium");
  const [g, setG] = useState<Game | null>(null);
  const [score, setScore] = useState({ win: 0, loss: 0 });
  const [gallery, setGallery] = useState(false);

  const start = (el: Base) => {
    const rand = cryptoRand();
    const botEl = Math.floor(rand() * 4) as Base;
    const first = (rand() < 0.5 ? 0 : 1) as 0 | 1;
    setG(newGame([el, botEl], rand, DEFAULT_PARAMS, first));
  };

  if (!g) {
    return (
      <section className="fifth" aria-labelledby="fifth-title">
        <header className="ofc-head">
          <div>
            <h1 id="fifth-title" className="ofc-title">
              5-й элемент
            </h1>
            <p className="muted">Тренировка с ИИ · без ставок</p>
          </div>
          <button className="btn btn-quiet" onClick={onExit}>
            Выйти
          </button>
        </header>
        <p className="fifth-lead">
          Разрушьте башню соперника, достройте свою до {P.towerWin} или соберите Квинтэссенцию — по {P.quintWin} эссенции каждой из четырёх стихий. Каждые
          два хода Время приносит случайное событие.
        </p>
        <p>
          <button type="button" className="btn btn-quiet" aria-expanded={gallery} onClick={() => setGallery((v) => !v)}>
            {gallery ? "Скрыть карты" : "Посмотреть все карты и события"}
          </button>
        </p>
        {gallery && <FifthGallery />}
        <h2 className="section-title">Соперник</h2>
        <div className="fifth-levels" role="radiogroup" aria-label="Уровень ИИ">
          {LEVELS.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={level === l.id} className={`fifth-level${level === l.id ? " is-on" : ""}`} onClick={() => setLevel(l.id)}>
              <b>{l.name}</b>
              <small>{l.about}</small>
            </button>
          ))}
        </div>
        <h2 className="section-title">Выберите башню</h2>
        <p className="muted">ИИ выбирает свою вслепую одновременно с вами.</p>
        <div className="fifth-towers">
          {TOWERS.map((t) => (
            <button key={t.el} type="button" className={`fifth-tower el-c-${t.el}`} onClick={() => start(t.el)}>
              <span className="fifth-tower-head">
                <ElementIcon el={t.el} size={28} />
                <span>
                  <b>Башня {EL_GEN[t.el]}</b>
                  <small>{t.trait}</small>
                </span>
              </span>
              <span className="fifth-tower-plus">{t.plus}</span>
              <span className="fifth-tower-minus">{t.minus}</span>
            </button>
          ))}
        </div>
      </section>
    );
  }

  return (
    <Board
      g={g}
      setG={setG}
      level={level}
      onExit={onExit}
      score={score}
      onFinish={(won) => setScore((s) => (won ? { ...s, win: s.win + 1 } : { ...s, loss: s.loss + 1 }))}
      onAgain={() => setG(null)}
    />
  );
}

function Board({
  g,
  setG,
  level,
  onExit,
  score,
  onFinish,
  onAgain,
}: {
  g: Game;
  setG: (g: Game) => void;
  level: Level;
  onExit: () => void;
  score: { win: number; loss: number };
  onFinish: (won: boolean) => void;
  onAgain: () => void;
}) {
  const ask = useFifthBot();
  const [sel, setSel] = useState<number | null>(null);
  const [thinking, setThinking] = useState(false);
  const counted = useRef(false);
  const over = g.winner !== -1;
  const myTurn = !over && g.turn === 0;

  useEffect(() => {
    if (over && !counted.current) {
      counted.current = true;
      onFinish(g.winner === 0);
    }
  }, [over, g.winner, onFinish]);

  // Ход ИИ (в том числе серия «ещё ход»).
  useEffect(() => {
    if (over || g.turn !== 1) return;
    let cancelled = false;
    setThinking(true);
    const t0 = Date.now();
    ask(g, level)
      .then((a) => new Promise<Action>((r) => setTimeout(() => r(a), Math.max(0, 800 - (Date.now() - t0)))))
      .then((a) => {
        if (cancelled) return;
        const c = cloneGame(g);
        act(c, a);
        setG(c);
      })
      .finally(() => !cancelled && setThinking(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g]);

  const me = g.p[0];
  const ai = g.p[1];
  const doAct = (kind: "play" | "discard") => {
    if (sel === null) return;
    const c = cloneGame(g);
    act(c, { kind, idx: sel });
    setSel(null);
    setG(c);
  };
  const selCard = sel !== null ? CARDS[me.hand[sel]] : null;
  const lastEvent = [...g.log].reverse().find((e) => e.t === "event");
  const recent = g.log.slice(-5).reverse();

  return (
    <section className="fifth" aria-label="5-й элемент">
      <header className="ofc-head">
        <div>
          <h1 className="ofc-title">5-й элемент</h1>
          <p className="muted">
            ИИ: {LEVELS.find((l) => l.id === level)?.name} · счёт {score.win}:{score.loss}
          </p>
        </div>
        <button className="btn btn-quiet" onClick={onExit}>
          Выйти
        </button>
      </header>

      <PlayerPanel g={g} pi={1} name="ИИ" thinking={thinking} />

      <div className="fifth-mid" aria-live="polite">
        <div className="fifth-event">
          <ElementIcon el={4} size={18} />
          {g.era !== null ? (
            <span>
              <b>Эпоха {EL_GEN[g.era]}</b> — карты {EL_GEN[g.era]} дешевле на {P.eraDiscount}
            </span>
          ) : lastEvent && lastEvent.t === "event" ? (
            <span>
              <b>{EVENTS[lastEvent.ev].name}</b> — {EVENTS[lastEvent.ev].text}
            </span>
          ) : (
            <span>Время спокойно</span>
          )}
          <small className="muted">следующее событие через {g.toEvent} {g.toEvent === 1 ? "ход" : "хода"}</small>
        </div>
        <ul className="fifth-log">
          {recent.map((e, i) => (
            <li key={g.log.length - i}>
              <LogLine e={e} />
            </li>
          ))}
        </ul>
      </div>

      <PlayerPanel g={g} pi={0} name="Вы" />

      {over ? (
        <div className="fifth-over" role="status">
          <h2 className="section-title">{g.winner === 0 ? "Победа" : g.winner === 1 ? "Поражение" : "Ничья"}</h2>
          <p>
            {g.winBy === "destroy" && (g.winner === 0 ? "Башня ИИ разрушена." : "Ваша башня разрушена.")}
            {g.winBy === "tower" && `Башня достроена до ${P.towerWin}.`}
            {g.winBy === "quint" && `Квинтэссенция: собрано по ${P.quintWin} эссенции всех четырёх стихий.`}
            {g.winBy === "limit" && "Ходы закончились — побеждает более высокая башня."}
          </p>
          <button className="btn btn-primary" onClick={onAgain} autoFocus>
            Новая партия
          </button>
        </div>
      ) : (
        <>
          <p className="ofc-status">{myTurn ? (sel === null ? "Ваш ход: выберите карту" : "Сыграть или сбросить?") : thinking ? "ИИ думает…" : "Ход ИИ"}</p>
          <div className="fifth-hand" aria-label="Ваши карты">
            {me.hand.map((id, i) => (
              <FifthCard
                key={`${id}-${i}`}
                card={CARDS[id]}
                cost={costOf(g, CARDS[id])}
                playable={canAfford(g, 0, CARDS[id])}
                selected={sel === i}
                onClick={myTurn ? () => setSel(sel === i ? null : i) : undefined}
              />
            ))}
          </div>
          <div className="ofc-actions">
            <button className="btn btn-quiet" disabled={!myTurn || sel === null} onClick={() => doAct("discard")}>
              Сбросить
            </button>
            <button className="btn btn-primary" disabled={!myTurn || !selCard || !canAfford(g, 0, selCard)} onClick={() => doAct("play")}>
              {selCard && !canAfford(g, 0, selCard) ? "Не хватает эссенции" : "Сыграть"}
            </button>
          </div>
        </>
      )}
      <p className="muted fifth-ai-hand">
        Карты ИИ: {ai.hand.map((_, i) => <CardBackFifth key={i} />)}
      </p>
    </section>
  );
}

function PlayerPanel({ g, pi, name, thinking }: { g: Game; pi: 0 | 1; name: string; thinking?: boolean }) {
  const p = g.p[pi];
  const active = g.winner === -1 && g.turn === pi;
  return (
    <div className={`fifth-panel el-c-${p.el}${active ? " is-turn" : ""}`}>
      <div className="fifth-panel-head">
        <ElementIcon el={p.el} size={22} />
        <b>
          {name} · башня {EL_GEN[p.el]}
        </b>
        {thinking && <span className="practice-thinking" aria-hidden="true" />}
        {p.skip && <span className="badge">пропустит ход</span>}
        {p.frozen && <span className="badge">без дохода</span>}
      </div>
      <div className="fifth-stats">
        <span className="fifth-stat" title={`Башня: победа при ${P.towerWin}, поражение при 0`}>
          <small>Башня</small>
          <b>{Math.max(0, p.tower)}</b>
          <meter min={0} max={P.towerWin} value={Math.max(0, p.tower)} aria-label="Башня" />
        </span>
        <span className="fifth-stat" title="Стена принимает обычный урон первой">
          <small>Стена</small>
          <b>{p.wall}</b>
        </span>
        {[0, 1, 2, 3].map((e) => (
          <span key={e} className={`fifth-ess el-c-${e}`} title={`Эссенция ${EL_GEN[e]}: ${p.ess[e]}, источник даёт +${p.src[e]} за ход. Квинтэссенция — ${P.quintWin} каждой.`}>
            <ElementIcon el={e as Base} size={16} />
            <b>{p.ess[e]}</b>
            <small>+{p.src[e]}</small>
            <meter min={0} max={P.quintWin} value={Math.min(p.ess[e], P.quintWin)} aria-label={`Эссенция ${EL_NAME[e].toLowerCase()}`} />
          </span>
        ))}
      </div>
    </div>
  );
}
