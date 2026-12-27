import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, X } from "lucide-react";
import { filesFromDrop, type PickedFile } from "@/features/collect/collectFiles";
import { formatBytes, plural } from "@/lib/format";
import { openTaken, takeIn, useIntake, useTaker } from "@/lib/intake";
import { useCurrentCase } from "@/lib/queries";
import { tr, tx } from "@/lib/i18n";

const hasFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types).includes("Files");

/** Pictures from the clipboard are all called image.png, so they get the time they were pasted. */
function pasted(list: FileList): PickedFile[] {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
  return Array.from(list).map((f, i) => {
    const named = /^image\.\w+$/.test(f.name) ? new File([f], tr("Pasted {0}{1}.{2}", stamp, i ? ` (${i + 1})` : "", f.name.split(".").pop()), { type: f.type, lastModified: f.lastModified }) : f;
    return { file: named, relativePath: named.name };
  });
}

/** Files can be dropped or pasted on every screen. A screen with a drop place of its own (Board, Collect) goes first. */
export function DropAnywhere() {
  const { data: current } = useCurrentCase();
  const navigate = useNavigate();
  const [over, setOver] = useState(false);
  const ready = !!current;
  const where = useTaker((s) => s.where);

  useEffect(() => {
    let timer = 0;
    const hide = () => {
      window.clearTimeout(timer);
      setOver(false);
    };
    const take = (files: PickedFile[]) => {
      const { fn } = useTaker.getState(); // the screen on which they were dropped, even if you move on meanwhile
      void takeIn(files, fn ?? ((items) => void (items.length === 1 && openTaken(items[0], navigate))));
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      if (e.defaultPrevented) return hide();
      e.preventDefault(); // without this the browser would leave Trace and open the file
      e.dataTransfer!.dropEffect = ready ? "copy" : "none";
      if (!ready) return;
      setOver(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setOver(false), 500); // no event says that a drag was given up outside the window
    };
    const onDrop = (e: DragEvent) => {
      hide();
      if (e.defaultPrevented || !hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      if (ready) void filesFromDrop(e.dataTransfer!).then(take);
    };
    const onPaste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files;
      if (e.defaultPrevented || !files?.length || !ready) return;
      // text copied from Word also carries a picture of itself: in a text box the words are meant
      const box = e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable=true]");
      if (box && e.clipboardData?.types.includes("text/plain")) return;
      e.preventDefault();
      take(pasted(files));
    };
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("paste", onPaste);
    };
  }, [ready, navigate]);

  return (
    <>
      {over && (
        <div className="pointer-events-none fixed inset-0 z-[90] flex items-end bg-blood/95 p-10" data-testid="drop-overlay">
          <div>
            <p className="title text-[clamp(64px,11vw,168px)] !leading-[0.86]">{tr("Drop to add")}</p>
            <p className="mt-9 max-w-xl text-[17px] text-white">{tx("Trace keeps a copy and {0}. Your own file stays where it is, unchanged.", where || tr("opens it"))}</p>
          </div>
        </div>
      )}
      <IntakePill />
    </>
  );
}

function IntakePill() {
  const { waiting, progress, storing, cancel } = useIntake();
  if (!waiting) return null;
  const share = progress?.totalBytes ? progress.bytes / progress.totalBytes : 0;
  return (
    <div className="fixed bottom-14 left-1/2 z-[80] w-[min(420px,90vw)] -translate-x-1/2 rounded-lg border border-line-strong bg-panel-2 p-3 shadow-2xl" role="status" data-testid="intake">
      <div className="flex items-center gap-2.5 text-[13px]">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          {storing || !progress ? tr("Storing and checking…") : tr("Copying {0}, {1} of {2}", plural(progress.total, "file"), formatBytes(progress.bytes), formatBytes(progress.totalBytes))}
          {waiting > 1 && <span className="text-muted">{tx(" ({0} more waiting)", waiting - 1)}</span>}
        </span>
        {cancel && <button className="btn btn-ghost btn-sm" onClick={cancel}><X className="h-3.5 w-3.5" />{tr(" Stop")}</button>}
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded bg-raised"><div className="h-full bg-accent transition-[width]" style={{ width: `${storing ? 100 : share * 100}%` }} /></div>
    </div>
  );
}
