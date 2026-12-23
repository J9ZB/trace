import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Card } from "./model";

vi.mock("@/lib/stores", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
const get = vi.fn();
const post = vi.fn();
vi.mock("@/lib/api", async (orig) => ({ ...(await orig<object>()), get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) }));
const { settleBoard, useBoard } = await import("./store");

const note = (id: string, text: string): Card => ({ id, type: "note", ref_id: null, x: 0, y: 0, w: 100, h: 50, data: { text } });
const payload = (revision: number, cards: Card[]) => ({ case: "C", revision, cards, groups: [], edges: [], info: {} });
const setText = (id: string, text: string) => useBoard.getState().commit((s) => ({ ...s, cards: { ...s.cards, [id]: { ...s.cards[id], data: { text } } } }));

describe("board store", () => {
  beforeEach(async () => {
    get.mockReset();
    post.mockReset();
    get.mockResolvedValue(payload(5, [note("a", "old")]));
    await useBoard.getState().load();
  });

  it("reloads when another window saved before a send", async () => {
    post.mockResolvedValueOnce({ card: note("n", "sent"), info: {}, revision: 7 }); // 6 was someone else's
    get.mockResolvedValue(payload(7, [note("a", "theirs"), note("n", "sent")]));
    await useBoard.getState().send("C", "media", 1, {});
    expect(useBoard.getState().snap.cards.a.data.text).toBe("theirs");
  });

  it("keeps an edit made while a send is on its way, and saves it afterwards", async () => {
    let answer: (v: unknown) => void = () => undefined;
    post.mockReturnValueOnce(new Promise((r) => (answer = r))).mockResolvedValueOnce({ revision: 7, info: {} });
    const sending = useBoard.getState().send("C", "media", 1, {});
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    setText("a", "mine");
    const flushed = useBoard.getState().flush(); // autosave fires now: it must wait, not race
    expect(post).toHaveBeenCalledTimes(1);
    answer({ card: note("n", "sent"), info: {}, revision: 6 });
    await sending;
    expect(await flushed).toBe(true);
    expect(post).toHaveBeenLastCalledWith("/api/board/changes", expect.objectContaining({ revision: 6 }));
    expect(post.mock.lastCall![1].upsert.cards.map((c: Card) => c.id)).toEqual(["a"]);
    expect(Object.keys(useBoard.getState().snap.cards).sort()).toEqual(["a", "n"]);
    useBoard.getState().undo(); // undoes the text, not the card that was sent
    expect(Object.keys(useBoard.getState().snap.cards).sort()).toEqual(["a", "n"]);
    expect(useBoard.getState().snap.cards.a.data.text).toBe("old");
  });

  it("tells the caller when a send fails and stays usable", async () => {
    post.mockRejectedValueOnce(new Error("no")).mockResolvedValueOnce({ revision: 6, info: {} });
    await expect(useBoard.getState().send("C", "media", 1, {})).rejects.toThrow("no");
    setText("a", "later");
    expect(await useBoard.getState().flush()).toBe(true);
  });

  it("saves pending edits before a case may close, and stops when it cannot", async () => {
    setText("a", "last words");
    post.mockResolvedValueOnce({ revision: 6, info: {} });
    expect(await settleBoard()).toBe(true);
    expect(post.mock.lastCall![1].upsert.cards[0].data.text).toBe("last words");
    setText("a", "too late");
    post.mockRejectedValueOnce(new Error("offline"));
    expect(await settleBoard()).toBe(false);
  });
});
