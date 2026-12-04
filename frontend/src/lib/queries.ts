import { useQuery } from "@tanstack/react-query";
import { get, type CaseInfo } from "./api";
import { useUi } from "./stores";
import { resolveZone } from "./time";

export function useCurrentCase() {
  return useQuery({ queryKey: ["case", "current"], queryFn: () => get<CaseInfo | null>("/api/cases/current") });
}

/** The IANA zone to display times in, following the global UTC / case / PC toggle. */
export function useDisplayZone(): string {
  const mode = useUi((s) => s.tzMode);
  const { data } = useCurrentCase();
  return resolveZone(mode, data?.timezone_default);
}
