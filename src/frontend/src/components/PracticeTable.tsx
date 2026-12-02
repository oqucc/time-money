import { useEffect, useRef, useState } from "react";
import { ROWS, type Row } from "../lib/ofc";
import type { Level, Move } from "../lib/ofcBot";
import { botView, discardCount, newSession, play, startHand, type PracticeState } from "../lib/ofcPractice";
import { CardBack, PlayingCard } from "./PlayingCard";
import { RowView } from "./PineappleTable";
import { OfcMoveEditor } from "./OfcMoveEditor";

type Lang = "ru" | "en";

export const LEVEL_NAME: Record<Level, [string, string]> = {
  easy: ["Новичок", "Beginner"],
  medium: ["Любитель", "Club player"],
  hard: ["Мастер", "Master"],
};

/** Бот в отдельном потоке: один на всю сессию тренировки. */
function useBot() {
  const worker = useRef<Worker | null>(null);
  const waiting = useRef(new Map<number, (r: { move?: Move; error?: string }) => void>());
  const seq = useRef(0);
  useEffect(() => {
    const w = new Worker(new URL("../lib/botWorker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<{ id: number; move?: Move; error?: string }>) => {
      waiting.current.get(e.data.id)?.(e.data);
      waiting.current.delete(e.data.id);
    };
    worker.current = w;
    return () => w.terminate();
  }, []);
  return (input: ReturnType<typeof botView> & { level: Level }) =>
    new Promise<Move>((resolve, reject) => {
      const id = ++seq.current;
      waiting.current.set(id, (r) => (r.move ? resolve(r.move) : reject(new Error(r.error ?? "bot"))));
      worker.current?.postMessage({ id, input });
    });
}

export function PracticeTable({ level, lang, onExit }: { level: Level; lang: Lang; onExit: () => void }) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const [s, setS] = useState<PracticeState>(() => newSession());
  const [hands, setHands] = useState(0);
  const [thinking, setThinking] = useState(false);
  const ask = useBot();

  // Ход бота: как только у него карты на руке. Небольшая пауза — чтобы ход был заметен.
  const botHand = s.pending[1]?.join(",") ?? "";
  useEffect(() => {
    if (!botHand || s.result) return;
    let cancelled = false;
    setThinking(true);
    const started = Date.now();
    ask({ ...botView(s, 1), level })
      .then(
        (move) =>
          new Promise<Move>((r) => setTimeout(() => r(move), Math.max(0, 600 - (Date.now() - started)))),
      )
      .then((move) => {
        if (cancelled) return;
        setS((cur) => (cur.pending[1]?.join(",") === botHand ? play(cur, 1, move) : cur));
      })
      .finally(() => !cancelled && setThinking(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botHand, s.hand]);

  useEffect(() => {
    if (s.result) setHands((h) => h + 1);
  }, [s.result]);

  const pending = s.pending[0] ?? [];
  const pendingKey = `${s.hand}:${pending.join(",")}`;
  const myBoard = s.boards[0];
  const needDiscard = discardCount(s, 0);
  const myTurn = pending.length > 0;
  const submit = (place: [number, Row][], discards: number[]) => setS((cur) => play(cur, 0, { place, discard: discards }));

  const botHidden = s.fantasy[1] && !s.result;
  const status = s.result
    ? L("Раздача окончена", "Hand finished")
    : myTurn
      ? s.fantasy[0]
        ? L("Фэнтезиленд: разложите 13 карт, одну — в сброс", "Fantasyland: place 13 cards, discard one")
        : needDiscard
          ? L("Ваш ход: две карты в ряды, одну — в сброс", "Your move: two cards to rows, one to discard")
          : L("Ваш ход: разложите пять карт", "Your move: place five cards")
      : thinking
        ? L("ИИ думает…", "AI is thinking…")
        : L("Ждём ИИ", "Waiting for the AI");

  return (
    <section className="ofc" aria-label={L("Тренировка с ИИ", "Practice vs AI")}>
      <header className="ofc-head">
        <div>
          <h1 className="ofc-title">{L("Тренировка с ИИ", "Practice vs AI")}</h1>
          <p className="muted">
            {L("Уровень", "Level")}: {LEVEL_NAME[level][lang === "ru" ? 0 : 1]} · {L("без ставок, в рейтинг не идёт", "no stakes, not rated")}
          </p>
        </div>
        <div className="practice-score" aria-live="polite">
          <span className={s.total > 0 ? "is-win" : s.total < 0 ? "is-loss" : ""}>
            {s.total > 0 ? "+" : ""}
            {s.total} {L("очк.", "pts")}
          </span>
          <small className="muted">
            {L("за раздач", "over hands")}: {hands}
          </small>
        </div>
        <button className="btn btn-quiet" onClick={onExit}>
          {L("Выйти", "Exit")}
        </button>
      </header>

      <div className="ofc-seat ofc-seat-opp">
        <div className="ofc-seat-head">
          <span className="ofc-who">
            {L("ИИ", "AI")} · {LEVEL_NAME[level][lang === "ru" ? 0 : 1]}
            {s.button === 1 && <span className="dealer" title={L("Кнопка", "Button")}>D</span>}
          </span>
          {s.fantasy[1] && <span className="badge badge-fl">{L("Фэнтезиленд", "Fantasyland")}</span>}
          {thinking && <span className="practice-thinking" aria-hidden="true" />}
        </div>
        {botHidden ? (
          <div className="ofc-hidden">
            {Array.from({ length: 3 }, (_, i) => (
              <CardBack key={i} size="sm" />
            ))}
            <span className="muted">{L("Раскладка фэнтезиленда откроется в конце раздачи", "Fantasyland board is revealed at the end")}</span>
          </div>
        ) : (
          ROWS.map((r) => <RowView key={r} row={r} cards={s.boards[1][r]} lang={lang} size="sm" />)
        )}
      </div>

      <p className="ofc-status" aria-live="polite">
        {status}
      </p>

      <div className={`ofc-seat ofc-seat-me${myTurn ? " is-turn" : ""}`}>
        <div className="ofc-seat-head">
          <span className="ofc-who">
            {L("Вы", "You")}
            {s.button === 0 && <span className="dealer" title={L("Кнопка", "Button")}>D</span>}
          </span>
          {s.fantasy[0] && <span className="badge badge-fl">{L("Фэнтезиленд", "Fantasyland")}</span>}
        </div>
        <OfcMoveEditor
          board={myBoard}
          pending={pending}
          needDiscard={needDiscard}
          pastDiscards={s.discards[0]}
          oppBoard={s.fantasy[1] && !s.result ? null : s.boards[1]}
          lang={lang}
          resetKey={pendingKey}
          onSubmit={submit}
        />
      </div>

      {s.result && <PracticeResultView s={s} lang={lang} onNext={() => setS((cur) => startHand(cur))} />}
    </section>
  );
}

function PracticeResultView({ s, lang, onNext }: { s: PracticeState; lang: Lang; onNext: () => void }) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const r = s.result!;
  const pts = r.score.total;
  const lineName = [L("Верх", "Top"), L("Середина", "Middle"), L("Низ", "Bottom")];
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => next.current?.focus(), []);
  return (
    <section className="ofc-result" aria-labelledby="practice-res">
      <div className="ofc-result-head">
        <h2 id="practice-res" className="section-title">
          {L("Итог раздачи", "Hand result")} #{s.hand}
        </h2>
        <span className={`ofc-points ${pts > 0 ? "is-win" : pts < 0 ? "is-loss" : ""}`}>
          {pts > 0 ? "+" : ""}
          {pts} {L("очк.", "pts")}
        </span>
        <button ref={next} className="btn btn-primary btn-sm" onClick={onNext}>
          {L("Следующая раздача", "Next hand")}
        </button>
      </div>
      <div className="ofc-result-boards">
        {[0, 1].map((seat) => (
          <div key={seat} className="ofc-result-board">
            <p className="ofc-who">
              {seat === 0 ? L("Вы", "You") : L("ИИ", "AI")}
              {r.score.fouls[seat] && <span className="badge badge-foul">{L("Фол", "Foul")}</span>}
              {r.fantasyNext[seat] && <span className="badge badge-fl">{L("Фэнтезиленд в следующей", "Fantasyland next")}</span>}
            </p>
            {ROWS.map((row, ri) => (
              <div key={row} className="ofc-result-row">
                <span className="ofc-result-cards">
                  {r.boards[seat][row].map((c) => (
                    <PlayingCard key={c} id={c} size="sm" />
                  ))}
                </span>
                <span className="muted">
                  {seat === 0 && (r.score.lines[ri] > 0 ? "✓ " : r.score.lines[ri] < 0 ? "✗ " : "= ")}
                  {lineName[ri]}
                  {r.score.royalties[seat][ri] > 0 && <b className="royalty"> +{r.score.royalties[seat][ri]}</b>}
                </span>
              </div>
            ))}
            {s.discards[seat].length > 0 && (
              <div className="ofc-result-row ofc-result-discards">
                <span className="ofc-result-cards">
                  {s.discards[seat].map((c) => (
                    <PlayingCard key={c} id={c} size="sm" />
                  ))}
                </span>
                <span className="muted">{L("Сброс", "Discards")}</span>
              </div>
            )}
          </div>
        ))}
      </div>
      {r.score.scoop !== 0 && (
        <p className="muted">
          {r.score.scoop > 0 ? L("Скуп: +3 за все три ряда", "Scoop: +3 for all three rows") : L("Скуп ИИ: −3", "AI scooped: −3")}
        </p>
      )}
    </section>
  );
}
