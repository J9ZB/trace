import { useEffect } from "react";
import { Outlet, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Rail } from "./Rail";
import { StatusBar } from "./StatusBar";
import { DIGIT_NAV } from "./nav";
import { Toaster } from "@/components/Toaster";
import { CommandPalette } from "@/components/CommandPalette";
import { ShortcutsDialog } from "@/components/ShortcutsDialog";
import { EvidenceDrawer } from "@/features/evidence/EvidenceDrawer";
import { PostDrawer } from "@/features/posts/PostDrawer";
import { ViewerWindow } from "@/features/viewer/ViewerWindow";
import { connectJobsSocket } from "@/lib/ws";
import { useUi } from "@/lib/stores";
import { useCurrentCase } from "@/lib/queries";
import { caseTag } from "@/lib/caseSwitch";
import { Loading } from "@/components/ui";

/** Typing, choosing in a list, or anything open on top: single keys belong to that, not to the menu. */
function keysAreTaken(target: EventTarget | null): boolean {
  if (document.querySelector('[role="dialog"]')) return true;
  return target instanceof Element && !!target.closest("input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=true]");
}

export function Layout() {
  const qc = useQueryClient();
  const { data: current, isPending } = useCurrentCase();
  const navigate = useNavigate();
  const setPaletteOpen = useUi((s) => s.setPaletteOpen);
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen);

  useEffect(() => connectJobsSocket(qc), [qc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented || keysAreTaken(e.target)) return;
      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      const screen = /^[1-9]$/.test(e.key) ? DIGIT_NAV[Number(e.key) - 1] : undefined;
      if (screen) {
        e.preventDefault();
        navigate(screen.path);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, setPaletteOpen, setShortcutsOpen]);

  return (
    <div className="flex h-full">
      <Rail />
      <div className="flex min-w-0 flex-1 flex-col">
        <main className="min-h-0 flex-1 overflow-y-auto">
          {/* a new key per case: every screen starts empty when the case changes */}
          {isPending ? <Loading /> : <Outlet key={caseTag(current)} />}
        </main>
        <StatusBar />
      </div>
      <Toaster />
      <CommandPalette />
      <ShortcutsDialog />
      <PostDrawer />
      <EvidenceDrawer />
      <ViewerWindow />
    </div>
  );
}
