import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { caseChanged, caseTag, caseUrl } from "./caseSwitch";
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
});
