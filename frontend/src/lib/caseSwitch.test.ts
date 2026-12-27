import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { caseChanged, caseMayHaveChanged, caseTag, caseUrl, fetchCurrentCase } from "./caseSwitch";
import { useUi } from "./stores";

const get = vi.hoisted(() => vi.fn());
vi.mock("./api", async (original) => ({ ...(await original<object>()), get }));

const A = { path: "C:\\cases\\a", created_at: "2026-01-01" };
const B = { path: "C:\\cases\\b", created_at: "2026-01-01" };

describe("changing case", () => {
  beforeEach(() => get.mockReset());

  it("gives the same item number a different address in each case", async () => {
    const qc = new QueryClient();
    get.mockResolvedValue(A);
    await caseChanged(qc);
    const a = caseUrl("/api/evidence/1/thumb");
    get.mockResolvedValue(B);
    await caseChanged(qc);
    expect(caseUrl("/api/evidence/1/thumb")).not.toBe(a);
    expect(caseUrl("/x?y=1")).toBe(`/x?y=1&case=${caseTag(B)}`);
    get.mockResolvedValue(null);
    await caseChanged(qc);
    expect(caseUrl("/x")).toBe("/x");
  });

  it("gives the tag the server expects", () => expect(caseTag(A)).toBe("9htb1c")); // same value in test_workspace.py

  it("closes the viewer and drawers and forgets the old case's data", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["evidence", "latest", 3], { items: ["old"] });
    useUi.setState({ viewer: { id: 3 }, openEvidence: 3, openPost: 4 });
    get.mockResolvedValue(B);
    await caseChanged(qc);
    expect(useUi.getState()).toMatchObject({ viewer: null, openEvidence: null, openPost: null });
    expect(qc.getQueryData(["evidence", "latest", 3])).toBeUndefined();
    expect(qc.getQueryData(["case", "current"])).toEqual(B);
  });

  it("forgets the old data before the new project is announced, however the change is noticed", async () => {
    const qc = new QueryClient();
    get.mockResolvedValue(A);
    await caseChanged(qc);
    qc.setQueryData(["evidence", "latest", 3], { items: ["old"] });
    let left: unknown = "never announced";
    qc.getQueryCache().subscribe((e) => {
      if (e.type === "updated" && e.action.type === "success" && e.query.queryKey[0] === "case") left = qc.getQueryData(["evidence", "latest", 3]);
    });
    get.mockResolvedValue(B);
    await qc.fetchQuery({ queryKey: ["case", "current"], queryFn: fetchCurrentCase, staleTime: 0 }); // no caseChanged: a job switched it
    expect(left).toBeUndefined();
  });

  it("is only finished when the new project is on screen, also when the server announces it at the same time", async () => {
    const qc = new QueryClient();
    get.mockResolvedValue(A);
    await caseChanged(qc);
    get.mockImplementation(() => new Promise((r) => setTimeout(() => r(B), 20))); // a busy PC
    const button = caseChanged(qc).then(() => qc.getQueryData(["case", "current"]));
    await new Promise((r) => setTimeout(r, 5));
    const message = caseMayHaveChanged(qc).then(() => qc.getQueryData(["case", "current"]));
    const other = caseChanged(qc).then(() => qc.getQueryData(["case", "current"]));
    expect(await Promise.all([button, message, other])).toEqual([B, B, B]);
  });
});
