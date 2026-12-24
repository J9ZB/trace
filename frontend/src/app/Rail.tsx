import { NavLink } from "react-router-dom";
import { BUILT_PHASE, digitFor, visibleNav } from "./nav";
import { useCurrentCase } from "@/lib/queries";

/** The menu. Narrow on purpose: every pixel it gives up goes to the evidence. */
export function Rail() {
  const { data: current } = useCurrentCase();
  return (
    <aside className="flex w-[88px] shrink-0 flex-col bg-lamp-deep">
      <div className="flex h-14 shrink-0 items-center justify-center">
        <span className="font-display text-[27px] leading-none font-black text-fg">Trace</span>
      </div>
      <nav className="flex-1 overflow-y-auto pb-2 pl-1.5 [scrollbar-width:none]" aria-label="Main">
        {visibleNav().map((item) => {
          const future = item.phase > BUILT_PHASE;
          const dim = future || (item.needsCase && !current);
          const digit = digitFor(item.path);
          const Icon = item.icon;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              title={future ? `${item.description} (coming in phase ${item.phase})` : digit ? `${item.description} (press ${digit})` : item.description}
              aria-keyshortcuts={digit ?? undefined}
              className={({ isActive }) =>
                [
                  "relative flex h-[47px] flex-col items-center justify-center gap-1 rounded-l-lg transition-colors focus-visible:-outline-offset-2",
                  isActive ? "bg-bg text-accent" : dim ? "text-lamp-ink/70 hover:bg-lamp" : "text-lamp-ink hover:bg-lamp hover:text-fg",
                ].join(" ")
              }
            >
              <Icon className="h-[19px] w-[19px]" strokeWidth={1.8} aria-hidden />
              <span className="text-[11.5px] leading-none font-medium">{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </aside>
  );
}
