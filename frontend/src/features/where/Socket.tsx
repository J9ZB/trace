/** What a socket of each type looks like from the front, simplified: enough to find the letter for one seen in a photo. */
const hole = (x: number, y: number, r = 3.2) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} />;
const slot = (x: number, y: number, w: number, h: number, turn = 0) => <rect key={`${x}-${y}`} x={x - w / 2} y={y - h / 2} width={w} height={h} rx={0.8} transform={turn ? `rotate(${turn} ${x} ${y})` : undefined} />;
const half = (x: number, y: number, r: number, down = true) => <path key={`half-${x}`} d={`M${x - r} ${y}a${r} ${r} 0 0 ${down ? 0 : 1} ${2 * r} 0z`} />;

const FACE: Record<string, JSX.Element[]> = {
  A: [slot(15, 20, 3, 10), slot(25, 20, 3, 10)],
  B: [slot(14, 16, 3, 10), slot(26, 16, 3, 10), half(20, 27, 3.6, false), slot(20, 28, 7.2, 3)],
  C: [hole(13.5, 20, 2.8), hole(26.5, 20, 2.8)],
  D: [hole(20, 11.5, 4.2), hole(12.5, 25), hole(27.5, 25)],
  E: [hole(20, 11, 2.6), hole(12.5, 22), hole(27.5, 22)],
  F: [hole(12.5, 20), hole(27.5, 20), slot(20, 5.6, 7, 3.4), slot(20, 34.4, 7, 3.4)],
  G: [slot(20, 11.5, 4, 9), slot(11.5, 26, 8, 4), slot(28.5, 26, 8, 4)],
  H: [slot(12, 16, 3.4, 9, 30), slot(28, 16, 3.4, 9, -30), slot(20, 28, 3.4, 9)],
  I: [slot(13, 16, 3.2, 10, 30), slot(27, 16, 3.2, 10, -30), slot(20, 28, 3.2, 9)],
  J: [hole(11, 18.5, 2.8), hole(29, 18.5, 2.8), hole(20, 24, 2.8)],
  K: [hole(12.5, 16), hole(27.5, 16), half(20, 25, 5)],
  L: [hole(11, 20, 2.8), hole(20, 20, 2.8), hole(29, 20, 2.8)],
  M: [hole(20, 11, 5.2), hole(11.5, 26, 4.2), hole(28.5, 26, 4.2)],
  N: [hole(11, 22, 2.8), hole(29, 22, 2.8), hole(20, 17, 2.8)],
  O: [hole(12.5, 15.5, 2.8), hole(27.5, 15.5, 2.8), half(20, 25, 4)],
};
const ROUND = "CEFKO";
export const PLUGS = Object.keys(FACE);

export function Socket({ type, className = "h-9 w-9" }: { type: string; className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden>
      {ROUND.includes(type) ? <circle cx="20" cy="20" r="18" fill="#efe6dd" /> : <rect x="3" y="3" width="34" height="34" rx="5" fill="#efe6dd" />}
      <g fill="#1a1414">{FACE[type]}</g>
      {type === "E" && <circle cx="20" cy="11" r="1.1" fill="#efe6dd" />}
    </svg>
  );
}
