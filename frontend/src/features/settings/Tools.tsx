import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, FolderCog, Loader2, RefreshCw, XCircle } from "lucide-react";
import { ErrorState, Loading } from "@/components/ui";
import { post, type ToolStatus } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { toast } from "@/lib/stores";
import { usePrereqs, useSaveSettings, useSettings, WITHOUT, type Prereqs } from "./settings";
import { tr } from "@/lib/i18n";

const HAS_PATH = new Set(["ffmpeg", "ffprobe", "exiftool", "tesseract"]);

/** The programs Trace works with: what is there, what is missing and what that costs. */
export function Tools() {
  const qc = useQueryClient();
  const { data, isFetching, error, refetch } = usePrereqs();
  const settings = useSettings();
  const save = useSaveSettings();
  const [testing, setTesting] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [problem, setProblem] = useState("");

  const test = async (name: string) => {
    setTesting(name);
    try {
      const r = await post<ToolStatus>("/api/system/prereqs/test", { name });
      qc.setQueryData<Prereqs>(["prereqs"], (old) => (old ? { ...old, items: old.items.map((i) => (i.name === name ? r : i)) } : old));
      if (r.ok) toast.success(tr("{0} works", WITHOUT[name]?.name ?? name), r.version ?? "");
      else toast.error(tr("{0} does not work", WITHOUT[name]?.name ?? name), r.error ?? "");
    } catch (e) {
      toast.error(tr("The test could not run"), errorMessage(e));
    }
    setTesting(null);
  };
  const setPath = async (name: string, path: string) => {
    setProblem("");
    setTesting(name);
    try {
      await save({ tool_paths: { ...settings.data!.values.tool_paths, [name]: path.trim() } });
      setEditing(null);
    } catch (e) {
      setProblem(errorMessage(e));
    }
    setTesting(null);
  };

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <Loading label={tr("Looking for the programs")} />;
  return (
    <div data-testid="prereq-table">
      <ul>
        {data.items.map((t) => (
          <li key={t.name} className="border-t border-line py-3 first:border-t-0 first:pt-0" data-testid={`tool-${t.name}`}>
            <div className="flex items-start gap-3">
              {t.ok ? <CheckCircle2 className="mt-0.5 h-[18px] w-[18px] shrink-0 text-ok" aria-label={tr("Works")} /> : <XCircle className="mt-0.5 h-[18px] w-[18px] shrink-0 text-danger" aria-label={tr("Missing")} />}
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium">{WITHOUT[t.name]?.name ?? t.name} {t.version && <span className="ms-1 font-normal text-muted">{t.version}</span>}</p>
                {t.ok ? <p className="text-xs text-muted">{t.purpose}</p> : <p className="text-[13px] text-danger">{t.error ?? tr("Not found")}. {WITHOUT[t.name]?.without}</p>}
                {t.path && <p className="mono mt-0.5 text-xs break-all text-faint">{t.path === "python package" ? tr("Part of Trace") : t.path}</p>}
              </div>
              <div className="flex shrink-0 gap-1.5">
                {HAS_PATH.has(t.name) && settings.data && <button className="btn btn-sm" aria-expanded={editing === t.name} onClick={() => { setProblem(""); setEditing(editing === t.name ? null : t.name); }}><FolderCog className="h-3.5 w-3.5" />{tr(" Set path")}</button>}
                {HAS_PATH.has(t.name) && <button className="btn btn-sm" onClick={() => void test(t.name)} disabled={testing === t.name}>{testing === t.name && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr(" Test")}</button>}
              </div>
            </div>
            {!t.ok && t.install && (
              <div className="mt-2 ms-[30px] flex items-center gap-2 rounded-md bg-well px-3 py-2">
                <code className="mono min-w-0 flex-1 text-xs break-all select-all">{t.install}</code>
                <button className="btn btn-sm" onClick={() => { void navigator.clipboard.writeText(t.install); toast.info(tr("Command copied"), tr("Run it in a Windows terminal, then check again.")); }}><Copy className="h-3.5 w-3.5" />{tr(" Copy")}</button>
              </div>
            )}
            {editing === t.name && (
              <form className="mt-2 ms-[30px]" onSubmit={(e) => { e.preventDefault(); void setPath(t.name, String(new FormData(e.currentTarget).get("path"))); }}>
                <div className="flex gap-2">
                  <input name="path" className="input mono min-w-0 flex-1" autoFocus defaultValue={settings.data?.values.tool_paths[t.name]} placeholder={tr("C:\\Tools\\{0}.exe", t.name)} aria-label={tr("Path of {0}", WITHOUT[t.name]?.name)} />
                  <button className="btn" disabled={testing === t.name}>{tr("Save")}</button>
                </div>
                <p className={`mt-1 text-xs ${problem ? "text-danger" : "text-faint"}`} role={problem ? "alert" : undefined}>{problem || tr("Leave it empty and Trace looks for it by itself.")}</p>
              </form>
            )}
          </li>
        ))}
      </ul>
      <button className="btn btn-sm mt-1" onClick={() => void refetch()} disabled={isFetching}>{isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}{tr(" Check again")}</button>
    </div>
  );
}
