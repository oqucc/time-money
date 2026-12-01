import { useEffect, useMemo, useState } from "react";
import type { HandRecord, SeatView, TableView } from "../bindings/game_pineapple";
import { RowArg } from "../bindings/game_pineapple";
import { CAPACITY, ROWS, evaluate, foulWarning, royalty, valueName, verifyDeals, type Board, type Row } from "../lib/ofc";
import { shortPrincipal, timeString, tokens } from "../lib/format";
import { CardBack, EmptySlot, PlayingCard } from "./PlayingCard";

type Lang = "ru" | "en";
const ROW_ARG: Record<Row, RowArg> = { top: RowArg.Top, middle: RowArg.Middle, bottom: RowArg.Bottom };

function boardOf(v: { top: Uint8Array; middle: Uint8Array; bottom: Uint8Array }): Board {
  return { top: [...v.top], middle: [...v.middle], bottom: [...v.bottom] };
}

function rowTitle(r: Row, lang: Lang) {
  const ru = { top: "Верх", middle: "Середина", bottom: "Низ" };
  const en = { top: "Top", middle: "Middle", bottom: "Bottom" };
  return (lang === "ru" ? ru : en)[r];
}

/** Оставшееся время хода в секундах по часам сервера. */
function useSecondsLeft(deadline: bigint | undefined, offsetMs: number): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === undefined) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [deadline]);
  if (deadline === undefined) return null;
  return Math.max(0, (Number(deadline / 1_000_000n) - (now + offsetMs)) / 1000);
}

function Timer({ seat, offsetMs, total, lang }: { seat: SeatView; offsetMs: number; total: number; lang: Lang }) {
  const left = useSecondsLeft(seat.deadline_ns, offsetMs);
  if (left === null) return null;
  const share = Math.min(1, left / total);
  return (
    <span className={`turn-timer${left < 10 ? " is-low" : ""}`} role="timer" aria-label={lang === "ru" ? "Время на ход" : "Time to move"}>
      <span className="turn-timer-bar" style={{ transform: `scaleX(${share})` }} />
      <span className="turn-timer-num">{Math.ceil(left)}</span>
    </span>
  );
}

export function RowView({
  row,
  cards,
  draft,
  lang,
  target,
  onRow,
  onDraftCard,
  size,
}: {
  row: Row;
  cards: number[];
  draft?: number[];
  lang: Lang;
  target?: boolean;
  onRow?: () => void;
  onDraftCard?: (c: number) => void;
  size: "sm" | "md";
}) {
  const all = [...cards, ...(draft ?? [])];
  const v = all.length >= 2 ? evaluate(all, all.length < CAPACITY[row]) : null;
  const roy = royalty(row, all);
  const empty = CAPACITY[row] - all.length;
  const body = (
    <>
      {cards.map((c) => (
        <PlayingCard key={c} id={c} size={size} />
      ))}
      {(draft ?? []).map((c) => (
        <PlayingCard
          key={c}
          id={c}
          size={size}
          draft
          onClick={
            onDraftCard
              ? (e?: { stopPropagation: () => void }) => {
                  e?.stopPropagation();
                  onDraftCard(c);
                }
              : undefined
          }
        />
      ))}
      {Array.from({ length: empty }, (_, i) =>
        onRow && target && i === 0 ? (
          // Кнопка — только первое пустое место: одна остановка табуляции на ряд, без вложенных кнопок.
          <button
            key="slot"
            type="button"
            className="ofc-slot-btn"
            onClick={(e) => {
              e.stopPropagation();
              onRow();
            }}
            aria-label={`${lang === "ru" ? "Положить в ряд" : "Place into"}: ${rowTitle(row, lang)}`}
          >
            <EmptySlot size={size} active />
          </button>
        ) : (
          <EmptySlot key={`e${i}`} size={size} active={target} />
        ),
      )}
    </>
  );
  return (
    <div className={`ofc-row ofc-row-${row}`}>
      <div className="ofc-row-label">
        <span>{rowTitle(row, lang)}</span>
        {v && v.cat > 0 && <small>{valueName(v, lang)}</small>}
        {roy > 0 && <small className="royalty">+{roy}</small>}
      </div>
      {onRow && target ? (
        // Клик по любому месту ряда — для мыши и пальца; для клавиатуры — кнопка на пустом месте.
        <div className="ofc-row-cards is-target" onClick={onRow}>
          {body}
        </div>
      ) : (
        <div className="ofc-row-cards">{body}</div>
      )}
    </div>
  );
}

export function PineappleTable({
  table,
  lang,
  offsetMs,
  busy,
  onPlay,
  onLeave,
  moveSecs,
  fantasySecs,
  bankSecs,
}: {
  table: TableView;
  lang: Lang;
  offsetMs: number;
  busy: boolean;
  onPlay: (placements: { card: number; row: RowArg }[], discards: number[]) => Promise<void>;
  onLeave: () => void;
  moveSecs: number;
  fantasySecs: number;
  bankSecs: number;
}) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const mySeat = table.my_seat ?? 0;
  const me = table.seats[mySeat] ?? null;
  const opp = table.seats[1 - mySeat] ?? null;
  const pending = useMemo(() => [...(me?.pending ?? [])], [me?.pending]);
  const pendingKey = `${table.hand_id ?? ""}:${pending.join(",")}`;
  const handOn = table.hand_id !== undefined;

  const [assign, setAssign] = useState<Record<number, Row | "discard">>({});
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => {
    setAssign({});
    setSelected(pending[0] ?? null);
  }, [pendingKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const myBoard = me ? boardOf(me.board) : { top: [], middle: [], bottom: [] };
  const draftRows: Board = { top: [], middle: [], bottom: [] };
  const discards: number[] = [];
  for (const c of pending) {
    const a = assign[c];
    if (a === "discard") discards.push(c);
    else if (a) draftRows[a].push(c);
  }
  const inHand = pending.filter((c) => assign[c] === undefined);
  const free = (r: Row) => CAPACITY[r] - myBoard[r].length - draftRows[r].length;
  const needDiscard = table.discard_now;
  const ready = pending.length > 0 && inHand.length === 0 && discards.length === needDiscard;
  const combined: Board = {
    top: [...myBoard.top, ...draftRows.top],
    middle: [...myBoard.middle, ...draftRows.middle],
    bottom: [...myBoard.bottom, ...draftRows.bottom],
  };
  const foul = foulWarning(combined);

  const put = (r: Row | "discard") => {
    if (selected === null) return;
    const next = { ...assign, [selected]: r };
    setAssign(next);
    setSelected(pending.find((c) => next[c] === undefined) ?? null);
  };
  const unassign = (c: number) => {
    const next = { ...assign };
    delete next[c];
    setAssign(next);
    setSelected(c);
  };
  const submit = () =>
    onPlay(
      pending.filter((c) => assign[c] && assign[c] !== "discard").map((c) => ({ card: c, row: ROW_ARG[assign[c] as Row] })),
      discards,
    );

  const myTurn = pending.length > 0;
  const total = (s: SeatView) => (s.fantasy ? fantasySecs : moveSecs) + bankSecs;
  const status = !handOn
    ? L("Раздача окончена", "Hand finished")
    : myTurn
      ? me?.fantasy
        ? L("Фэнтезиленд: разложите 13 карт, одну — в сброс", "Fantasyland: place 13 cards, discard one")
        : needDiscard
          ? L("Ваш ход: две карты в ряды, одну — в сброс", "Your move: two cards to rows, one to discard")
          : L("Ваш ход: разложите пять карт", "Your move: place five cards")
      : opp?.to_act
        ? L("Ходит соперник", "Opponent to move")
        : me && me.cards_placed === 13
          ? L("Ваша раскладка готова — ждём соперника", "Your board is done — waiting for the opponent")
          : L("Сдаю карты…", "Dealing…");

  return (
    <section className="ofc" aria-label={L("Стол «Ананас»", "Pineapple table")}>
      <header className="ofc-head">
        <div>
          <h1 className="ofc-title">{L("Ананас", "Pineapple")}</h1>
          <p className="muted">
            {L("Очко", "Point")}: {tokens(table.stake_e8s, lang)} TIME · {L("плата за раздачу", "fee per hand")}{" "}
            {tokens(table.fee_per_player_e8s, lang)} TIME
          </p>
        </div>
        <button className="btn btn-quiet" onClick={onLeave} disabled={busy || !!me?.leaving}>
          {me?.leaving ? L("Встанете после раздачи", "Leaving after this hand") : L("Встать из-за стола", "Leave table")}
        </button>
      </header>

      {opp && (
        <div className="ofc-seat ofc-seat-opp">
          <div className="ofc-seat-head">
            <span className="ofc-who">
              {L("Соперник", "Opponent")} <code>{shortPrincipal(opp.player.toText())}</code>
              {table.button === 1 - mySeat && <span className="dealer" title={L("Кнопка", "Button")}>D</span>}
            </span>
            <span className="ofc-stack">{timeString(opp.stack_e8s, lang, 2)} TIME</span>
            {opp.fantasy && <span className="badge badge-fl">{L("Фэнтезиленд", "Fantasyland")}</span>}
            {opp.to_act && <Timer seat={opp} offsetMs={offsetMs} total={total(opp)} lang={lang} />}
          </div>
          {!handOn ? null : opp.board_hidden ? (
            <div className="ofc-hidden">
              {Array.from({ length: 3 }, (_, i) => (
                <CardBack key={i} size="sm" />
              ))}
              <span className="muted">{L("Раскладка фэнтезиленда откроется в конце раздачи", "Fantasyland board is revealed at the end")}</span>
            </div>
          ) : (
            ROWS.map((r) => <RowView key={r} row={r} cards={boardOf(opp.board)[r]} lang={lang} size="sm" />)
          )}
        </div>
      )}

      <p className="ofc-status" aria-live="polite">
        {status}
      </p>

      {me && (
        <div className={`ofc-seat ofc-seat-me${myTurn ? " is-turn" : ""}`}>
          <div className="ofc-seat-head">
            <span className="ofc-who">
              {L("Вы", "You")}
              {table.button === mySeat && <span className="dealer" title={L("Кнопка", "Button")}>D</span>}
            </span>
            <span className="ofc-stack">{timeString(me.stack_e8s, lang, 2)} TIME</span>
            {me.fantasy && <span className="badge badge-fl">{L("Фэнтезиленд", "Fantasyland")}</span>}
            {me.to_act && <Timer seat={me} offsetMs={offsetMs} total={total(me)} lang={lang} />}
          </div>
          {handOn && ROWS.map((r) => (
            <RowView
              key={r}
              row={r}
              cards={myBoard[r]}
              draft={draftRows[r]}
              lang={lang}
              size="md"
              target={myTurn && selected !== null && free(r) > 0}
              onRow={() => put(r)}
              onDraftCard={unassign}
            />
          ))}
          {foul && (
            <p className="ofc-foul" role="alert">
              {foul === "top"
                ? L("Фол: верх сильнее середины — рука проиграет все ряды", "Foul: top beats middle — the hand loses every row")
                : L("Фол: середина сильнее низа — рука проиграет все ряды", "Foul: middle beats bottom — the hand loses every row")}
            </p>
          )}

          {myTurn && (
            <div className="ofc-hand">
              <div className="ofc-hand-cards" aria-label={L("Карты на руке", "Cards in hand")}>
                {inHand.map((c) => (
                  <PlayingCard key={c} id={c} selected={selected === c} onClick={() => setSelected(c)} />
                ))}
                {inHand.length === 0 && <span className="muted">{L("Все карты разложены", "All cards placed")}</span>}
              </div>
              {needDiscard > 0 && (
                <div className="ofc-discard">
                  <span className="ofc-row-label">
                    <span>{L("Сброс", "Discard")}</span>
                    <small>{L("закрыт от соперника", "hidden from opponent")}</small>
                  </span>
                  {discards.length ? (
                    discards.map((c) => <PlayingCard key={c} id={c} draft onClick={() => unassign(c)} />)
                  ) : (
                    <button
                      type="button"
                      className="ofc-discard-slot"
                      disabled={selected === null}
                      onClick={() => put("discard")}
                      aria-label={L("В сброс", "To discard")}
                    >
                      <EmptySlot active={selected !== null} />
                    </button>
                  )}
                </div>
              )}
              <div className="ofc-actions">
                <p className="muted ofc-hint">
                  {L("Выберите карту, затем ряд. Положенную карту можно вернуть нажатием.", "Pick a card, then a row. Tap a placed card to take it back.")}
                </p>
                <button className="btn btn-quiet" onClick={() => setAssign({})} disabled={busy || Object.keys(assign).length === 0}>
                  {L("Сбросить раскладку", "Reset")}
                </button>
                <button className="btn btn-primary" onClick={submit} disabled={busy || !ready}>
                  {busy ? L("Отправляю…", "Sending…") : L("Сходить", "Play")}
                </button>
              </div>
            </div>
          )}
          {me.my_discards.length > 0 && !myTurn && (
            <p className="muted ofc-mydiscards">
              {L("Ваш сброс", "Your discards")}:{" "}
              {[...me.my_discards].map((c) => (
                <PlayingCard key={c} id={c} size="sm" />
              ))}
            </p>
          )}
        </div>
      )}

      {table.last_hand && !handOn && <HandResult rec={table.last_hand} mySeat={mySeat} lang={lang} nextAt={table.next_hand_at} offsetMs={offsetMs} />}
    </section>
  );
}

export function HandResult({
  rec,
  mySeat,
  lang,
  nextAt,
  offsetMs,
}: {
  rec: HandRecord;
  mySeat: number;
  lang: Lang;
  nextAt?: bigint;
  offsetMs: number;
}) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const sign = mySeat === 0 ? 1 : -1;
  const points = rec.points * sign;
  const transfer = rec.transfer_e8s * BigInt(sign);
  const [check, setCheck] = useState<"idle" | "busy" | "ok" | "bad">("idle");
  const left = useSecondsLeft(nextAt, offsetMs);
  const seats = [mySeat, 1 - mySeat];
  const lineName = [L("Верх", "Top"), L("Середина", "Middle"), L("Низ", "Bottom")];
  return (
    <section className="ofc-result" aria-labelledby={`res-${rec.id}`}>
      <div className="ofc-result-head">
        <h2 id={`res-${rec.id}`} className="section-title">
          {L("Итог раздачи", "Hand result")} #{rec.id.toString()}
        </h2>
        <span className={`ofc-points ${points > 0 ? "is-win" : points < 0 ? "is-loss" : ""}`}>
          {points > 0 ? "+" : ""}
          {points} {L("очк.", "pts")} · {transfer > 0n ? "+" : transfer < 0n ? "−" : ""}
          {tokens(transfer < 0n ? -transfer : transfer, lang)} TIME
        </span>
        {left !== null && left > 0 && (
          <span className="muted">
            {L("Следующая раздача через", "Next hand in")} {Math.ceil(left)} {L("с", "s")}
          </span>
        )}
      </div>
      <div className="ofc-result-boards">
        {seats.map((s, i) => (
          <div key={s} className="ofc-result-board">
            <p className="ofc-who">
              {i === 0 ? L("Вы", "You") : L("Соперник", "Opponent")}
              {rec.fouls[s] && <span className="badge badge-foul">{L("Фол", "Foul")}</span>}
              {rec.fantasy_next[s] && <span className="badge badge-fl">{L("Фэнтезиленд в следующей", "Fantasyland next")}</span>}
            </p>
            {ROWS.map((r, ri) => (
              <div key={r} className="ofc-result-row">
                <span className="ofc-result-cards">
                  {[...boardOf(rec.boards[s])[r]].map((c) => (
                    <PlayingCard key={c} id={c} size="sm" />
                  ))}
                </span>
                <span className="muted">
                  {i === 0 && (rec.lines[ri] * sign > 0 ? "✓ " : rec.lines[ri] * sign < 0 ? "✗ " : "= ")}
                  {lineName[ri]}
                  {rec.royalties[s][ri] > 0 && <b className="royalty"> +{rec.royalties[s][ri]}</b>}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
      <p className="ofc-verify">
        <button
          className="btn btn-quiet btn-sm"
          disabled={check === "busy"}
          onClick={async () => {
            setCheck("busy");
            setCheck((await verifyDeals(rec.deals)) ? "ok" : "bad");
          }}
        >
          {L("Проверить раздачу", "Verify the deal")}
        </button>
        {check === "ok" && (
          <span className="ok">
            {L(
              "Все карты получены из опубликованной случайности сети честным алгоритмом",
              "Every card came from the network's published randomness via the fair algorithm",
            )}
          </span>
        )}
        {check === "bad" && <span className="danger">{L("Раздача не сходится с семенами!", "The deal does not match the seeds!")}</span>}
        {scoopNote(rec, sign, L)}
      </p>
    </section>
  );
}

function scoopNote(rec: HandRecord, sign: number, L: (ru: string, en: string) => string) {
  const s = rec.scoop * sign;
  if (s > 0) return <span className="muted">{L("Скуп: +3 за все три ряда", "Scoop: +3 for all three rows")}</span>;
  if (s < 0) return <span className="muted">{L("Скуп соперника: −3", "Opponent scooped: −3")}</span>;
  return null;
}
