import { post } from "./api";
import { errorMessage } from "./format";
import { toast } from "./stores";
import { tr } from "@/lib/i18n";

/** Shows a file of the project in Windows Explorer, or says where it lies. */
export async function reveal(body: { evidence_id?: number; derived_id?: number; export_name?: string }): Promise<void> {
  try {
    const r = await post<{ path: string; opened: boolean }>("/api/viewer/reveal", body);
    toast.info(r.opened ? tr("Shown in Explorer") : tr("Stored at"), r.path);
  } catch (e) {
    toast.error(tr("Could not show the file"), errorMessage(e));
  }
}
