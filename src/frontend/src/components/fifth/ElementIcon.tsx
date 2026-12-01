import type { El } from "../../lib/fifth/cards";
import { EL_NAME } from "../../lib/fifth/cards";

/**
 * Символы стихий — алхимические треугольники:
 * огонь △, вода ▽, воздух △ с чертой, земля ▽ с чертой.
 * Время (пятый элемент, квинтэссенция) — круг с песочными часами.
 */
export function ElementIcon({ el, size = 18, title }: { el: El; size?: number; title?: string }) {
  const label = title ?? EL_NAME[el];
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
  return (
    <svg className={`el-icon el-${el}`} width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={label}>
      <title>{label}</title>
      {el === 0 && <path d="M12 3 L21.5 20 H2.5 Z" {...common} />}
      {el === 1 && <path d="M12 21 L21.5 4 H2.5 Z" {...common} />}
      {el === 2 && (
        <>
          <path d="M12 3 L21.5 20 H2.5 Z" {...common} />
          <path d="M4.6 14 H19.4" {...common} />
        </>
      )}
      {el === 3 && (
        <>
          <path d="M12 21 L21.5 4 H2.5 Z" {...common} />
          <path d="M4.6 10 H19.4" {...common} />
        </>
      )}
      {el === 4 && (
        <>
          <circle cx="12" cy="12" r="9.5" {...common} />
          <path d="M8 6.5 H16 L8 17.5 H16 Z" {...common} strokeWidth={1.8} />
        </>
      )}
    </svg>
  );
}
