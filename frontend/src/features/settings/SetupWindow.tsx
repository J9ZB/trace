import { Wrench, X } from "lucide-react";
import { Modal } from "@/components/Modal";
import { errorMessage, plural } from "@/lib/format";
import { toast, useUi } from "@/lib/stores";
import { SavedInput, ZoneInput } from "./fields";
import { usePrereqs, useSaveSettings, useSettings, WITHOUT } from "./settings";
import { Tools } from "./Tools";

/** A line on Home until everything is there or you say that you do not need it. It never stands in the way. */
export function SetupStrip() {
  const { data: s } = useSettings();
  const wanted = s?.values.welcome_done === false;
  const { data } = usePrereqs(wanted);
  const save = useSaveSettings();
  const missing = data?.items.filter((i) => !i.ok) ?? [];
  if (!wanted || !missing.length) return null;
  const first = WITHOUT[missing[0].name];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-l-[3px] border-warn bg-panel px-4 py-3" role="status" data-testid="setup-strip">
      <p className="min-w-0 flex-1 basis-72 text-[13.5px]">
        <b>{missing.length === 1 ? `${first?.name ?? missing[0].name} is missing.` : `Missing: ${plural(missing.length, "helper program")}.`}</b>{" "}
        <span className="text-muted">{missing.length === 1 ? first?.without : "Some tools do not work without them."} Everything else works.</span>
      </p>
      <button className="btn btn-sm" onClick={() => useUi.getState().setSetup(true)}><Wrench className="h-3.5 w-3.5" /> Set it up</button>
      <button className="btn btn-ghost btn-sm" aria-label="Do not show this again" title="Do not show this again. It stays in Settings." onClick={() => void save({ welcome_done: true }).catch((e) => toast.error("Not saved", errorMessage(e)))}><X className="h-4 w-4" /></button>
    </div>
  );
}

export function SetupWindow() {
  const open = useUi((s) => s.setup);
  return open ? <Setup /> : null;
}

function Setup() {
  const { data } = useSettings();
  const save = useSaveSettings();
  const close = () => useUi.getState().setSetup(false);
  const done = () => {
    close();
    void save({ welcome_done: true }).catch((e) => toast.error("Not saved", errorMessage(e)));
  };
  return (
    <Modal title="Set up Trace" onClose={close} width={760}>
      <p className="mb-5 max-w-[62ch] text-[13.5px] text-muted">Trace works with a few free programs. For each one that is missing, copy the command, run it in a Windows terminal and check again. You can also skip this: only the tools named here are affected.</p>
      <Tools />
      {data && (
        <div className="mt-5 grid gap-5 border-t border-line pt-5 sm:grid-cols-2">
          <SavedInput label="Your name" value={data.values.examiner_name} maxLength={200} placeholder="Name or nickname" hint="Optional. For new projects, shown in the activity log." onSave={(x) => save({ examiner_name: x })} />
          <ZoneInput value={data.values.project_timezone} pc={data.pc_timezone} onSave={(x) => save({ project_timezone: x })} />
        </div>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <button className="btn btn-ghost" onClick={close}>Later</button>
        <button className="btn btn-primary" onClick={done}>Done</button>
      </div>
    </Modal>
  );
}
