import { Wrench, X } from "lucide-react";
import { Modal } from "@/components/Modal";
import { errorMessage, plural } from "@/lib/format";
import { toast, useUi } from "@/lib/stores";
import { SavedInput, ZoneInput } from "./fields";
import { usePrereqs, useSaveSettings, useSettings, WITHOUT } from "./settings";
import { Tools } from "./Tools";
import { tr, tx } from "@/lib/i18n";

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
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-s-[3px] border-warn bg-panel px-4 py-3" role="status" data-testid="setup-strip">
      <p className="min-w-0 flex-1 basis-72 text-[13.5px]">
        <b>{missing.length === 1 ? tr("{0} is missing.", first?.name ?? missing[0].name) : tr("Missing: {0}.", plural(missing.length, "helper program"))}</b>{" "}
        <span className="text-muted">{tx("{0} Everything else works.", missing.length === 1 ? first?.without : tr("Some tools do not work without them."))}</span>
      </p>
      <button className="btn btn-sm" onClick={() => useUi.getState().setSetup(true)}><Wrench className="h-3.5 w-3.5" />{tr(" Set it up")}</button>
      <button className="btn btn-ghost btn-sm" aria-label={tr("Do not show this again")} title={tr("Do not show this again. It stays in Settings.")} onClick={() => void save({ welcome_done: true }).catch((e) => toast.error(tr("Not saved"), errorMessage(e)))}><X className="h-4 w-4" /></button>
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
    void save({ welcome_done: true }).catch((e) => toast.error(tr("Not saved"), errorMessage(e)));
  };
  return (
    <Modal title={tr("Set up Trace")} onClose={close} width={760}>
      <p className="mb-5 max-w-[62ch] text-[13.5px] text-muted">{tr("Trace works with a few free programs. For each one that is missing, copy the command, run it in a Windows terminal and check again. You can also skip this: only the tools named here are affected.")}</p>
      <Tools />
      {data && (
        <div className="mt-5 grid gap-5 border-t border-line pt-5 sm:grid-cols-2">
          <SavedInput label={tr("Your name")} value={data.values.examiner_name} maxLength={200} placeholder={tr("Name or nickname")} hint={tr("Optional. For new projects, shown in the activity log.")} onSave={(x) => save({ examiner_name: x })} />
          <ZoneInput value={data.values.project_timezone} pc={data.pc_timezone} onSave={(x) => save({ project_timezone: x })} />
        </div>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <button className="btn btn-ghost" onClick={close}>{tr("Later")}</button>
        <button className="btn btn-primary" onClick={done}>{tr("Done")}</button>
      </div>
    </Modal>
  );
}
