import { useEffect } from "react";
import { Outlet, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Rail } from "./Rail";
import { StatusBar } from "./StatusBar";
import { DIGIT_NAV } from "./nav";
import { Toaster } from "@/components/Toaster";
import { CommandPalette } from "@/components/CommandPalette";
import { DropAnywhere } from "@/components/DropAnywhere";
import { ShortcutsDialog } from "@/components/ShortcutsDialog";
import { EvidenceDrawer } from "@/features/evidence/EvidenceDrawer";
import { PostDrawer } from "@/features/posts/PostDrawer";
import { CompareWindow } from "@/features/compare/CompareWindow";
import { WideDialog } from "@/features/where/WideDialog";
import { MakeModel } from "@/features/model/MakeModel";
import { ModelWindow } from "@/features/model/ModelWindow";
import { HelpPanel } from "@/features/help/HelpPanel";
import { PinnedDrawer } from "@/features/pinned/PinnedDrawer";
import { ReportWindow } from "@/features/pinned/ReportDialog";
import { Tour } from "@/features/tour/Tour";
import { SetupWindow } from "@/features/settings/SetupWindow";
import { EventWindow } from "@/features/timeline/EventDialog";
import { ReverseSearch } from "@/features/browser/ReverseSearch";
import { ViewerWindow } from "@/features/viewer/ViewerWindow";
import { connectJobsSocket } from "@/lib/ws";
import { useUi } from "@/lib/stores";
import { OWN_WINDOW } from "@/lib/ownWindow";
import { keysAreTaken } from "@/lib/keys";
import { useCurrentCase } from "@/lib/queries";
import { caseTag } from "@/lib/caseSwitch";
import { Loading } from "@/components/ui";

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
      const screen = !OWN_WINDOW && /^[1-9]$/.test(e.key) ? DIGIT_NAV[Number(e.key) - 1] : undefined;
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
      {!OWN_WINDOW && <Rail />}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1">
          {!OWN_WINDOW && <PinnedDrawer />}
          <main className="min-w-0 flex-1 overflow-y-auto">
            {/* a new key per project: every screen starts empty when the project changes */}
            {isPending ? <Loading /> : <Outlet key={caseTag(current)} />}
          </main>
          <HelpPanel />
        </div>
        <StatusBar />
      </div>
      <Toaster />
      <CommandPalette />
      <ShortcutsDialog />
      <PostDrawer />
      <EvidenceDrawer />
      <ViewerWindow />
      <ReverseSearch />
      <ModelWindow />
      <CompareWindow />
      <MakeModel />
      <WideDialog />
      <ReportWindow />
      <EventWindow />
      {!OWN_WINDOW && <SetupWindow />}
      {!OWN_WINDOW && <Tour />}
      <DropAnywhere />
    </div>
  );
}
