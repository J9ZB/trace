import { tr } from "./i18n";
import { errorMessage } from "./format";
import { toast } from "./stores";

export async function copyText(text: string, done = tr("Copied")): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch (e) {
    toast.error(tr("Could not copy"), errorMessage(e));
  }
}
