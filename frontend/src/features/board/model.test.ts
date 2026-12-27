import { describe, expect, it } from "vitest";
import { addToGroup, align, bounds, copyPart, counts, diff, distribute, emptySnap, frameTime, freeNear, groupCards, groupRect, insideFile, matches, pastePart, placeBlock, removeItems, threadPath, type Card, type Snap } from "./model";
import { safeUrl } from "@/lib/safeUrl";
import { buildSvg, plainNote, wrap } from "./exportSvg";

const card = (id: string, x: number, y: number, p: Partial<Card> = {}): Card => ({ id, type: "note", ref_id: null, x, y, w: 100, h: 50, data: { text: id }, ...p });
const board = (): Snap => ({
  cards: { a: card("a", 0, 0), b: card("b", 130, 10), c: card("c", 400, 90) },
  groups: { g: { id: "g", name: "Clues", color: "#2dd4bf", card_ids: ["a", "b"] } },
  edges: { e: { id: "e", source_card: "a", target_card: "c", label: "same", relation: "related", color: "#94a3b8", style: "solid" } },
});
const measure = (t: string, size: number) => t.length * size * 0.5;

describe("board model", () => {
  it("diff sends only what changed", () => {
    const s = board();
    expect(diff(s, s)).toBeNull();
    const t = { ...s, cards: { ...s.cards, a: { ...s.cards.a, x: 5 } } };
    expect(diff(s, t)?.upsert.cards.map((c) => c.id)).toEqual(["a"]);
    expect(diff(s, emptySnap())?.remove).toEqual({ cards: ["a", "b", "c"], groups: ["g"], edges: ["e"] });
  });

  it("deleting a card removes its threads and group membership", () => {
    const s = removeItems(board(), { cards: ["a"] });
    expect(s.edges).toEqual({});
    expect(s.groups.g.card_ids).toEqual(["b"]);
    expect(removeItems(s, { cards: ["b"] }).groups).toEqual({});
  });

  it("a card is in one group at most", () => {
    const { snap, id } = groupCards(board(), ["b", "c"], "New", "#3b82f6");
    expect(snap.groups.g.card_ids).toEqual(["a"]);
    expect(snap.groups[id].card_ids).toEqual(["b", "c"]);
    expect(addToGroup(snap, ["a"], id).groups).toEqual({ [id]: { ...snap.groups[id], card_ids: ["b", "c", "a"] } });
  });

  it("aligns and distributes", () => {
    const s = align(board(), ["a", "b", "c"], "bottom");
    expect(Object.values(s.cards).map((c) => c.y)).toEqual([90, 90, 90]);
    const d = distribute(board(), ["a", "b", "c"], "x");
    expect(d.cards.b.x).toBe(200); // 100 of free space on both sides
    expect([d.cards.a.x, d.cards.c.x]).toEqual([0, 400]);
  });

  it("pastes with new ids and keeps inner threads and groups", () => {
    const s = board();
    const r = pastePart(s, copyPart(s, ["a", "b", "c"]), 40, 40);
    expect(counts(r.snap)).toBe("6 cards, 2 groups, 2 threads");
    expect(r.ids.some((i) => i in s.cards)).toBe(false);
    expect(copyPart(s, ["a"])).toEqual({ cards: { a: s.cards.a }, groups: {}, edges: {} });
  });

  it("places new cards on free ground", () => {
    const s = board();
    const p = freeNear(s, 0, 0, 100, 50);
    expect(Object.values(s.cards).some((c) => p.x < c.x + c.w && c.x < p.x + 100 && p.y < c.y + c.h && c.y < p.y + 50)).toBe(false);
  });

  it("places thousands of cards quickly and without overlap", () => {
    const at = placeBlock(board(), 0, 0, Array.from({ length: 5000 }, () => ({ w: 240, h: 210 })));
    expect(new Set(at.map((p) => `${p.x},${p.y}`)).size).toBe(5000);
    const taken = Object.values(board().cards);
    expect(at.some((p) => taken.some((c) => p.x < c.x + c.w && c.x < p.x + 240 && p.y < c.y + c.h && c.y < p.y + 210))).toBe(false);
  });

  it("3D files may only load what is inside them", () => {
    expect(insideFile("blob:http://localhost/1")).toBe("blob:http://localhost/1");
    for (const u of ["http://evil.example/a.png", "//evil.example/a", "texture.png"]) expect(insideFile(u)).toBe("data:,");
  });

  it("threads start and end on the card edges", () => {
    const p = threadPath({ x: 0, y: 0, w: 100, h: 50 }, { x: 300, y: 0, w: 100, h: 50 });
    expect(p.d.startsWith("M100,25 ")).toBe(true);
    expect(p.d.endsWith(" 300,25")).toBe(true);
    expect(p.mid).toEqual({ x: 200, y: 25 });
  });

  it("frames surround the cards", () => {
    const s = board();
    expect(groupRect(s.groups.g, (i) => s.cards[i])).toEqual({ x: -20, y: -40, w: 270, h: 120 });
    expect(bounds([])).toBeNull();
  });

  it("only web addresses become links", () => {
    expect(safeUrl("example.com/a")).toBe("https://example.com/a");
    for (const bad of ["javascript:alert(1)", "file:///c:/x", "data:text/html,x", ""]) expect(safeUrl(bad)).toBeNull();
  });

  it("formats frame times and searches text", () => {
    expect(frameTime(1010)).toBe("0:01.010");
    expect(frameTime(61999.9)).toBe("1:02.000");
    expect(matches(card("z", 0, 0, { data: { text: "Red Van" } }), undefined, "red v")).toBe(true);
  });
});

describe("board export", () => {
  const opts = { images: { a: "data:image/png;base64,AAAA" }, measure, formatDate: (d: string) => d, title: "T <1>" };

  it("wraps, breaks long words and marks cut text", () => {
    expect(wrap("aa bb cc", 25, 10, 5, measure)).toEqual(["aa bb", "cc"]);
    expect(wrap("abcdefghij", 25, 10, 5, measure)).toEqual(["abcde", "fghij"]);
    expect(wrap("aa bb cc dd", 25, 10, 1, measure)).toEqual(["aa b…"]);
  });

  it("is valid XML with user text escaped", () => {
    const s = board();
    s.cards.a = { ...s.cards.a, data: { text: '<script>"x"</script> & \u0001\ud800' } };
    const { svg, width, height } = buildSvg(s, {}, opts);
    expect(svg).not.toContain("<script");
    expect(svg).toContain("&lt;script&gt;");
    // eslint-disable-next-line no-control-regex
    expect(svg).not.toMatch(/\u0001|[\ud800-\udfff]/);
    expect(svg).toContain("Clues – 2 cards");
    expect(width).toBeGreaterThan(500);
    expect(height).toBeGreaterThan(200);
  });

  it("writes Arabic right to left and embeds pictures", () => {
    const s = emptySnap();
    s.cards.a = card("a", 0, 0, { type: "media", ref_id: 1, w: 240, h: 210 });
    s.cards.b = card("b", 300, 0, { data: { text: "مرحبا" } });
    const { svg } = buildSvg(s, { a: { name: "x.jpg", kind: "image", source: "file" } }, opts);
    expect(svg).toContain('direction="rtl"');
    expect(svg).toContain('href="data:image/png;base64,AAAA"');
    expect(svg).toContain("from device");
  });

  it("strips note markup", () => {
    expect(plainNote("## Head\n- **one**\n- [two](http://x)")).toBe("Head\n• one\n• two");
  });
});
