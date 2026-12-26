import { afterEach, describe, expect, it, vi } from "vitest";

let board = true;
vi.mock("@/features/board/store", () => ({ settleBoard: () => Promise.resolve(board) }));
vi.stubGlobal("window", globalThis);
vi.stubGlobal("document", { activeElement: null });
vi.stubGlobal("HTMLElement", class {});
const { leave, saveAll } = await import("./leave");
const { api } = await import("./api");

afterEach(() => { board = true; });

describe("closing the window", () => {
  it("waits for a change that is on its way", async () => {
    let answer = (_: Response) => {};
    vi.stubGlobal("fetch", () => new Promise<Response>((r) => (answer = r)));
    const change = api("/x", { method: "PATCH", json: {} });
    let said: boolean | null = null;
    const all = saveAll().then((ok) => (said = ok));
    await new Promise((r) => setTimeout(r, 120));
    expect(said).toBeNull();
    answer(new Response("{}"));
    await change;
    await all;
    expect(said).toBe(true);
  });

  it("says when something failed or takes too long", async () => {
    let answer = (_: Response) => {};
    vi.stubGlobal("fetch", () => new Promise<Response>((r) => (answer = r)));
    const change = api("/x", { method: "PATCH", json: {} }).catch(() => "failed");
    expect(await saveAll(100)).toBe(false);
    const all = saveAll();
    answer(new Response("{}", { status: 500 }));
    expect(await change).toBe("failed");
    expect(await all).toBe(false);
  });

  it("can be asked again after the user stayed", async () => {
    board = false;
    expect(leave()).toBe("saving");
    await new Promise((r) => setTimeout(r, 120));
    expect(leave()).toBe("failed");
    board = true;
    expect(leave()).toBe("saving");
    await new Promise((r) => setTimeout(r, 120));
    expect(leave()).toBe("saved");
  });
});
