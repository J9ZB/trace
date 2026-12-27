import { caseUrl } from "@/lib/caseSwitch";

export interface ThumbBox {
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  hit?: boolean;
}

/** Image (or one video frame) exactly as stored, scaled down, with boxes in source-pixel coordinates on top. */
export function BoxedThumb({
  evidenceId,
  kind,
  frameIndex,
  width,
  height,
  boxes,
  className = "",
  maxSide = 480,
}: {
  evidenceId: number;
  kind: string;
  frameIndex: number | null;
  width: number;
  height: number;
  boxes: ThumbBox[];
  className?: string;
  maxSide?: number;
}) {
  const src =
    kind === "video" && frameIndex !== null
      ? caseUrl(`/api/viewer/${evidenceId}/frame/${frameIndex}?max_side=${maxSide}`)
      : caseUrl(`/api/viewer/${evidenceId}/render?max_side=${maxSide}`);
  const stroke = Math.max(width, height) / 220;
  return (
    <div dir="ltr" className={`relative overflow-hidden bg-bg ${className}`} style={{ aspectRatio: `${width} / ${height}` }}>
      <img src={src} alt="" className="absolute inset-0 h-full w-full" loading="lazy" draggable={false} />
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" data-testid="thumb-boxes">
        {boxes.map((b, i) => (
          <g key={i}>
            <rect
              x={b.x}
              y={b.y}
              width={b.w}
              height={b.h}
              fill={b.hit ? "rgba(250,204,21,0.18)" : "none"}
              stroke={b.hit ? "#facc15" : "rgba(45,212,191,0.85)"}
              strokeWidth={b.hit ? stroke * 1.4 : stroke}
              data-hit={b.hit ? "1" : undefined}
            />
          </g>
        ))}
      </svg>
      {boxes.some((b) => b.label) && (
        <div className="pointer-events-none absolute inset-0">
          {boxes
            .filter((b) => b.label)
            .slice(0, 6)
            .map((b, i) => (
              <span
                key={i}
                className="absolute rounded-sm bg-bg/85 px-1 text-[11px] leading-4 font-medium text-accent"
                style={{ left: `${(b.x / width) * 100}%`, top: `${Math.max(0, (b.y / height) * 100)}%` }}
              >
                {b.label}
              </span>
            ))}
        </div>
      )}
    </div>
  );
}
