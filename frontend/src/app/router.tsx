import { createBrowserRouter, Navigate } from "react-router-dom";
import { Layout } from "./Layout";
import { NAV, BUILT_PHASE } from "./nav";
import { CasesPage } from "@/features/cases/CasesPage";
import { CollectPage } from "@/features/collect/CollectPage";
import { HelpPage } from "@/features/help/HelpPage";
import { LogPage } from "@/features/log/LogPage";
import { SessionPage } from "@/features/session/SessionPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { LibraryPage } from "@/features/library/LibraryPage";
import { AnalysisPage } from "@/features/analysis/AnalysisPage";
import { TimelinePage } from "@/features/timeline/TimelinePage";
import { BoardPage } from "@/features/board/BoardPage";
import { TextsPage } from "@/features/texts/TextsPage";
import { ObjectsPage } from "@/features/objects/ObjectsPage";
import { AudioLabPage } from "@/features/audio/AudioLabPage";
import { TerrainPage } from "@/features/terrain/TerrainPage";
import { LandmarkPage } from "@/features/landmark/LandmarkPage";
import { BrowserPage } from "@/features/browser/BrowserPage";
import { SunPage } from "@/features/sun/SunPage";
import { WherePage } from "@/features/where/WherePage";
import { PracticePage } from "@/features/practice/PracticePage";
import { ComingInPhase } from "@/components/ComingInPhase";
import { ScreenError } from "@/components/ScreenError";
import { RequireCase } from "@/components/RequireCase";

const built: Record<string, JSX.Element> = {
  "/cases": <RequireCase><CasesPage /></RequireCase>,
  "/collect": <RequireCase><CollectPage /></RequireCase>,
  "/library": <RequireCase><LibraryPage /></RequireCase>,
  "/analysis": <RequireCase><AnalysisPage /></RequireCase>,
  "/timeline": <RequireCase><TimelinePage /></RequireCase>,
  "/board": <RequireCase><BoardPage /></RequireCase>,
  "/texts": <RequireCase><TextsPage /></RequireCase>,
  "/objects": <RequireCase><ObjectsPage /></RequireCase>,
  "/audio": <RequireCase><AudioLabPage /></RequireCase>,
  "/terrain": <RequireCase><TerrainPage /></RequireCase>,
  "/landmark": <RequireCase><LandmarkPage /></RequireCase>,
  "/browser": <RequireCase><BrowserPage /></RequireCase>,
  "/sun": <RequireCase><SunPage /></RequireCase>,
  "/where": <RequireCase><WherePage /></RequireCase>,
  "/practice": <RequireCase><PracticePage /></RequireCase>,
  "/log": <RequireCase><LogPage /></RequireCase>,
  "/session": <RequireCase><SessionPage /></RequireCase>,
  "/settings": <SettingsPage />,
  "/help": <HelpPage />,
};

const children = NAV.flatMap((n) => {
  if (built[n.path]) return [{ path: n.path.slice(1), element: built[n.path] }];
  // Future screens exist only in dev builds, clearly marked.
  if (import.meta.env.DEV && n.phase > BUILT_PHASE) return [{ path: n.path.slice(1), element: <ComingInPhase item={n} /> }];
  return [];
});

export const router = createBrowserRouter([
  {
    path: "/",
    element: <Layout />,
    errorElement: <ScreenError />,
    children: [
      // the menu stays usable when one screen fails
      { errorElement: <ScreenError />, children: [{ index: true, element: <Navigate to="/cases" replace /> }, ...children, { path: "*", element: <Navigate to="/cases" replace /> }] },
    ],
  },
]);
