import { defineConfig } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// E2E runs against its own backend + Vite on separate ports with an isolated data folder,
// so it never touches the user's real cases.
const root = path.resolve(__dirname, "..");
// TRACE_E2E_SLOT=1..9 gives a run its own data folder and ports, so several can run at the same time.
const slot = process.env.TRACE_E2E_SLOT ?? "";
const e2eDir = path.join(__dirname, ".e2e", slot);
const python = path.join(root, ".venv", "Scripts", "python.exe");
const BACKEND = 8766 + 10 * Number(slot);
const VITE = 5174 + 10 * Number(slot);
const BUILT = process.env.TRACE_E2E_BUILT === "1"; // test frontend/dist as the backend serves it, like the real program
const TERRAIN = 8767 + 10 * Number(slot); // made-up elevation tiles, so tests need no internet

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: path.join(e2eDir, "results"),
  timeout: 60_000,
  expect: { timeout: 15_000 }, // the PC can be busy with something else, such as a game engine
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    baseURL: `http://localhost:${BUILT ? BACKEND : VITE}`,
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: `node "${path.join(__dirname, "tests", "e2e", "clean.mjs")}" "${e2eDir}" && "${python}" -m uvicorn app.main:app --host 127.0.0.1 --port ${BACKEND}`,
      cwd: path.join(root, "backend"),
      url: `http://127.0.0.1:${BACKEND}/api/system/health`,
      reuseExistingServer: false,
      env: {
        TRACE_HOME: path.join(e2eDir, "home"),
        TRACE_CASES_ROOT: path.join(e2eDir, "cases"),
        TRACE_FRONTEND_DIST: path.join(...(BUILT ? [__dirname, "dist"] : [e2eDir, "no-dist"])),
        TRACE_BROWSER_HEADLESS: "1", TRACE_TERRAIN_URL: `http://127.0.0.1:${TERRAIN}/{z}/{x}/{y}.png`,
        TRACE_GEOCODER_URL: `http://127.0.0.1:${TERRAIN}/search`,
        TRACE_OVERPASS_URL: `http://127.0.0.1:${TERRAIN}/overpass`, TRACE_WEATHER_URL: `http://127.0.0.1:${TERRAIN}/weather`, TRACE_SKY_URL: `http://127.0.0.1:${TERRAIN}/sky`,
        TRACE_LOOKUP_URL: `http://127.0.0.1:${TERRAIN}/lookup`,
      },
    },
    {
      command: `"${python}" ../scripts/terrain_server.py ${TERRAIN}`,
      cwd: path.join(root, "backend"),
      url: `http://127.0.0.1:${TERRAIN}/10/540/483.png`,
      reuseExistingServer: false,
    },
    ...(BUILT ? [] : [{
      command: "npx vite",
      cwd: __dirname,
      url: `http://localhost:${VITE}`,
      reuseExistingServer: false,
      env: { TRACE_BACKEND: `http://127.0.0.1:${BACKEND}`, TRACE_VITE_PORT: String(VITE) },
    }]),
  ],
});
