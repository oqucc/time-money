import { useEffect, useRef } from "react";
import { E8S, MS_PER_HOUR, formatTime, type Lang } from "../lib/format";
import { usePrefersReducedMotion } from "../lib/hooks";

/**
 * Живой циферблат: 60 делений = один час = один TIME. Латунная дуга показывает,
 * сколько осталось до следующего целого TIME. Счётчик в центре обновляется
 * прямо в DOM (requestAnimationFrame), без перерисовки React.
 */
export type LiveSource = {
  /** Начислено (e8s) в момент `atMs` по часам браузера. */
  baseE8s: bigint;
  atMs: number;
  /** Скорость, e8s в час. 0 — счётчик стоит. */
  rateE8sPerHour: bigint;
  /** Момент остановки (лимит до верификации), мс по часам браузера. */
  stopsAtMs?: number;
};

const R = 162;
const CIRC = 2 * Math.PI * R;

export function valueAt(src: LiveSource, nowMs: number): bigint {
  const end = src.stopsAtMs !== undefined ? Math.min(nowMs, src.stopsAtMs) : nowMs;
  const dt = Math.max(0, end - src.atMs);
  // Точная арифметика: мс → e8s через bigint.
  return src.baseE8s + (src.rateE8sPerHour * BigInt(Math.floor(dt))) / BigInt(MS_PER_HOUR);
}

export function Dial({
  source,
  lang,
  label,
  digits = 8,
  size = "large",
}: {
  source: LiveSource;
  lang: Lang;
  label: string;
  digits?: number;
  size?: "large" | "medium";
}) {
  const intRef = useRef<HTMLSpanElement>(null);
  const fracRef = useRef<HTMLSpanElement>(null);
  const arcRef = useRef<SVGCircleElement>(null);
  const reduced = usePrefersReducedMotion();
  const sep = lang === "ru" ? "," : ".";

  useEffect(() => {
    let raf = 0;
    let timer = 0;
    const draw = () => {
      const v = valueAt(source, Date.now());
      const { int, frac } = formatTime(v, lang, digits);
      if (intRef.current && intRef.current.textContent !== int) intRef.current.textContent = int;
      if (fracRef.current) fracRef.current.textContent = sep + frac;
      if (arcRef.current) {
        const part = Number(v % E8S) / Number(E8S);
        arcRef.current.style.strokeDashoffset = String(CIRC * (1 - part));
      }
    };
    if (reduced) {
      draw();
      timer = window.setInterval(draw, 1000);
    } else {
      const loop = () => {
        draw();
        raf = requestAnimationFrame(loop);
      };
      loop();
    }
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, [source, lang, digits, reduced, sep]);

  const running = source.rateE8sPerHour > 0n && (source.stopsAtMs === undefined || Date.now() < source.stopsAtMs);

  return (
    <figure className={`dial dial-${size}${running ? " is-running" : ""}`}>
      <svg viewBox="0 0 400 400" aria-hidden="true">
        <g className="dial-ticks">
          {Array.from({ length: 60 }, (_, i) => {
            const major = i % 5 === 0;
            const a = (i / 60) * 2 * Math.PI;
            const r1 = major ? 182 : 186;
            const r2 = 194;
            return (
              <line
                key={i}
                x1={200 + r1 * Math.sin(a)}
                y1={200 - r1 * Math.cos(a)}
                x2={200 + r2 * Math.sin(a)}
                y2={200 - r2 * Math.cos(a)}
                className={major ? "tick tick-major" : "tick"}
              />
            );
          })}
        </g>
        <circle className="dial-track" cx="200" cy="200" r={R} />
        <circle
          ref={arcRef}
          className="dial-arc"
          cx="200"
          cy="200"
          r={R}
          strokeDasharray={CIRC}
          strokeDashoffset={CIRC}
          transform="rotate(-90 200 200)"
        />
      </svg>
      <figcaption className="dial-face">
        <span className="dial-label">{label}</span>
        <span className="dial-value" aria-live="off">
          <span ref={intRef} className="dial-int">
            0
          </span>
          <span ref={fracRef} className="dial-frac" />
        </span>
        <span className="dial-unit">TIME</span>
      </figcaption>
    </figure>
  );
}
