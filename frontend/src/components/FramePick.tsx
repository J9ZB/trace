import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { get } from "@/lib/api";
import { tx } from "@/lib/i18n";

/** The number of one frame of a video. */
export function FramePick({ id, frame, onFrame, small, label }: { id: number; frame: number; onFrame: (n: number) => void; /** one short box for a title bar */ small?: boolean; label?: string }) {
  const info = useQuery({ queryKey: ["terrain-video", id], queryFn: () => get<{ video: { count: number } }>(`/api/viewer/${id}/info`) });
  const last = (info.data?.video.count ?? 1) - 1;
  const [text, setText] = useState(String(frame));
  useEffect(() => setText(String(frame)), [frame]);
  const go = () => {
    const n = Math.min(last, Math.max(0, Math.round(Number(text) || 0)));
    setText(String(n));
    // leaving the box without a new number must not count as a new frame: marks on the picture would be lost
    if (n !== frame) onFrame(n);
  };
  const box = <input className={`input ${small ? "h-7 w-20" : ""}`} type="number" min={0} max={last} value={text} disabled={!info.data} aria-label={label} title={label && `${label} (0–${last.toLocaleString("en-US")})`} onChange={(e) => setText(e.target.value)} onBlur={go} onKeyDown={(e) => e.key === "Enter" && go()} />;
  if (small) return box;
  return (
    <label className="w-44"><span className="label">{tx("Frame (0 to {0})", last.toLocaleString("en-US"))}</span>
      {box}
    </label>
  );
}
