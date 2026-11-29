/** Компактный график без библиотек: линия по точкам (x — мс, y — значение). */
export function Sparkline({
  points,
  step = false,
  min,
  max,
  extendToNow = false,
  label,
}: {
  points: [number, number][];
  step?: boolean;
  min?: number;
  max?: number;
  extendToNow?: boolean;
  label: string;
}) {
  const W = 240;
  const H = 56;
  const pts = [...points];
  if (pts.length === 0) return null;
  if (extendToNow) pts.push([Math.max(Date.now(), pts[pts.length - 1][0] + 1), pts[pts.length - 1][1]]);
  if (pts.length === 1) pts.push([pts[0][0] + 1, pts[0][1]]);

  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  let y0 = min ?? Math.min(...ys);
  let y1 = max ?? Math.max(...ys);
  if (y1 - y0 < 1e-9) {
    y0 -= 1;
    y1 += 1;
  }
  const px = (x: number) => ((x - x0) / (x1 - x0 || 1)) * (W - 4) + 2;
  const py = (y: number) => H - 4 - ((y - y0) / (y1 - y0)) * (H - 8);

  let d = `M${px(pts[0][0])},${py(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) {
    if (step) d += ` H${px(pts[i][0])} V${py(pts[i][1])}`;
    else d += ` L${px(pts[i][0])},${py(pts[i][1])}`;
  }
  const last = pts[pts.length - 1];

  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} preserveAspectRatio="none">
      <path d={d} className="spark-line" vectorEffect="non-scaling-stroke" />
      <circle cx={px(last[0])} cy={py(last[1])} r="3" className="spark-dot" />
    </svg>
  );
}
