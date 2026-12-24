import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Fresh isolated data folder + synthetic fixtures for every E2E run. */
export default function globalSetup() {
  const root = path.resolve(__dirname, "..", "..", "..");
  const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
  for (const d of ["cases", "home"]) {
    const p = path.join(e2e, d);
    if (fs.existsSync(p)) {
      // case originals are read-only on purpose; clear the flag before deleting test data
      for (const f of fs.readdirSync(p, { recursive: true, withFileTypes: true })) {
        if (f.isFile()) fs.chmodSync(path.join(f.parentPath ?? f.path, f.name), 0o666);
      }
      fs.rmSync(p, { recursive: true, force: true });
    }
  }
  fs.mkdirSync(path.join(e2e, "screens"), { recursive: true });
  execFileSync(path.join(root, ".venv", "Scripts", "python.exe"), [path.join(root, "scripts", "make_fixtures.py"), path.join(e2e, "fixtures")], {
    stdio: "inherit",
  });
}
