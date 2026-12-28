import { afterEach, expect, it, vi } from "vitest";
import { ApiError, get, post, project } from "./api";

afterEach(() => {
  project.tag = "";
  vi.unstubAllGlobals();
});

it("names the project on changes, and not on reads", async () => {
  const sent: (string | null)[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get("X-Trace-Project"));
    return new Response("null");
  });
  project.tag = "abc";
  await get("/api/x");
  await post("/api/x");
  expect(sent).toEqual([null, "abc"]);
});

it("says that Trace is closed instead of what the browser says, and leaves a cancelled request alone", async () => {
  vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
  const e = await get("/api/x").catch((x: unknown) => x);
  expect(e).toBeInstanceOf(ApiError);
  expect((e as Error).message).toMatch(/^Trace is closed/);
  const stop = new DOMException("stopped", "AbortError");
  vi.stubGlobal("fetch", async () => Promise.reject(stop));
  await expect(get("/api/x")).rejects.toBe(stop);
});
