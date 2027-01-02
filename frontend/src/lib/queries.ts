import { useQuery } from "@tanstack/react-query";
import { fetchCurrentCase } from "./caseSwitch";
import { useUi } from "./stores";
import { resolveZone } from "./time";

export function useCurrentCase() {
  return useQuery({ queryKey: ["case", "current"], queryFn: fetchCurrentCase });
}

/** The IANA zone to display times in, following the global UTC / case / PC toggle. */
export function useDisplayZone(): string {
  const mode = useUi((s) => s.tzMode);
  useUi((s) => s.clock); // every screen that shows times draws them again when the clock changes
  const { data } = useCurrentCase();
  return resolveZone(mode, data?.timezone_default);
}
