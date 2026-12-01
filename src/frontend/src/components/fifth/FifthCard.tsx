import { describe, EL_NAME, TIME, type Card } from "../../lib/fifth/cards";
import { ElementIcon } from "./ElementIcon";

/** Карта «5-го элемента»: стихия, цена, название, эффекты. Рисунок добавим позже. */
export function FifthCard({
  card,
  cost,
  playable,
  selected,
  onClick,
  compact,
}: {
  card: Card;
  /** Цена с учётом эпохи. */
  cost?: number;
  playable?: boolean;
  selected?: boolean;
  onClick?: () => void;
  compact?: boolean;
}) {
  const c = cost ?? card.cost;
  const cheaper = c < card.cost;
  const body = (
    <>
      <span className="fc-top">
        <span className="fc-cost" title={card.el === TIME ? "Цена: столько эссенции каждой из четырёх стихий" : `Цена в эссенции: ${EL_NAME[card.el].toLowerCase()}`}>
          <ElementIcon el={card.el} size={14} />
          <b className={cheaper ? "is-cheaper" : undefined}>{c}</b>
          {card.el === TIME && <small>×4</small>}
        </span>
        <span className="fc-el">{EL_NAME[card.el]}</span>
      </span>
      <span className="fc-name">{card.name}</span>
      {!compact && (
        <span className="fc-text">
          {describe(card).map((t, i) => (
            <span key={i}>{t}</span>
          ))}
        </span>
      )}
    </>
  );
  const cls = `fcard fcard-${card.el}${playable === false ? " is-dim" : ""}${selected ? " is-selected" : ""}${compact ? " is-compact" : ""}`;
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} aria-pressed={selected}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function CardBackFifth() {
  return (
    <span className="fcard-back" aria-hidden="true">
      <ElementIcon el={4} size={20} />
    </span>
  );
}
