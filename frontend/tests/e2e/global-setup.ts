import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Synthetic fixtures for every E2E run. The data folder is emptied by clean.mjs, before the server starts. */
export default function globalSetup() {
  const root = path.resolve(__dirname, "..", "..", "..");
  const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
  fs.mkdirSync(path.join(e2e, "screens"), { recursive: true });
  execFileSync(path.join(root, ".venv", "Scripts", "python.exe"), [path.join(root, "scripts", "make_fixtures.py"), path.join(e2e, "fixtures")], {
    stdio: "inherit",
  });
}
