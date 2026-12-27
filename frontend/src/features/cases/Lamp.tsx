import { useMemo, useRef, type ReactNode } from "react";
import { lessMotion } from "@/lib/motion";
import { breaks, ridges } from "./ridges";

const RINGS = 34;
const GAP = 19;

/** The dark red field at the top of home. The lamp follows the pointer, and ridges glow where it shines. */
export function Lamp({ seed, children }: { seed: string; children: ReactNode }) {
  const root = useRef<HTMLElement>(null);
  const lines = useMemo(() => {
    const dash = breaks(seed, RINGS, GAP);
    return ridges(seed, RINGS, GAP).map((d, i) => <path key={i} d={d} strokeDasharray={dash[i]} />);
  }, [seed]);

  const ridgeLayer = (cls: string) => (
    <svg direction="ltr" className={`pointer-events-none absolute inset-0 h-full w-full ${cls}`} aria-hidden>
      <svg x="78%" y="42%" overflow="visible">
        <g fill="none" strokeWidth="7" strokeLinecap="round">{lines}</g>
      </svg>
    </svg>
  );

  return (
    <section
      ref={root}
      className="lamp relative isolate overflow-hidden"
      onPointerMove={(e) => {
        const el = root.current;
        if (!el || lessMotion()) return;
        const r = el.getBoundingClientRect();
        el.dataset.held = "";
        el.style.setProperty("--lamp-x", `${((e.clientX - r.left) / r.width) * 100}%`);
        el.style.setProperty("--lamp-y", `${((e.clientY - r.top) / r.height) * 100}%`);
      }}
    >
      <div className="lamp-ridges pointer-events-none absolute inset-0 -z-10">
        {ridgeLayer("stroke-[#6b0f1a]")}
        {ridgeLayer("lamp-glow stroke-accent")}
      </div>
      {children}
    </section>
  );
}

/** Small mark of a case, made from the same ridges. */
export function CaseMark({ path, on }: { path: string; on?: boolean }) {
  const lines = useMemo(() => ridges(path, 5, 4, 28), [path]);
  return (
    <svg viewBox="-20 -20 40 40" className={`h-11 w-11 shrink-0 rounded-md bg-lamp ${on ? "stroke-accent" : "stroke-lamp-ink"}`} fill="none" strokeWidth="1.7" aria-hidden>
      {lines.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}
