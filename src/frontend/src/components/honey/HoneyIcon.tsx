/** Рисунки фишек «Медового боя» — свои, простые формы: каждую видно и по цвету, и по силуэту. */
import { BOMB, HIVE } from "../../lib/honey/engine";

export function TileIcon({ t, size = 40 }: { t: number; size?: number }) {
  if (t === HIVE) return <Hive size={size} />;
  const color = t >= BOMB ? t - BOMB : t;
  const bomb = t >= BOMB;
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      {bomb && <circle cx="20" cy="20" r="18" fill="none" stroke="#fff6d6" strokeWidth="2.5" strokeDasharray="4 3" />}
      {color === 0 && (
        // мёд — капля
        <g>
          <path d="M20 5 C 27 15, 31 20, 31 25 A 11 11 0 0 1 9 25 C 9 20, 13 15, 20 5 Z" fill="#ff9f1c" />
          <path d="M20 9 C 24 16, 27 20, 27 24 A 7 7 0 0 1 20 31" fill="none" stroke="#ffd27a" strokeWidth="2" strokeLinecap="round" opacity=".7" />
          <ellipse cx="15.5" cy="22" rx="2.2" ry="3.6" fill="#fff3d0" opacity=".85" />
        </g>
      )}
      {color === 1 && (
        // шишка — чешуйки
        <g>
          <ellipse cx="20" cy="22" rx="10" ry="13" fill="#9a5b34" />
          {[0, 1, 2, 3].map((r) => (
            <path key={r} d={`M${11 + r} ${15 + r * 5} Q20 ${20 + r * 5} ${29 - r} ${15 + r * 5}`} fill="none" stroke="#e0a875" strokeWidth="1.8" />
          ))}
          <path d="M20 9 L20 4" stroke="#6b8f3a" strokeWidth="2.5" strokeLinecap="round" />
        </g>
      )}
      {color === 2 && (
        // соты — шестиугольник
        <g>
          <path d="M20 4 L34 12 L34 28 L20 36 L6 28 L6 12 Z" fill="#ffd23f" />
          <path d="M20 12 L27 16 L27 24 L20 28 L13 24 L13 16 Z" fill="#e9a900" />
          <path d="M20 4 L34 12" stroke="#fff3b0" strokeWidth="2" />
        </g>
      )}
      {color === 3 && (
        // цветок — пять лепестков
        <g>
          {[0, 72, 144, 216, 288].map((a) => (
            <ellipse key={a} cx="20" cy="11" rx="5.5" ry="8" fill="#ff6fa8" transform={`rotate(${a} 20 20)`} />
          ))}
          <circle cx="20" cy="20" r="5" fill="#fff0a8" />
        </g>
      )}
      {color === 4 && (
        // пчела — полоски и крылья
        <g>
          <ellipse cx="13" cy="12" rx="6" ry="4.5" fill="#d8f1ff" opacity=".9" transform="rotate(-25 13 12)" />
          <ellipse cx="27" cy="12" rx="6" ry="4.5" fill="#d8f1ff" opacity=".9" transform="rotate(25 27 12)" />
          <ellipse cx="20" cy="23" rx="10" ry="11" fill="#ffcf33" />
          <path d="M11 20 H29 M10.5 26 H29.5" stroke="#2b2118" strokeWidth="3.4" />
          <circle cx="20" cy="13.5" r="4.5" fill="#2b2118" />
        </g>
      )}
      {bomb && <path d="M30 6 l2 4 4 1 -3 3 1 4 -4 -2 -4 2 1 -4 -3 -3 4 -1 Z" fill="#fff6d6" />}
    </svg>
  );
}

function Hive({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      <path d="M8 33 H32 L30 27 H10 Z" fill="#c98a1b" />
      <path d="M10 27 H30 L28 21 H12 Z" fill="#e6a52a" />
      <path d="M12 21 H28 L26 15 H14 Z" fill="#f2bd3e" />
      <path d="M14 15 H26 Q24 7 20 7 Q16 7 14 15 Z" fill="#ffd35c" />
      <ellipse cx="20" cy="29.5" rx="3" ry="2.5" fill="#3a2408" />
      <circle cx="20" cy="20" r="18" fill="none" stroke="#fff6d6" strokeWidth="1.5" opacity=".7" />
    </svg>
  );
}
