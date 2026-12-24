import { afterEach, expect, it, vi } from "vitest";
import { get, post, project } from "./api";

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
