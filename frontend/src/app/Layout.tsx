import { useEffect } from "react";
import { Outlet } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Sidebar } from "./Sidebar";
import { JobTray } from "@/components/JobTray";
import { Toaster } from "@/components/Toaster";
import { CommandPalette } from "@/components/CommandPalette";
import { EvidenceDrawer } from "@/features/evidence/EvidenceDrawer";
import { PostDrawer } from "@/features/posts/PostDrawer";
import { ViewerWindow } from "@/features/viewer/ViewerWindow";
import { connectJobsSocket } from "@/lib/ws";
import { useUi } from "@/lib/stores";

export function Layout() {
  const qc = useQueryClient();
  const setPaletteOpen = useUi((s) => s.setPaletteOpen);

  useEffect(() => connectJobsSocket(qc), [qc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPaletteOpen]);

  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="min-w-0 flex-1 overflow-y-auto pb-24">
        <Outlet />
      </main>
      <JobTray />
      <Toaster />
      <CommandPalette />
      <PostDrawer />
      <EvidenceDrawer />
      <ViewerWindow />
    </div>
  );
}
