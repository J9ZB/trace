import { Construction } from "lucide-react";
import type { NavItem } from "@/app/nav";
import { EmptyState, PageHeader } from "./ui";

/** Shown only in dev builds for screens that are not built yet. Production builds hide these routes. */
export function ComingInPhase({ item }: { item: NavItem }) {
  return (
    <>
      <PageHeader title={item.label} subtitle={item.description} />
      <EmptyState
        icon={<Construction className="h-9 w-9" strokeWidth={1.4} />}
        title={`Coming in phase ${item.phase}`}
        body="This screen is not built yet. It is visible here only because this is a development build."
      />
    </>
  );
}
