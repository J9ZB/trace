import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CornerDownLeft, Search } from "lucide-react";
import { digitFor, visibleNav, BUILT_PHASE } from "@/app/nav";
import { useUi, toast } from "@/lib/stores";
import { settleBoard } from "@/features/board/store";
import { useCurrentCase } from "@/lib/queries";
import { get, post, type CaseInfo, type CaseList, type Job } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { caseChanged } from "@/lib/caseSwitch";
import { toWorkspace } from "@/lib/workspace";

interface Cmd {
  id: string;
  label: string;
  hint: string;
  key?: string;
  run: () => void | Promise<void>;
}

export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const setOpen = useUi((s) => s.setPaletteOpen);
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen);
  const { data: cases } = useQuery({ queryKey: ["cases"], queryFn: () => get<CaseList>("/api/cases"), enabled: open });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: current } = useCurrentCase();
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);

  const commands = useMemo<Cmd[]>(() => {
    const nav: Cmd[] = visibleNav()
      .filter((n) => n.phase <= BUILT_PHASE && (!n.needsCase || current))
      .map((n) => ({ id: `go${n.path}`, label: `Go to ${n.label}`, hint: n.description, key: digitFor(n.path) ?? undefined, run: () => navigate(n.path) }));
    const actions: Cmd[] = [
      { id: "new-case", label: "New project…", hint: "Keep one subject apart", run: () => navigate("/cases?new=1") },
    ];
    if (current) {
      actions.push(
        { id: "import", label: "Import files…", hint: "From this PC", run: () => navigate("/collect") },
        { id: "pinned", label: "Pinned", hint: "Show or hide what you keep at hand", run: () => useUi.getState().setPinned(!useUi.getState().pinned) },
        { id: "report", label: "Make a report…", hint: "PDF and Markdown", run: () => useUi.getState().setReport(true) },
        {
          id: "verify",
          label: "Verify audit log chain",
          hint: "Re-walk the hash chain",
          run: () => navigate("/log?verify=1"),
        },
        {
          id: "export",
          label: "Export project (.tracecase)",
          hint: "Zip with manifest and hashes",
          run: async () => {
            try {
              await post<Job>("/api/cases/current/export");
              toast.info("Export started", "Progress is shown in the bar below.");
            } catch (e) {
              toast.error("Export failed", errorMessage(e));
            }
          },
        },
      );
      if (!current.is_workspace) actions.push({ id: "workspace", label: "Back to my workspace", hint: `Leaves ${current.name}`, run: () => toWorkspace(qc) });
    }
    actions.push({ id: "keys", label: "Keyboard shortcuts", hint: "Every key Trace listens to", key: "?", run: () => setShortcutsOpen(true) });
    const others: Cmd[] = [...(cases?.recent ?? []), ...(cases?.in_root ?? [])]
      .filter((c) => !c.error && c.path !== cases?.current)
      .map((c) => ({
        id: `case${c.path}`,
        label: `Open ${c.is_workspace ? "my workspace" : `project ${c.name}`}`,
        hint: c.path,
        run: async () => {
          if (!(await settleBoard())) return;
          try {
            const opened = await post<CaseInfo>("/api/cases/open", { path: c.path });
            await caseChanged(qc);
            toast.success("Project opened", opened.name);
            navigate("/cases");
          } catch (e) {
            toast.error("The project could not be opened", errorMessage(e));
          }
        },
      }));
    return [...nav, ...actions, ...others];
  }, [current, cases, navigate, qc, setShortcutsOpen]);

  // A match in the name comes before a match in the explanation.
  const want = q.trim().toLowerCase();
  const inName = commands.filter((c) => c.label.toLowerCase().includes(want));
  const filtered = [...inName, ...commands.filter((c) => !inName.includes(c) && c.hint.toLowerCase().includes(want))];

  const choose = (c: Cmd | undefined) => {
    if (!c) return;
    setOpen(false);
    setQ("");
    void c.run();
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => { setOpen(o); setQ(""); setIdx(0); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="fixed top-[14%] left-1/2 z-50 w-[min(640px,92vw)] -translate-x-1/2 overflow-hidden rounded-lg border border-line-strong bg-panel-2 shadow-2xl" aria-describedby={undefined}>
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <div className="flex items-center gap-3 border-b border-line px-4">
            <Search className="h-5 w-5 text-faint" />
            <input
              autoFocus
              value={q}
              onChange={(e) => { setQ(e.target.value); setIdx(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(i + 1, filtered.length - 1)); }
                if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
                // Without preventDefault the same key press also clicks the first button of the window the command opens.
                if (e.key === "Enter") { e.preventDefault(); choose(filtered[idx]); }
              }}
              placeholder="Type a command or screen…"
              className="h-14 flex-1 bg-transparent text-[17px] outline-none placeholder:text-faint"
            />
          </div>
          <ul className="max-h-96 overflow-y-auto p-1.5">
            {filtered.length === 0 && <li className="px-3 py-6 text-center text-sm text-faint">No matching commands</li>}
            {filtered.map((c, i) => (
              <li key={c.id} ref={i === idx ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}>
                <button
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => choose(c)}
                  className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-left ${i === idx ? "bg-raised" : ""}`}
                >
                  <span className="shrink-0 text-[14px]">{c.label}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-faint">{c.hint}</span>
                  {c.key && <kbd className="kbd" aria-hidden>{c.key}</kbd>}
                  {i === idx && <CornerDownLeft className="h-3.5 w-3.5 text-faint" />}
                </button>
              </li>
            ))}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
