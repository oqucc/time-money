import { useEffect, useMemo, useRef, useState } from "react";
import { CAPACITY, ROWS, SUIT_NAME, SUIT_SYMBOL, foulWarning, rank, rankLabel, suit, type Board, type Row } from "../lib/ofc";
import { EmptySlot, PlayingCard } from "./PlayingCard";
import { RowView } from "./PineappleTable";

type Lang = "ru" | "en";
type Target = Row | "discard";

/**
 * Раскладка своих карт в «Ананасе» — общая для боевого стола и тренировки.
 * Карту можно положить тремя способами: нажать карту, затем ряд; перетащить карту в ряд
 * (мышью или пальцем); клавишами 1/2/3 — верх/середина/низ, 0 — сброс.
 */
export function OfcMoveEditor({
  board,
  pending,
  needDiscard,
  pastDiscards,
  oppBoard,
  lang,
  busy,
  resetKey,
  onSubmit,
}: {
  board: Board;
  pending: number[];
  needDiscard: number;
  /** Свой сброс в этой раздаче — всегда виден. */
  pastDiscards: number[];
  /** Открытая раскладка соперника (для панели вышедших карт). */
  oppBoard: Board | null;
  lang: Lang;
  busy?: boolean;
  resetKey: string;
  onSubmit: (place: [number, Row][], discards: number[]) => void;
}) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const [assign, setAssign] = useState<Record<number, Target>>({});
  const [order, setOrder] = useState<number[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [sortBy, setSortBy] = useState<"rank" | "suit">("rank");
  const [drag, setDrag] = useState<{ id: number; x: number; y: number } | null>(null);
  const [hover, setHover] = useState<Target | null>(null);

  const hand = useMemo(() => {
    const byRank = (a: number, b: number) => rank(b) - rank(a) || suit(a) - suit(b);
    const bySuit = (a: number, b: number) => suit(a) - suit(b) || rank(b) - rank(a);
    return [...pending].sort(sortBy === "rank" ? byRank : bySuit);
  }, [pending, sortBy]);

  useEffect(() => {
    setAssign({});
    setOrder([]);
    setSelected(hand[0] ?? null);
  }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const draftRows: Board = { top: [], middle: [], bottom: [] };
  const discards: number[] = [];
  for (const c of pending) {
    const a = assign[c];
    if (a === "discard") discards.push(c);
    else if (a) draftRows[a].push(c);
  }
  const inHand = hand.filter((c) => assign[c] === undefined);
  const free = (r: Row) => CAPACITY[r] - board[r].length - draftRows[r].length;
  const canPut = (t: Target) => (t === "discard" ? discards.length < needDiscard : free(t) > 0);
  const myTurn = pending.length > 0;
  const ready = myTurn && inHand.length === 0 && discards.length === needDiscard;
  const combined: Board = {
    top: [...board.top, ...draftRows.top],
    middle: [...board.middle, ...draftRows.middle],
    bottom: [...board.bottom, ...draftRows.bottom],
  };
  const foul = foulWarning(combined);

  const put = (t: Target, card = selected) => {
    if (card === null || !canPut(t) || assign[card] !== undefined) return;
    const next = { ...assign, [card]: t };
    setAssign(next);
    setOrder((o) => [...o, card]);
    setSelected(hand.find((c) => next[c] === undefined) ?? null);
  };
  const unassign = (c: number) => {
    const next = { ...assign };
    delete next[c];
    setAssign(next);
    setOrder((o) => o.filter((x) => x !== c));
    setSelected(c);
  };
  const undo = () => {
    const last = order[order.length - 1];
    if (last !== undefined) unassign(last);
  };
  const submit = () => {
    if (!ready || busy) return;
    onSubmit(
      pending.filter((c) => assign[c] && assign[c] !== "discard").map((c) => [c, assign[c] as Row]),
      discards,
    );
  };

  // Клавиатура: 1/2/3 — ряды, 0 — сброс, ←/→ — выбор карты, Backspace — отменить, Enter — сходить.
  const keys = useRef({ put, undo, submit, inHand, selected, setSelected });
  keys.current = { put, undo, submit, inHand, selected, setSelected };
  useEffect(() => {
    if (!myTurn) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = keys.current;
      const map: Record<string, Target> = { "1": "top", "2": "middle", "3": "bottom", "0": "discard" };
      if (map[e.key]) {
        e.preventDefault();
        k.put(map[e.key]);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        k.undo();
      } else if (e.key === "Enter" && !(el && (el.tagName === "BUTTON" || el.tagName === "A"))) {
        k.submit();
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const i = k.selected === null ? -1 : k.inHand.indexOf(k.selected);
        const n = k.inHand.length;
        if (n) {
          e.preventDefault();
          k.setSelected(k.inHand[(i + (e.key === "ArrowRight" ? 1 : n - 1) + n) % n]);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [myTurn]);

  // Перетаскивание: указатель над рядом или сбросом — подсветка, отпустили — карта легла.
  const dropAt = (x: number, y: number): Target | null => {
    const el = document.elementFromPoint(x, y)?.closest("[data-drop]");
    const t = el?.getAttribute("data-drop") as Target | null | undefined;
    return t && canPut(t) ? t : null;
  };
  const dragRef = useRef<{ id: number; x0: number; y0: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const handlers = (id: number) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      dragRef.current = { id, x0: e.clientX, y0: e.clientY, moved: false };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = dragRef.current;
      if (!d || d.id !== id) return;
      if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 8) return;
      if (!d.moved) {
        d.moved = true;
        setSelected(id);
      }
      setDrag({ id, x: e.clientX, y: e.clientY });
      setHover(dropAt(e.clientX, e.clientY));
    },
    onPointerUp: (e: React.PointerEvent) => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d || !d.moved) return;
      suppressClick.current = true;
      const t = dropAt(e.clientX, e.clientY);
      setDrag(null);
      setHover(null);
      if (t) put(t, id);
    },
    onPointerCancel: () => {
      dragRef.current = null;
      setDrag(null);
      setHover(null);
    },
  });

  return (
    <>
      {ROWS.map((r) => (
        <RowView
          key={r}
          row={r}
          cards={board[r]}
          draft={draftRows[r]}
          lang={lang}
          size="md"
          target={myTurn && selected !== null && free(r) > 0}
          hover={hover === r}
          onRow={myTurn ? () => put(r) : undefined}
          onDraftCard={unassign}
        />
      ))}

      {(pastDiscards.length > 0 || needDiscard > 0) && (
        <div className="ofc-row ofc-row-discard">
          <div className="ofc-row-label">
            <span>{L("Сброс", "Discard")}</span>
            <small>{L("виден только вам", "only you see it")}</small>
          </div>
          <div className={`ofc-row-cards${hover === "discard" ? " is-hover" : ""}`} data-drop={myTurn && needDiscard > 0 ? "discard" : undefined}>
            {pastDiscards.map((c) => (
              <PlayingCard key={c} id={c} size="md" />
            ))}
            {discards.map((c) => (
              <PlayingCard key={c} id={c} draft onClick={() => unassign(c)} />
            ))}
            {myTurn && needDiscard > discards.length && (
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
        </div>
      )}

      {foul && (
        <p className="ofc-foul" role="alert">
          {foul === "top"
            ? L("Фол: верх сильнее середины — рука проиграет все ряды", "Foul: top beats middle — the hand loses every row")
            : L("Фол: середина сильнее низа — рука проиграет все ряды", "Foul: middle beats bottom — the hand loses every row")}
        </p>
      )}

      {myTurn && (
        <div className="ofc-hand">
          <div className="ofc-hand-head">
            <span className="muted">{L("Карты на руке", "Cards in hand")}</span>
            {pending.length > 5 && (
              <span className="ofc-sort" role="group" aria-label={L("Порядок карт", "Card order")}>
                <button type="button" className={`chip${sortBy === "rank" ? " is-on" : ""}`} aria-pressed={sortBy === "rank"} onClick={() => setSortBy("rank")}>
                  {L("по старшинству", "by rank")}
                </button>
                <button type="button" className={`chip${sortBy === "suit" ? " is-on" : ""}`} aria-pressed={sortBy === "suit"} onClick={() => setSortBy("suit")}>
                  {L("по масти", "by suit")}
                </button>
              </span>
            )}
          </div>
          <div className="ofc-hand-cards" aria-label={L("Карты на руке", "Cards in hand")}>
            {inHand.map((c) => (
              <span key={c} className={`ofc-drag${drag?.id === c ? " is-dragging" : ""}`} {...handlers(c)}>
                <PlayingCard
                  id={c}
                  selected={selected === c}
                  onClick={() => {
                    if (suppressClick.current) {
                      suppressClick.current = false;
                      return;
                    }
                    setSelected(c);
                  }}
                />
              </span>
            ))}
            {inHand.length === 0 && <span className="muted">{L("Все карты разложены", "All cards placed")}</span>}
          </div>
          <div className="ofc-actions">
            <p className="muted ofc-hint">
              {L("Нажмите карту и ряд или перетащите карту в ряд.", "Tap a card, then a row — or drag it.")}{" "}
              <span className="kbd-hint">
                {L("Клавиши: 1, 2, 3 — ряды, 0 — сброс, Backspace — отменить, Enter — сходить.", "Keys: 1, 2, 3 for rows, 0 to discard, Backspace to undo, Enter to play.")}
              </span>
            </p>
            <button className="btn btn-quiet" onClick={undo} disabled={busy || order.length === 0}>
              {L("Отменить последнее", "Undo")}
            </button>
            <button className="btn btn-primary" onClick={submit} disabled={busy || !ready}>
              {busy ? L("Отправляю…", "Sending…") : L("Сходить", "Play")}
            </button>
          </div>
        </div>
      )}

      <SeenCards
        mine={[...board.top, ...board.middle, ...board.bottom]}
        hand={pending}
        discards={pastDiscards}
        opp={oppBoard ? [...oppBoard.top, ...oppBoard.middle, ...oppBoard.bottom] : []}
        lang={lang}
      />

      {drag && (
        <span className="ofc-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden="true">
          <PlayingCard id={drag.id} />
        </span>
      )}
    </>
  );
}

/** Какие карты уже вышли из колоды — чтобы считать шансы собрать комбинацию. */
export function SeenCards({
  mine,
  hand,
  discards,
  opp,
  lang,
}: {
  mine: number[];
  hand: number[];
  discards: number[];
  opp: number[];
  lang: Lang;
}) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const where = new Map<number, string>();
  for (const c of opp) where.set(c, "opp");
  for (const c of mine) where.set(c, "mine");
  for (const c of discards) where.set(c, "disc");
  for (const c of hand) where.set(c, "hand");
  const unknown = 52 - where.size;
  const title: Record<string, string> = {
    mine: L("в вашей раскладке", "on your board"),
    opp: L("у соперника", "on opponent's board"),
    disc: L("в вашем сбросе", "in your discards"),
    hand: L("у вас на руке", "in your hand"),
  };
  return (
    <details className="ofc-seen">
      <summary>
        {L("Вышедшие карты", "Cards out")}: {where.size} · {L("ещё могут прийти", "can still come")} {unknown}
        {` (${L("сброс соперника скрыт", "opponent's discards are hidden")})`}
      </summary>
      <table className="ofc-seen-grid">
        <caption className="sr-only">{L("Карты по мастям и рангам", "Cards by suit and rank")}</caption>
        <tbody>
          {[0, 1, 2, 3].map((s) => (
            <tr key={s}>
              <th scope="row" className={`pcard-${SUIT_NAME[s]}`}>
                {SUIT_SYMBOL[s]}
              </th>
              {Array.from({ length: 13 }, (_, i) => 12 - i).map((r) => {
                const id = r * 4 + s;
                const w = where.get(id);
                return (
                  <td key={r} className={`seen-${w ?? "live"} pcard-${SUIT_NAME[s]}`} title={w ? title[w] : L("ещё в игре", "still live")}>
                    {rankLabel(id)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="ofc-seen-legend muted">
        <span className="seen-key seen-live">A</span> {L("ещё может прийти", "may come")} · <span className="seen-key seen-hand">A</span> {L("на руке", "in hand")} ·{" "}
        <span className="seen-key seen-mine">A</span> {L("вышла", "out")}
      </p>
    </details>
  );
}
