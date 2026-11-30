import { SUIT_NAME, SUIT_SYMBOL, rankLabel, suit } from "../lib/ofc";

/** Игральная карта. Колода четырёхцветная: масти различимы с первого взгляда. */
export function PlayingCard({
  id,
  selected,
  draft,
  onClick,
  label,
  size = "md",
}: {
  id: number;
  selected?: boolean;
  draft?: boolean;
  onClick?: () => void;
  label?: string;
  size?: "sm" | "md";
}) {
  const cls = `pcard pcard-${SUIT_NAME[suit(id)]} pcard-${size}${selected ? " is-selected" : ""}${draft ? " is-draft" : ""}`;
  const face = (
    <>
      <span className="pcard-rank">{rankLabel(id)}</span>
      <span className="pcard-suit" aria-hidden="true">
        {SUIT_SYMBOL[suit(id)]}
      </span>
    </>
  );
  const name = label ?? `${rankLabel(id)}${SUIT_SYMBOL[suit(id)]}`;
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} aria-pressed={selected} aria-label={name}>
      {face}
    </button>
  ) : (
    <span className={cls} role="img" aria-label={name}>
      {face}
    </span>
  );
}

export function CardBack({ size = "md" }: { size?: "sm" | "md" }) {
  return <span className={`pcard pcard-back pcard-${size}`} aria-hidden="true" />;
}

export function EmptySlot({ size = "md", active }: { size?: "sm" | "md"; active?: boolean }) {
  return <span className={`pcard pcard-slot pcard-${size}${active ? " is-target" : ""}`} aria-hidden="true" />;
}
