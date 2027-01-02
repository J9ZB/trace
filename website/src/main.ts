import { picture } from "./draw";
import "./style.css";
import { breaks, ridges } from "@app/features/cases/ridges";
import { valueName, type Clue, type Kind } from "@app/features/where/clues";
import { odds, percent } from "@app/features/where/odds";
import map from "./map.json";
import walk from "./walk.json";
import { position, utc } from "./sun";

/* The bar at the top: which section you are in, and the menu on small screens. */
const menu = document.querySelector<HTMLElement>("#menu")!;
const burger = document.querySelector<HTMLButtonElement>("#burger")!;
const open = (on: boolean) => {
  menu.classList.toggle("shown", on);
  burger.setAttribute("aria-expanded", String(on));
};
burger.addEventListener("click", () => open(!menu.classList.contains("shown")));
menu.addEventListener("click", (e) => (e.target as Element).closest("a") && open(false));
addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !menu.classList.contains("shown")) return;
  open(false);
  burger.focus();
});
const links = [...menu.querySelectorAll("a")];
const here = () => {
  let at = "";
  for (const s of document.querySelectorAll<HTMLElement>("main > section")) if (s.getBoundingClientRect().top < innerHeight * 0.4) at = s.id;
  if (at === "solve") at = "tools";
  if (at === "shadow" || at === "closer") at = "try";
  for (const a of links) {
    if (a.hash === `#${at}`) a.setAttribute("aria-current", "true");
    else a.removeAttribute("aria-current");
  }
};
addEventListener("scroll", here, { passive: true });
here();

/* The screens of the app. */
const tabs = [...document.querySelectorAll<HTMLButtonElement>("[role=tab]")];
const show = (n: number) => {
  document.querySelector(".shots")!.classList.add("new");
  tabs.forEach((t, i) => {
    t.setAttribute("aria-selected", String(i === n));
    t.tabIndex = i === n ? 0 : -1;
    document.getElementById(t.getAttribute("aria-controls")!)!.hidden = i !== n;
  });
  const bar = tabs[n].parentElement!;
  bar.scrollTo({ left: tabs[n].offsetLeft - bar.offsetLeft - (bar.clientWidth - tabs[n].offsetWidth) / 2 });
};
tabs.forEach((t, i) => {
  t.addEventListener("click", () => show(i));
  t.addEventListener("keydown", (e) => {
    const to = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    show(to);
    tabs[to].focus();
  });
});

const NS = "http://www.w3.org/2000/svg";
const $ = <T extends Element>(q: string) => document.querySelector<T>(q)!;
const draw = (tag: string, attrs: Record<string, string>) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

/* On small screens the lists of tools fold, and only the first one starts open. */
const narrow = matchMedia("(max-width: 48rem)");
const groups = [...document.querySelectorAll<HTMLDetailsElement>(".groups details")];
const fold = () => groups.forEach((g, i) => {
  g.open = !narrow.matches || i === 0;
  g.querySelector("summary")!.tabIndex = narrow.matches ? 0 : -1;
});
narrow.addEventListener("change", fold);
fold();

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

/* One photo, step by step. The numbers and lines come from the program. */
const bars = (box: HTMLElement, list: [string, number, string][]) =>
  box.replaceChildren(
    ...list.map(([label, part, value]) => {
      const li = document.createElement("li");
      const [name, bar, n] = ["span", "i", "b"].map((t) => document.createElement(t));
      name.textContent = label;
      bar.style.setProperty("--p", String(part));
      n.textContent = value;
      li.append(name, bar, n);
      return li;
    }),
  );
const stage = $<HTMLElement>(".stage");
{
  const marks = $("#marks");
  marks.append(
    draw("path", { class: "found", d: "M308 452H394V488H308Z" }),
    draw("path", { class: "words", d: "M132 462H182V490H132ZM110 538H197V567H110ZM511 428H562V465H511ZM500 563H588V609H500Z" }),
    draw("path", { class: "ridge", d: walk.seen, pathLength: "1" }),
    draw("path", { class: "horizon", d: walk.calc }),
  );
  const [low, high] = [Math.min(...walk.grid), Math.max(...walk.grid)];
  const heat = $("#heat");
  walk.grid.forEach((v, i) => {
    const [x, y] = [600 + ((i % 7) - 3) * 126, 450 + (Math.floor(i / 7) - 3) * 124];
    const cell = draw("rect", { x: String(x - 60), y: String(y - 59), width: "120", height: "118", rx: "6", "fill-opacity": (0.05 + 0.85 * (1 - (v - low) / (high - low)) ** 5).toFixed(2) });
    cell.style.animationDelay = `${(i % 7) * 40 + Math.floor(i / 7) * 60}ms`;
    heat.append(cell);
    if (v !== low) return;
    // the camera: 64 degrees wide, towards 330
    const ray = (a: number) => `${(x + 230 * Math.sin((a * Math.PI) / 180)).toFixed(0)} ${(y - 230 * Math.cos((a * Math.PI) / 180)).toFixed(0)}`;
    queueMicrotask(() => heat.append(draw("path", { class: "cone", d: `M${x} ${y}L${ray(298)}A230 230 0 0 1 ${ray(362)}Z` }), draw("circle", { class: "spot", cx: String(x), cy: String(y), r: "15" })));
  });
  const german = odds([["speech", "de"], ["side", "R"]].map(([kind, value]) => ({ id: `${kind}:${value}`, kind: kind as Kind, value, label: value, sure: true })), {}, "people").filter((r) => r.p > 0);
  bars($("#odds"), german.slice(0, 5).map((r) => [r.country.name, r.p / german[0].p, percent(r.p, german.length === 1)]));
  bars($("#places"), (walk.places as [string, number][]).slice(0, 5).map(([name, score]) => [name, score / 100, String(score)]));
  const steps = [...document.querySelectorAll<HTMLButtonElement>("#walk button")];
  steps.forEach((b, n) =>
    b.addEventListener("click", () => {
      steps.forEach((x, i) => x.setAttribute("aria-expanded", String(i === n)));
      stage.dataset.step = String(n);
      // on phones the photo stays on top: bring the opened step right below it
      if (getComputedStyle(stage).position !== "sticky") return;
      const under = parseFloat(getComputedStyle(stage).top) + stage.offsetHeight;
      scrollBy({ top: b.getBoundingClientRect().top - under, behavior: still.matches ? "instant" : "smooth" });
    }),
  );
}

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
    if (shape && heat > 4) shape.style.fill = `color-mix(in oklab, #ff4d4d ${heat}%, #43242a)`;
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

const press = () => form.querySelectorAll<HTMLElement>("button").forEach((x) => x.setAttribute("aria-pressed", String(picked.has(x.dataset.id!))));
$("#clear").addEventListener("click", () => {
  picked.clear();
  press();
  work();
});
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
    b.dataset.id = id;
    const name = valueName(g.kind, v);
    b.innerHTML = picture(g.kind, v);
    if (g.kind === "plug") {
      b.className = "socket";
      b.setAttribute("aria-label", name);
      b.title = name;
    } else b.append(name);
    b.setAttribute("aria-pressed", String(picked.has(id)));
    b.addEventListener("click", () => {
      const on = !picked.has(id);
      if (on && !g.many) for (const other of g.values) picked.delete(`${g.kind}:${other}`);
      if (on) picked.add(id);
      else picked.delete(id);
      press();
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

/* The 3D model: pictures of it from all around, fetched when you scroll near it. */
const VIEWS = 48;
const spin = $<HTMLInputElement>("#spin");
const turn = $<HTMLElement>(".turn");
const model = $<HTMLCanvasElement>("#model");
const views: HTMLImageElement[] = [];
const face = () => {
  const n = Number(spin.value);
  spin.setAttribute("aria-valuetext", `${Math.round((n * 360) / VIEWS)} degrees`);
  const view = views[n];
  if (!view?.complete || !view.naturalWidth) return;
  model.getContext("2d")?.drawImage(view, 0, 0, model.width, model.height);
  model.dataset.view = String(n);
};
const fetchViews = () => {
  if (views.length) return;
  for (let n = 0; n < VIEWS; n++) {
    const view = (views[n] = new Image());
    view.onload = () => Number(spin.value) === n && face();
    view.src = `/img/turn/${String(n).padStart(2, "0")}.webp`;
  }
};
new IntersectionObserver((seen, watch) => {
  if (!seen.some((s) => s.isIntersecting)) return;
  watch.disconnect();
  fetchViews();
}, { rootMargin: "900px" }).observe(turn);
spin.addEventListener("input", face);
let grip: { x: number; n: number } | null = null;
turn.addEventListener("pointerdown", (e) => {
  if (e.target === spin) return;
  grip = { x: e.clientX, n: Number(spin.value) };
  turn.setPointerCapture(e.pointerId);
});
turn.addEventListener("pointermove", (e) => {
  if (!grip) return;
  const n = grip.n + Math.round(((e.clientX - grip.x) / turn.clientWidth) * VIEWS * 0.8);
  spin.value = String(((n % VIEWS) + VIEWS) % VIEWS);
  face();
});
for (const end of ["pointerup", "pointercancel"]) turn.addEventListener(end, () => (grip = null));

/* Sun and shadow: the same sums as in the program, drawn as a dome over the ground. You look towards the
   side the sun is on: to the south in the northern half of the world, to the north in the southern half. */
let facing = -1;
/* */
const PLACES: [string, number, number, string][] = [
  ["Giza, Egypt", 29.9792, 31.1342, "Africa/Cairo"],
  ["Reykjavik, Iceland", 64.1466, -21.9426, "Atlantic/Reykjavik"],
  ["London, England", 51.5007, -0.1246, "Europe/London"],
  ["Tokyo, Japan", 35.6586, 139.7454, "Asia/Tokyo"],
  ["Singapore", 1.2868, 103.8545, "Asia/Singapore"],
  ["Rio de Janeiro, Brazil", -22.9519, -43.2105, "America/Sao_Paulo"],
  ["Sydney, Australia", -33.8568, 151.2153, "Australia/Sydney"],
];
const YEAR = 2026;
const R = 250;
const POLE = 74;
const [place, day, time] = [$<HTMLSelectElement>("#place"), $<HTMLInputElement>("#day"), $<HTMLInputElement>("#time")];
place.append(...PLACES.map(([name], i) => new Option(name, String(i))));
const deg = Math.PI / 180;
/** East, north and up, as a point on the screen. */
const at = (e: number, n: number, u: number): [number, number] => [e * facing, -n * facing * 0.42 - u * 0.907];
const onDome = (az: number, h: number) => at(R * Math.sin(az * deg) * Math.cos(h * deg), R * Math.cos(az * deg) * Math.cos(h * deg), R * Math.sin(h * deg));
const points = (list: [number, number][]) => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
const sky = $<SVGSVGElement>("#sky");
const ground = draw("ellipse", { rx: String(R), ry: String(R * 0.42), stroke: "#f3ece4", "stroke-width": "1.5" });
const marks = draw("g", { stroke: "#f3ece4", "stroke-width": "1.5" });
for (let a = 0; a < 360; a += 15) {
  const [x1, y1] = onDome(a, 0);
  const k = a % 90 ? 0.965 : 0.92;
  marks.append(draw("line", { x1: String(x1), y1: String(y1), x2: String(x1 * k), y2: String(y1 * k) }));
}
const letters = draw("g", { class: "letters" });
const names = ["N", "E", "S", "W"].map((l) => {
  const t = draw("text", {});
  t.textContent = l;
  letters.append(t);
  return t;
});
const seasons = draw("path", { fill: "none", stroke: "#f2d94e", "stroke-opacity": ".28", "stroke-width": "1.5" });
const hours = draw("g", { class: "hours" });
const shade = draw("polygon", { fill: "#0b0909", "fill-opacity": "0.78" });
const path = draw("path", { fill: "none", stroke: "#f2d94e", "stroke-width": "2.5", "stroke-linecap": "round" });
const ray = draw("line", { stroke: "#f2d94e", "stroke-width": "1.5", "stroke-dasharray": "3 7" });
const disc = draw("circle", { r: "15", fill: "#f2d94e" });
const [left, right] = [draw("polygon", {}), draw("polygon", {})];
{
  const w = 9;
  const [a, b, c] = [at(w, w, 0), at(-w, w, 0), at(-w, -w, 0)]; // as you look at it
  const up = (p: [number, number], h: number, s: number): [number, number] => [p[0] * s, p[1] * s - h * 0.907];
  left.setAttribute("points", points([a, b, up(b, POLE - 12, 0.7), at(0, 0, POLE), up(a, POLE - 12, 0.7)]));
  right.setAttribute("points", points([b, c, up(c, POLE - 12, 0.7), at(0, 0, POLE), up(b, POLE - 12, 0.7)]));
}
sky.append(ground, marks, letters, shade, seasons, path, hours, ray, left, right, disc);
const WINDS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
const wind = (a: number) => WINDS[Math.round((((a % 360) + 360) % 360) / 45) % 8];
const two = (n: number) => String(n).padStart(2, "0");
/** The way of the sun over one day, as a line, and its full hours. */
function way(d: number, lat: number, lon: number, zone: string): [string, [number, number, number][]] {
  const midnight = utc(YEAR, d, 0, zone);
  const full: [number, number, number][] = [];
  let line = "";
  let pen = false;
  for (let k = 0; k <= 288; k++) {
    const p = position(midnight + k * 300, lat, lon);
    if (p.height < 0) { pen = false; continue; }
    const [x, y] = onDome(p.azimuth, p.height);
    line += `${pen ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    pen = true;
    if (k % 36 === 0 && k < 288 && p.height > 4) full.push([k / 12, x, y]);
  }
  return [line, full];
}
function shine() {
  const [name, lat, lon, zone] = PLACES[Number(place.value)];
  const [d, m] = [Number(day.value), Number(time.value)];
  const now = utc(YEAR, d, m, zone);
  const s = position(now, lat, lon);
  facing = lat < 0 ? 1 : -1;
  names.forEach((t, i) => {
    const [px, py] = at(Math.sin(i * 90 * deg) * (R + 24), Math.cos(i * 90 * deg) * (R + 44), 0);
    t.setAttribute("x", String(px));
    t.setAttribute("y", String(py));
  });
  const [line, full] = way(d, lat, lon, zone);
  // the longest and the shortest day of the year
  seasons.setAttribute("d", way(172, lat, lon, zone)[0] + way(355, lat, lon, zone)[0]);
  hours.replaceChildren(...full.flatMap(([h, hx, hy]) => {
    const t = draw("text", { x: String(hx), y: String(hy - 16) });
    t.textContent = String(h);
    return [draw("circle", { cx: String(hx), cy: String(hy), r: "4" }), t];
  }));
  path.setAttribute("d", line);
  const up = s.height > 0;
  const [x, y] = onDome(s.azimuth, s.height);
  for (const el of [disc, ray, shade]) el.style.display = up ? "" : "none";
  disc.setAttribute("cx", String(x));
  disc.setAttribute("cy", String(y));
  ray.setAttribute("x1", String(x));
  ray.setAttribute("y1", String(y));
  ray.setAttribute("x2", "0");
  ray.setAttribute("y2", String(-POLE * 0.907));
  // low sun is red, high sun is pale; at night the ground goes dark
  const high = Math.min(1, Math.max(0, s.height / 35));
  ground.style.fill = up ? `color-mix(in oklab, #d9b98c ${Math.round(high * 100)}%, #a5402f)` : "#241a26";
  marks.style.opacity = up ? ".55" : ".3";
  const lit = Math.sin(s.azimuth * deg) * facing > 0;
  left.style.fill = up ? "#c9161f" : "#4a1016";
  right.style.fill = up && lit ? "#ff5a55" : up ? "#7d0f1a" : "#380b11";
  const ratio = up ? 1 / Math.tan(s.height * deg) : 0;
  if (up) {
    const long = Math.min(POLE * ratio, R);
    const a = (s.azimuth + 180) * deg;
    const [e, n] = [Math.sin(a), Math.cos(a)];
    const w = 9;
    const far = Math.max(0, long - 10);
    const t = long < R ? 5 : 8;
    shade.setAttribute("points", points([at(-n * w, e * w, 0), at(n * w, -e * w, 0), at(e * far + n * t, n * far - e * t, 0), ...(long < R ? [at(e * long, n * long, 0)] : []), at(e * far - n * t, n * far + e * t, 0)]));
  }
  $("#day-text").textContent = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(Date.UTC(YEAR, 0, d));
  $("#time-text").textContent = `${two(Math.floor(m / 60))}:${two(m % 60)}`;
  $("#sun-high").textContent = up ? `The sun is ${Math.round(s.height)}\u00b0 high` : "The sun is down";
  $("#sun-more").textContent = up
    ? `Something 1 m tall in ${name.split(",")[0]} has a shadow ${ratio > 100 ? "more than 100 m long" : `of ${ratio.toFixed(ratio < 10 ? 2 : 0)} m`}, pointing ${wind(s.azimuth + 180)}.`
    : line ? "Move the time until it comes up." : "It doesn't come up at all on this day.";
}
for (const el of [place, day, time]) el.addEventListener("input", shine);
shine();

/* The demos show themselves once when you reach them, and stop as soon as you touch them. */
function play(box: Element, ms: number, frame: (t: number) => void, end?: () => void) {
  if (still.matches) return;
  let run = 0;
  const hands = ["pointerdown", "keydown", "input"];
  const stop = (e?: Event) => {
    watch.disconnect();
    cancelAnimationFrame(run);
    for (const h of hands) box.removeEventListener(h, stop, true);
    if (e?.type !== "input") end?.();
  };
  const watch = new IntersectionObserver((seen) => {
    if (!seen.some((s) => s.isIntersecting)) return;
    watch.disconnect();
    const began = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, now - began) / ms);
      if (t === 1) return stop();
      frame(t);
      run = requestAnimationFrame(step);
    };
    step(began);
  }, { threshold: 0.5 });
  watch.observe(box);
  for (const h of hands) box.addEventListener(h, stop, true);
}
const soft = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);

const START = [...picked];
let ticked = -1;
const tick = (n: number) => {
  if (n === ticked) return;
  ticked = n;
  picked.clear();
  for (const id of START.slice(0, n)) picked.add(id);
  press();
  work();
};
play($(".desk"), 3200, (t) => tick(Math.floor(t * 4)), () => ticked >= 0 && tick(START.length));

play($("#shadow"), 3000, (t) => {
  time.value = String(360 + Math.round((soft(t) * 210) / 5) * 5);
  shine();
}, () => {
  time.value = "570";
  shine();
});

play(pair, 1900, (t) => pair.style.setProperty("--cut", `${100 - 48 * soft(t)}%`), move);
play(turn, 9000, (t) => {
  spin.value = String(Math.round(soft(t) * VIEWS) % VIEWS);
  face();
});
