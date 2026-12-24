import { useEffect, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { post, type CaseInfo } from "@/lib/api";
import { caseChanged } from "@/lib/caseSwitch";
import { useCurrentCase } from "@/lib/queries";
import { ErrorState, Loading } from "./ui";

/** Every screen works straight away: when nothing is open, the personal workspace is opened. */
export function RequireCase({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useCurrentCase();
  const open = useMutation({ mutationFn: () => post<CaseInfo>("/api/cases/workspace"), onSuccess: () => caseChanged(qc) });
  const { mutate, isIdle } = open;
  const nothing = !isLoading && !error && !data;
  useEffect(() => {
    if (nothing && isIdle) mutate();
  }, [nothing, isIdle, mutate]);
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (data) return <>{children}</>;
  if (open.error) return <ErrorState error={open.error} onRetry={() => mutate()} />;
  return <Loading />;
}
