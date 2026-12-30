import { memo } from "react";

// 每页沿书脊向外展开，前后两条贝塞尔曲线共用控制点。
// 只画几条虚线描边，避免为每个点挂载 DOM，也不依赖字体、图片或 canvas。
type Curve = readonly [number, number, number, number, number, number];
const leaves: Curve[] = [
  [37, -15, 92, -15, 142, -19],
  [35, -22, 93, -24, 141, -25],
  [29, -29, 87, -34, 138, -33],
  [31, -38, 75, -49, 133, -43],
];
const turning: Curve[] = [
  [18, -38, 68, -66, 119, -66],
  [13, -37, 46, -80, 91, -86],
  [1, -39, 18, -82, 46, -109],
];

function sheet([a, b, c, d, x, y]: Curve, rows: number, slant: number) {
  // 近端稍宽，给书页留出透视。
  const line = (t: number) => {
    const dx = 10 * t;
    const dy = -78 * t;
    const s = 1 - t * 0.09;
    return `M${dx} ${dy}c${a * s} ${b} ${c * s} ${d} ${x * s} ${y}`;
  };
  const edge = `${line(0)}L${10 + x * 0.91} ${y - 78}c${(c - x) * 0.91} ${d - y} ${(a - x) * 0.91} ${b - y} ${-x * 0.91} ${-y}Z`;
  return (
    <g key={slant * x} transform={slant < 0 ? "matrix(-1 0 -.2564 1 0 0)" : undefined}>
      <path d={edge} fill="var(--page-chrome)" strokeWidth="2.8" />
      {rows > 0 && (
        <path d={Array.from({ length: rows }, (_, i) => line((i + 1) / (rows + 1))).join("")}
          strokeWidth="2" opacity=".74" />
      )}
    </g>
  );
}

export const MatrixBook = memo(function MatrixBook() {
  return (
    <svg className="matrix-book" aria-hidden="true" focusable="false" viewBox="0 0 384 218"
      fill="none" stroke="currentColor" strokeLinecap="round" strokeDasharray=".01 4.4">
      <g transform="translate(187 201)">
        <g opacity=".38" strokeWidth="1.8" strokeDasharray=".01 5">
          <path d="M-171 -12Q-64 -11 0 6Q75 -11 170 -12M-133 -4Q-39 -3 0 11Q43 -3 127 -4" />
        </g>
        {[-1, 1].map((side) => leaves.map((leaf, i) => sheet(leaf, i === leaves.length - 1 ? 16 : 0, side)))}
        <g className="matrix-book__turn">
          {turning.map((leaf, i) => sheet(leaf, 11 + 2 * i, 1))}
        </g>
      </g>
    </svg>
  );
});
