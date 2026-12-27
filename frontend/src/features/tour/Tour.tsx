import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useUi } from "@/lib/stores";
import { rtl, tr } from "@/lib/i18n";
import { placeCard, visibleBox, type Box } from "./place";
import { STEPS } from "./steps";

const SEEN = "trace.tour";

/** Offered once on Home. Afterwards it is in Help and in the search box. */
export function TourOffer() {
  const [open, setOpen] = useState(() => localStorage.getItem(SEEN) === null);
  if (!open) return null;
  const done = () => {
    localStorage.setItem(SEEN, "1");
    setOpen(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-s-[3px] border-accent bg-panel px-4 py-3" data-testid="tour-offer">
      <p className="min-w-0 flex-1 basis-72 text-[13.5px]"><b>{tr("New here?")}</b> <span className="text-muted">{tr("The tour shows what every screen is for. It takes about two minutes.")}</span></p>
      <button className="btn btn-sm btn-primary" onClick={() => { done(); useUi.getState().setTour(true); }}>{tr("Start the tour")}</button>
      <button className="btn btn-ghost btn-sm" onClick={done}>{tr("No thanks")}</button>
    </div>
  );
}

export function Tour() {
  const on = useUi((s) => s.tour);
  return on ? <Walk /> : null;
}

function Walk() {
  const navigate = useNavigate();
  const here = useLocation();
  const from = useRef(here.pathname + here.search); // where the user was before
  const [n, setN] = useState(0);
  const step = STEPS[n];
  const card = useRef<HTMLDivElement>(null);
  const [lit, setLit] = useState<Box | null>(null);
  const [at, setAt] = useState({ left: 0, top: 0 });

  const end = useCallback(() => {
    localStorage.setItem(SEEN, "1");
    useUi.getState().setTour(false);
    navigate(from.current, { replace: true });
  }, [navigate]);
  const go = useCallback((by: number) => {
    if (n + by >= STEPS.length) end();
    else setN(Math.max(0, n + by));
  }, [n, end]);

  useEffect(() => void navigate(step.path, { replace: true }), [navigate, step.path]); // Back does not go through the whole tour
  useEffect(() => card.current?.focus(), [n]);

  // The screen loads and moves while it is explained, so the place of the lit part is read again and again.
  useLayoutEffect(() => {
    let scrolled = false;
    const look = () => {
      if (window.location.pathname !== step.path) return;
      const el = (step.at && document.querySelector(step.at)) || document.querySelector("main");
      if (!el || !card.current) return;
      if (!card.current.contains(document.activeElement)) card.current.focus(); // a field of the new screen took it
      if (!scrolled && el.tagName !== "MAIN") {
        el.scrollIntoView({ block: el.clientHeight > window.innerHeight * 0.6 ? "start" : "nearest" });
        scrolled = true;
      }
      const screen = { width: window.innerWidth, height: window.innerHeight };
      const box = visibleBox(el.getBoundingClientRect(), screen, el.tagName === "MAIN" ? 0 : 6);
      if (!box) return;
      const p = placeCard(box, { width: card.current.offsetWidth, height: card.current.offsetHeight }, screen, rtl);
      setLit((o) => (o && o.left === box.left && o.top === box.top && o.width === box.width && o.height === box.height ? o : box));
      setAt((o) => (o.left === p.left && o.top === p.top ? o : p));
    };
    look();
    const timer = setInterval(look, 120);
    window.addEventListener("resize", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("resize", look);
    };
  }, [step]);

  const onKey = (e: React.KeyboardEvent) => {
    const [next, back] = rtl ? ["ArrowLeft", "ArrowRight"] : ["ArrowRight", "ArrowLeft"];
    if (e.key === "Escape") end();
    else if (e.key === next) go(1);
    else if (e.key === back) go(-1);
    else if (e.key === "Tab") {
      const all = [...card.current!.querySelectorAll<HTMLElement>("button")];
      const i = all.indexOf(document.activeElement as HTMLElement);
      all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus();
    } else return e.stopPropagation(); // Enter and Space are for the button, and no shortcut works during the tour
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="fixed inset-0 z-[90]" data-testid="tour" onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
      {lit && <div className="pointer-events-none absolute rounded-lg border-2 border-accent shadow-[0_0_0_9999px_rgb(0_0_0/0.62)] transition-all duration-200 motion-reduce:transition-none" style={lit} aria-hidden />}
      <div
        ref={card} role="dialog" aria-modal aria-labelledby="tour-title" aria-describedby="tour-text" tabIndex={-1} onKeyDown={onKey}
        className={`absolute w-[min(400px,calc(100vw-28px))] rounded-lg border border-line-strong bg-raised p-5 shadow-2xl shadow-black/70 outline-none ${lit ? "" : "opacity-0"}`} style={at}
      >
        <div className="flex items-start gap-3">
          <h2 id="tour-title" className="title flex-1 text-[28px]">{step.title}</h2>
          <button className="text-faint hover:text-fg" onClick={end} aria-label={tr("End the tour")} title={tr("End the tour")}><X className="h-4 w-4" /></button>
        </div>
        <p id="tour-text" className="mt-2 text-[14px] leading-relaxed text-muted" aria-live="polite">{step.text}</p>
        <div className="mt-4 flex items-center gap-2">
          <span className="flex-1 text-xs tabular-nums text-faint">{tr("{0} of {1}", n + 1, STEPS.length)}</span>
          {n > 0 && <button className="btn btn-sm btn-ghost" onClick={() => go(-1)}><ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" /> {tr("Back")}</button>}
          <button className="btn btn-sm btn-primary" onClick={() => go(1)}>{n + 1 === STEPS.length ? tr("Done") : <>{tr("Next")} <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" /></>}</button>
        </div>
      </div>
    </div>
  );
}
