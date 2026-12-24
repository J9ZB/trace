// Empties the data folder of one E2E slot. Runs before the test server starts, because the server opens the workspace at once.
import fs from "node:fs";
import path from "node:path";

const e2e = path.resolve(process.argv[2]);
if (!e2e.split(path.sep).includes(".e2e")) throw new Error(`Not an E2E folder: ${e2e}`);
for (const d of ["cases", "home"]) {
  const p = path.join(e2e, d);
  if (!fs.existsSync(p)) continue;
  // stored originals are read-only on purpose; clear the flag before deleting test data
  for (const f of fs.readdirSync(p, { recursive: true, withFileTypes: true })) {
    if (f.isFile()) fs.chmodSync(path.join(f.parentPath ?? f.path, f.name), 0o666);
  }
  fs.rmSync(p, { recursive: true, force: true });
}
