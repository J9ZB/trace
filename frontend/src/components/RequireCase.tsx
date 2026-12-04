import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Briefcase } from "lucide-react";
import { useCurrentCase } from "@/lib/queries";
import { EmptyState, ErrorState, Loading } from "./ui";

export function RequireCase({ children }: { children: ReactNode }) {
  const { data, isLoading, error, refetch } = useCurrentCase();
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!data)
    return (
      <EmptyState
        icon={<Briefcase className="h-9 w-9" strokeWidth={1.4} />}
        title="No case is open"
        body="Everything in Trace belongs to a case. Create a new case or open an existing one first."
        action={
          <Link to="/cases" className="btn btn-primary">
            Go to Cases
          </Link>
        }
      />
    );
  return <>{children}</>;
}
