import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Camera } from "lucide-react";
import { get, type CaptureRecord } from "@/lib/api";
import { EmptyState, ErrorState, Loading } from "@/components/ui";
import { CaptureCard } from "@/features/collect/CaptureTab";
import { AccountFilter } from "./LibraryPage";

export function CapturesView({ account, setAccount }: { account: string; setAccount: (a: string) => void }) {
  const query = useQuery({
    queryKey: ["captures", "list", account],
    queryFn: () => get<{ total: number; items: CaptureRecord[] }>(`/api/collect/captures?limit=500${account ? `&account_id=${account}` : ""}`),
  });
  return (
    <div className="space-y-4 p-6">
      <div className="flex items-center gap-2">
        <AccountFilter value={account} onChange={setAccount} />
        <span className="ml-auto text-xs text-muted">{query.data ? `${query.data.total} capture${query.data.total === 1 ? "" : "s"}, newest first` : ""}</span>
      </div>
      {query.isLoading ? <Loading /> : query.error ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : !query.data?.total ? (
        <EmptyState icon={<Camera className="h-8 w-8" />} title={account ? "No captures linked to this account" : "No page captures yet"} body="Capture a public page from Collect → URL capture." action={<Link className="btn btn-primary" to="/collect?tab=url">Capture a page</Link>} />
      ) : (
        <div className="space-y-3" data-testid="captures-list">
          {query.data.items.map((c) => <div key={c.id} className="panel p-4"><CaptureCard c={c} /></div>)}
        </div>
      )}
    </div>
  );
}
