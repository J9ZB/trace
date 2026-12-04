import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, Loader2, RefreshCw, XCircle } from "lucide-react";
import { get, post, type ToolStatus } from "@/lib/api";
import { toast } from "@/lib/stores";
import { ErrorState, Loading, PageHeader, Section } from "@/components/ui";

export function SettingsPage() {
  const qc = useQueryClient();
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["prereqs"],
    queryFn: () => get<{ items: ToolStatus[]; all_ok: boolean }>("/api/system/prereqs"),
    staleTime: 60_000,
  });
  const [testing, setTesting] = useState<string | null>(null);

  const test = async (name: string) => {
    setTesting(name);
    try {
      const r = await post<ToolStatus>("/api/system/prereqs/test", { name });
      qc.setQueryData<{ items: ToolStatus[]; all_ok: boolean }>(["prereqs"], (old) =>
        old ? { ...old, items: old.items.map((i) => (i.name === name ? r : i)) } : old,
      );
      if (r.ok) toast.success(`${name} works`, `${r.version ?? ""} · ${r.path}`);
      else toast.error(`${name} failed`, r.error ?? "");
    } finally {
      setTesting(null);
    }
  };

  return (
    <>
      <PageHeader title="Settings" subtitle="External tools Trace uses. More settings arrive with the features that need them." />
      <div className="mx-auto max-w-5xl space-y-5 p-6">
        <Section
          title="External tools"
          actions={
            <button className="btn btn-sm" onClick={() => refetch()} disabled={isFetching}>
              {isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Re-check all
            </button>
          }
        >
          {isLoading ? (
            <Loading label="Checking tools…" />
          ) : error ? (
            <ErrorState error={error} onRetry={() => refetch()} />
          ) : (
            <table className="w-full text-left text-[13px]" data-testid="prereq-table">
              <thead className="text-[11px] text-faint">
                <tr>
                  <th className="pb-2 font-medium">Tool</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 font-medium">Version</th>
                  <th className="pb-2 font-medium">Location</th>
                  <th className="pb-2" />
                </tr>
              </thead>
              <tbody>
                {data?.items.map((t) => (
                  <tr key={t.name} className="border-t border-line align-top">
                    <td className="py-2.5 pr-3">
                      <div className="font-medium">{t.name}</div>
                      <div className="text-[11px] text-faint">{t.purpose} · needed from phase {t.needed_from_phase}</div>
                    </td>
                    <td className="py-2.5 pr-3">
                      {t.ok ? (
                        <span className="flex items-center gap-1.5 text-ok"><CheckCircle2 className="h-4 w-4" /> Found</span>
                      ) : (
                        <span className="flex items-center gap-1.5 text-danger"><XCircle className="h-4 w-4" /> {t.error ?? "Missing"}</span>
                      )}
                      {t.languages && <div className="mt-0.5 text-[11px] text-faint">Languages: {t.languages.join(", ")}</div>}
                    </td>
                    <td className="mono py-2.5 pr-3">{t.version ?? "—"}</td>
                    <td className="mono max-w-72 py-2.5 pr-3 break-all text-faint">
                      {t.path ?? (
                        <button
                          className="flex items-center gap-1 text-left text-muted hover:text-accent"
                          title="Copy install command"
                          onClick={() => { void navigator.clipboard.writeText(t.install); toast.info("Install command copied", t.install); }}
                        >
                          <Copy className="h-3 w-3 shrink-0" /> {t.install}
                        </button>
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      {t.name !== "python" && t.name !== "playwright-chromium" && (
                        <button className="btn btn-sm" onClick={() => test(t.name)} disabled={testing === t.name}>
                          {testing === t.name && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Test
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      </div>
    </>
  );
}
