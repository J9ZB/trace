import "./style.css";
import { breaks, ridges } from "@app/features/cases/ridges";
import { valueName, type Clue, type Kind } from "@app/features/where/clues";
import { odds, percent } from "@app/features/where/odds";
import map from "./map.json";

const NS = "http://www.w3.org/2000/svg";
const $ = <T extends Element>(q: string) => document.querySelector<T>(q)!;
const draw = (tag: string, attrs: Record<string, string>) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

/* The fingerprint: the same lines as on the start screen of Trace. The light follows the pointer. */
const lamp = $<HTMLElement>(".lamp");
const RINGS = 40;
const GAP = 19;
const dash = breaks("trace", RINGS, GAP);
const rings = ridges("trace", RINGS, GAP);
for (const g of document.querySelectorAll(".rings")) rings.forEach((d, i) => g.append(draw("path", { d, "stroke-dasharray": dash[i] })));
const still = matchMedia("(prefers-reduced-motion: reduce)");
lamp.addEventListener("pointermove", (e) => {
  if (still.matches || e.pointerType !== "mouse") return;
  const r = lamp.getBoundingClientRect();
  lamp.dataset.held = "";
  lamp.style.setProperty("--x", `${((e.clientX - r.left) / r.width) * 100}%`);
  lamp.style.setProperty("--y", `${((e.clientY - r.top) / r.height) * 100}%`);
});

/* The country finder: the program's own table and calculation, with fewer clues to choose from. */
const GROUPS: { kind: Kind; title: string; many?: boolean; values: string[] }[] = [
  { kind: "speech", title: "Languages on the signs", many: true, values: ["fr", "de", "es", "pt", "ar", "nl"] },
  { kind: "side", title: "Cars drive on the", values: ["L", "R"] },
  { kind: "warn", title: "Warning signs", values: ["triangle", "diamond"] },
  { kind: "line", title: "Line between directions", values: ["white", "yellow"] },
  { kind: "plug", title: "Socket on the wall", values: ["A", "C", "E", "F", "G", "I", "J"] },
];
const picked = new Set(["speech:fr", "speech:de", "side:R"]);
const land = new Map<string, SVGElement>();
const world = $<SVGSVGElement>("#world");
const middle = new Map<string, [number, number]>();
for (const [id, d, x, y] of map.land as [string, string, number, number][]) {
  middle.set(id, [x, y]);
  const p = draw("path", { d });
  land.set(id, p);
  world.append(p);
}

/* The map moves to the countries that are left. */
const WHOLE = map.box.split(" ").map(Number);
let view = [...WHOLE];
let moving = 0;
function look(at: [number, number][]) {
  let to = WHOLE;
  if (at.length) {
    const xs = at.map(([x]) => x);
    const ys = at.map(([, y]) => y);
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const ratio = WHOLE[2] / WHOLE[3];
    const w = Math.min(WHOLE[2], Math.max(260, right - left + 180, (bottom - top + 90) * ratio));
    const h = w / ratio;
    const within = (v: number, size: number, i: number) => Math.min(Math.max(v, WHOLE[i]), WHOLE[i] + WHOLE[i + 2] - size);
    to = [within((left + right - w) / 2, w, 0), within((top + bottom - h) / 2, h, 1), w, h];
  }
  cancelAnimationFrame(moving);
  const from = view;
  const began = performance.now();
  const step = (now: number) => {
    const t = still.matches ? 1 : Math.min(1, Math.max(0, now - began) / 700);
    const ease = 1 - (1 - t) ** 3;
    view = from.map((v, i) => v + (to[i] - v) * ease);
    world.setAttribute("viewBox", view.join(" "));
    if (t < 1) moving = requestAnimationFrame(step);
  };
  step(began);
}

const best = $<HTMLElement>("#best");
const rows = $<HTMLElement>("#rows");
function work() {
  const clues = [...picked].map((id): Clue => {
    const [kind, value] = id.split(":") as [Kind, string];
    return { id, kind, value, label: valueName(kind, value), sure: true };
  });
  const list = clues.length ? odds(clues, {}, "people") : [];
  const live = list.filter((r) => r.p > 0);
  const top = live[0];
  for (const p of land.values()) p.style.fill = "";
  if (!top) {
    best.textContent = clues.length ? "No country fits all of these" : "Pick something you see";
    rows.replaceChildren();
    look([]);
    return;
  }
  for (const r of live) {
    const shape = land.get(r.country.id);
    const heat = Math.round(Math.sqrt(r.p / top.p) * 100);
    if (shape && heat > 4) shape.style.fill = `color-mix(in oklab, #ff4d4d ${heat}%, #3a2628)`;
  }
  look(live.filter((r) => r.p > top.p / 5 && middle.has(r.country.id)).map((r) => middle.get(r.country.id)!));
  best.textContent = `${top.country.name} ${percent(top.p, live.length === 1)}`;
  rows.replaceChildren(
    ...live.slice(0, 5).map((r) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = r.country.name;
      const bar = document.createElement("i");
      bar.style.setProperty("--p", String(r.p / top.p));
      const n = document.createElement("b");
      n.textContent = percent(r.p, live.length === 1);
      li.append(name, bar, n);
      return li;
    }),
  );
}

const form = $<HTMLElement>("#clues");
for (const g of GROUPS) {
  const set = document.createElement("fieldset");
  const title = document.createElement("legend");
  title.textContent = g.title;
  set.append(title);
  for (const v of g.values) {
    const id = `${g.kind}:${v}`;
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = valueName(g.kind, v);
    b.setAttribute("aria-pressed", String(picked.has(id)));
    b.addEventListener("click", () => {
      const on = !picked.has(id);
      if (on && !g.many) for (const other of g.values) picked.delete(`${g.kind}:${other}`);
      if (on) picked.add(id);
      else picked.delete(id);
      set.querySelectorAll("button").forEach((x, i) => x.setAttribute("aria-pressed", String(picked.has(`${g.kind}:${g.values[i]}`))));
      work();
    });
    set.append(b);
  }
  form.append(set);
}
work();

/* Photo and edges, with a line you can drag. */
const wipe = $<HTMLInputElement>("#wipe");
const pair = $<HTMLElement>(".pair");
const move = () => pair.style.setProperty("--cut", `${wipe.value}%`);
wipe.addEventListener("input", move);
move();
