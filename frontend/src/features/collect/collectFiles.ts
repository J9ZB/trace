export interface PickedFile {
  file: File;
  relativePath: string;
}

/* Minimal typings for the File and Directory Entries API (not in lib.dom for all TS versions). */
interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
}
interface FsFileEntry extends FsEntry {
  file(cb: (f: File) => void, err: (e: unknown) => void): void;
}
interface FsDirEntry extends FsEntry {
  createReader(): { readEntries(cb: (entries: FsEntry[]) => void, err: (e: unknown) => void): void };
}

function readAll(dir: FsDirEntry): Promise<FsEntry[]> {
  const reader = dir.createReader();
  const out: FsEntry[] = [];
  return new Promise((resolve, reject) => {
    const next = () =>
      reader.readEntries((batch) => {
        if (batch.length === 0) resolve(out);
        else {
          out.push(...batch);
          next(); // readEntries returns at most 100 entries per call
        }
      }, reject);
    next();
  });
}

async function walk(entry: FsEntry, out: PickedFile[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FsFileEntry).file(res, rej));
    out.push({ file, relativePath: entry.fullPath.replace(/^\//, "") });
  } else if (entry.isDirectory) {
    const children = await readAll(entry as FsDirEntry);
    for (const c of children) await walk(c, out);
  }
}

/** Expand a drop (files and whole folders, recursively). */
export async function filesFromDrop(dt: DataTransfer): Promise<PickedFile[]> {
  const entries: FsEntry[] = [];
  for (const item of Array.from(dt.items)) {
    const e = (item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.();
    if (e) entries.push(e);
  }
  if (entries.length === 0) return Array.from(dt.files).map((f) => ({ file: f, relativePath: f.name }));
  const out: PickedFile[] = [];
  for (const e of entries) await walk(e, out);
  return out;
}

export function filesFromInput(list: FileList | null): PickedFile[] {
  return Array.from(list ?? []).map((f) => ({ file: f, relativePath: f.webkitRelativePath || f.name }));
}
