import { bounds, cardTitle, groupRect, sourceBadge, str, threadPath, type Card, type CardInfo, type Rect, type Snap } from "./model";
import { platformLabel } from "@/lib/accounts";
import { plural } from "@/lib/format";
import { tr } from "@/lib/i18n";

/** Draws the board as one self-contained SVG (pictures embedded). Built from the data, not from the screen, so
 *  it does not depend on zoom, scrolling or which cards happen to be visible. */

export type Measure = (text: string, size: number, bold: boolean) => number;
export interface ExportOptions {
  images: Record<string, string>; // card id -> data: URL
  measure: Measure;
  formatDate: (iso: string) => string;
  title: string;
}

const FONT = "'Segoe UI', Arial, sans-serif";
const PAD = 40;
const HEAD = 44;
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

const esc = (s: string) =>
  // characters that XML 1.0 does not allow would make the whole file unreadable
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function plainNote(md: string): string {
  return md.replace(/^#{1,6}\s+/gm, "").replace(/^\s*[-*+]\s+/gm, "• ").replace(/(\*\*|__|~~|`)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/(^|\s)[*_](\S[^*_\n]*\S|\S)[*_]/g, "$1$2");
}

export function wrap(text: string, width: number, size: number, maxLines: number, measure: Measure, bold = false): string[] {
  const out: string[] = [];
  let cut = false;
  outer: for (const para of text.split(/\r?\n/)) {
    let line = "";
    for (let word of para.split(/\s+/)) {
      while (measure(word, size, bold) > width && word.length > 1) {
        // a word longer than the card (a URL): break it
        let n = word.length - 1;
        while (n > 1 && measure(word.slice(0, n), size, bold) > width) n--;
        if (line) { out.push(line); line = ""; }
        out.push(word.slice(0, n));
        word = word.slice(n);
        if (out.length >= maxLines) { cut = true; break outer; }
      }
      const next = line ? `${line} ${word}` : word;
      if (measure(next, size, bold) <= width) line = next;
      else {
        out.push(line);
        line = word;
        if (out.length >= maxLines) { cut = true; break outer; }
      }
    }
    out.push(line);
    if (out.length > maxLines) { cut = true; break; }
  }
  const lines = out.slice(0, maxLines);
  if (cut && lines.length) {
    let last = lines[lines.length - 1];
    while (last && measure(`${last}…`, size, bold) > width) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last}…`;
  }
  return lines;
}

export function buildSvg(snap: Snap, info: Record<string, CardInfo>, o: ExportOptions): { svg: string; width: number; height: number } {
  const cards = Object.values(snap.cards);
  const rectOf = (id: string): Rect | undefined => snap.cards[id];
  const frames = Object.values(snap.groups).map((g) => ({ g, r: groupRect(g, rectOf) })).filter((f): f is typeof f & { r: Rect } => !!f.r);
  const threads = Object.values(snap.edges).filter((e) => snap.cards[e.source_card] && snap.cards[e.target_card]).map((e) => ({ e, p: threadPath(snap.cards[e.source_card], snap.cards[e.target_card]) }));
  const box = bounds([...cards, ...frames.map((f) => f.r), ...threads.map((t) => ({ x: t.p.mid.x - 90, y: t.p.mid.y - 14, w: 180, h: 28 }))]) ?? { x: 0, y: 0, w: 400, h: 200 };
  const [vx, vy, width, height] = [box.x - PAD, box.y - PAD - HEAD, Math.ceil(box.w + 2 * PAD), Math.ceil(box.h + 2 * PAD + HEAD)];

  const out: string[] = [];
  const text = (x: number, y: number, w: number, lines: string[], size: number, color: string, bold = false, lead = 1.35) =>
    lines.forEach((l, i) => {
      if (!l) return;
      const rtl = RTL.test(l);
      out.push(`<text x="${rtl ? x + w : x}" y="${y + size + i * size * lead}" font-size="${size}" fill="${color}"${bold ? ' font-weight="600"' : ""}${rtl ? ' direction="rtl"' : ""}>${esc(l)}</text>`);
    });
  const one = (x: number, y: number, w: number, s: string, size: number, color: string, bold = false) => text(x, y, w, wrap(s.replace(/\s+/g, " "), w, size, 1, o.measure, bold), size, color, bold);
  const picture = (c: Card, x: number, y: number, w: number, h: number, fit: "meet" | "slice" = "meet", missing = tr("No preview")) => {
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#141414"/>`);
    if (o.images[c.id]) out.push(`<svg x="${x}" y="${y}" width="${w}" height="${h}"><image href="${esc(o.images[c.id])}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid ${fit}"/></svg>`);
    else one(x + 10, y + h / 2 - 8, w - 20, missing, 11, "#a3a3a3");
  };

  for (const { g, r } of frames) {
    out.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="12" fill="${g.color}" fill-opacity="0.05" stroke="${g.color}" stroke-width="1.5" stroke-dasharray="7 5"/>`);
    one(r.x + 12, r.y + 8, r.w - 24, `${g.name || tr("Group")} – ${plural(g.card_ids.length, "card")}`, 12, g.color, true);
  }
  for (const { e, p } of threads) out.push(`<path d="${p.d}" fill="none" stroke="${e.color}" stroke-width="2"${e.style === "dashed" ? ' stroke-dasharray="7 5"' : ""}/>`);

  for (const c of cards) {
    const i = info[c.id];
    const { x, y, w, h } = c;
    if (c.type === "text") {
      const size = Number(c.data.size) || 22;
      text(x + 4, y + 4, w - 8, wrap(str(c.data.text), w - 8, size, Math.max(1, Math.floor((h - 4) / (size * 1.25))), o.measure, true), size, str(c.data.color) || "#e6e9ee", true, 1.25);
      continue;
    }
    const note = c.type === "note";
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${note ? "#fde68a" : "#222222"}" stroke="${note ? "#fcd34d" : "#4d4d4d"}"/>`);
    if (note) {
      text(x + 12, y + 10, w - 24, wrap(plainNote(str(c.data.text)), w - 24, 13, Math.max(1, Math.floor((h - 20) / 17.6)), o.measure), 13, "#292524");
    } else if (c.type === "person") {
      out.push(`<circle cx="${x + 34}" cy="${y + h / 2}" r="20" fill="#313131"/>`);
      const name = cardTitle(c, i);
      out.push(`<text x="${x + 34}" y="${y + h / 2 + 5}" font-size="15" fill="#ff4d4d" text-anchor="middle" font-weight="600">${esc([...name][0]?.toUpperCase() ?? "?")}</text>`);
      const handle = str(c.data.handle) || i?.handle || "";
      one(x + 64, y + h / 2 - 28, w - 74, name, 13, "#e6e9ee", true);
      if (handle) one(x + 64, y + h / 2 - 9, w - 74, `@${handle.replace(/^@/, "")}${i?.platform ? ` · ${platformLabel(i.platform)}` : ""}`, 11, "#c2c2c2");
      if (str(c.data.role)) one(x + 64, y + h / 2 + 8, w - 74, str(c.data.role), 11, "#ff4d4d");
    } else if (c.type === "post") {
      one(x + 10, y + 8, w - 20, i?.author || tr("Unknown author"), 12, "#e6e9ee", true);
      one(x + 10, y + 25, w - 20, `${platformLabel(i?.platform ?? "")}${i?.posted_at_utc ? ` · ${o.formatDate(i.posted_at_utc)}` : tr(" · no date")}`, 10, "#c2c2c2");
      const ph = i?.image ? Math.max(0, h - 104) : 0;
      if (ph > 20) picture(c, x + 1, y + 44, w - 2, ph, "slice");
      const ty = y + 48 + (ph > 20 ? ph + 4 : 0);
      text(x + 10, ty, w - 20, wrap(i?.text ?? "", w - 20, 11, Math.max(1, Math.floor((y + h - ty - 4) / 14.9)), o.measure), 11, "#e6e9ee");
    } else {
      const badge = c.type === "media" ? sourceBadge(c, i) : c.type === "link" ? str(c.data.url) || i?.url || "" : c.type === "map" ? `${Number(c.data.lat).toFixed(6)}, ${Number(c.data.lon).toFixed(6)}` : tr("3D model, view only");
      picture(c, x + 1, y + 1, w - 2, h - 45, c.type === "link" || c.type === "map" ? "slice" : "meet", c.type === "link" ? tr("No screenshot") : tr("No preview"));
      one(x + 10, y + h - 40, w - 20, cardTitle(c, i), 12, "#e6e9ee", true);
      one(x + 10, y + h - 21, w - 20, badge, 10, "#c2c2c2");
    }
  }
  // labels last: on top of the cards they pass
  for (const { e, p } of threads) {
    if (!e.label) continue;
    const label = wrap(e.label, 160, 11, 1, o.measure, true)[0];
    const lw = o.measure(label, 11, true) + 18;
    out.push(`<rect x="${p.mid.x - lw / 2}" y="${p.mid.y - 11}" width="${lw}" height="22" rx="11" fill="#222222" stroke="${e.color}"/>`);
    out.push(`<text x="${p.mid.x}" y="${p.mid.y + 4}" font-size="11" font-weight="600" fill="${e.color}" text-anchor="middle">${esc(label)}</text>`);
  }
  const head: string[] = out.splice(0);
  one(vx + PAD, vy + 22, width - 2 * PAD, o.title, 13, "#c2c2c2", true);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${vx} ${vy} ${width} ${height}" font-family="${FONT}"><rect x="${vx}" y="${vy}" width="${width}" height="${height}" fill="#141414"/>${out.join("")}${head.join("")}</svg>`;
  return { svg, width, height };
}

// ---------------------------------------------------------------- browser side

export function canvasMeasure(): Measure {
  const ctx = document.createElement("canvas").getContext("2d")!;
  return (t, size, bold) => {
    ctx.font = `${bold ? "600 " : ""}${size}px ${FONT}`;
    return ctx.measureText(t).width;
  };
}

const toDataUrl = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = () => rej(r.error ?? new Error(tr("read failed")));
    r.readAsDataURL(b);
  });

/** Fetch every picture once (6 at a time). Returns what could not be loaded, so the user is told. */
export async function loadImages(urls: Record<string, string>): Promise<{ images: Record<string, string>; failed: number }> {
  const todo = [...new Set(Object.values(urls))];
  const got: Record<string, string> = {};
  let failed = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let u = todo.shift(); u; u = todo.shift()) {
        try {
          const r = await fetch(u);
          if (!r.ok) throw new Error(r.statusText);
          const b = await r.blob();
          if (!b.type.startsWith("image/")) throw new Error(tr("not an image"));
          got[u] = await toDataUrl(b);
        } catch {
          failed++;
        }
      }
    }),
  );
  return { images: Object.fromEntries(Object.entries(urls).filter(([, u]) => got[u]).map(([k, u]) => [k, got[u]])), failed };
}

/** SVG → PNG at 2x, less for very large boards (browsers refuse canvases beyond about 16,000 px a side). */
export async function rasterise(svg: string, width: number, height: number): Promise<string> {
  const scale = Math.min(2, 14000 / width, 14000 / height, Math.sqrt(80_000_000 / (width * height)));
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
    if (!blob) throw new Error(tr("The board is too large to draw as one picture"));
    return await toDataUrl(blob);
  } finally {
    URL.revokeObjectURL(url);
  }
}
