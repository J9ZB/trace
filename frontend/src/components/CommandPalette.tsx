import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { CornerDownLeft, Search } from "lucide-react";
import { visibleNav, BUILT_PHASE } from "@/app/nav";
import { useUi, toast } from "@/lib/stores";
import { settleBoard } from "@/features/board/store";
import { useCurrentCase } from "@/lib/queries";
import { post, type Job } from "@/lib/api";
import { errorMessage } from "@/lib/format";

interface Cmd {
  id: string;
  label: string;
  hint: string;
  run: () => void | Promise<void>;
}

export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const setOpen = useUi((s) => s.setPaletteOpen);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: current } = useCurrentCase();
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);

  const commands = useMemo<Cmd[]>(() => {
    const nav: Cmd[] = visibleNav()
      .filter((n) => n.phase <= BUILT_PHASE && (!n.needsCase || current))
      .map((n) => ({ id: `go${n.path}`, label: `Go to ${n.label}`, hint: n.description, run: () => navigate(n.path) }));
    const actions: Cmd[] = [
      { id: "new-case", label: "New case…", hint: "Create a case folder", run: () => navigate("/cases?new=1") },
    ];
    if (current) {
      actions.push(
        { id: "import", label: "Import files…", hint: "Collect → From device", run: () => navigate("/collect") },
        {
          id: "verify",
          label: "Verify audit log chain",
          hint: "Re-walk the hash chain",
          run: () => navigate("/log?verify=1"),
        },
        {
          id: "export",
          label: "Export case (.tracecase)",
          hint: "Zip with manifest and hashes",
          run: async () => {
            try {
              await post<Job>("/api/cases/current/export");
              toast.info("Case export started", "Progress is shown in the job tray.");
            } catch (e) {
              toast.error("Export failed", errorMessage(e));
            }
          },
        },
        {
          id: "close",
          label: "Close case",
          hint: current.name,
          run: async () => {
            if (!(await settleBoard())) return;
            await post("/api/cases/close");
            await qc.invalidateQueries();
            navigate("/cases");
          },
        },
      );
    }
    return [...actions, ...nav];
  }, [current, navigate, qc]);

  const filtered = commands.filter((c) => `${c.label} ${c.hint}`.toLowerCase().includes(q.toLowerCase()));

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
        <Dialog.Content className="fixed top-[18%] left-1/2 z-50 w-[560px] -translate-x-1/2 overflow-hidden rounded-xl border border-line-strong bg-panel-2 shadow-2xl" aria-describedby={undefined}>
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-line px-3">
            <Search className="h-4 w-4 text-faint" />
            <input
              autoFocus
              value={q}
              onChange={(e) => { setQ(e.target.value); setIdx(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(i + 1, filtered.length - 1)); }
                if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
                if (e.key === "Enter") choose(filtered[idx]);
              }}
              placeholder="Type a command or screen…"
              className="h-11 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
            />
          </div>
          <ul className="max-h-80 overflow-y-auto p-1.5">
            {filtered.length === 0 && <li className="px-3 py-6 text-center text-sm text-faint">No matching commands</li>}
            {filtered.map((c, i) => (
              <li key={c.id}>
                <button
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => choose(c)}
                  className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-left ${i === idx ? "bg-raised" : ""}`}
                >
                  <span className="flex-1 text-[13px]">{c.label}</span>
                  <span className="truncate text-[11px] text-faint">{c.hint}</span>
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
