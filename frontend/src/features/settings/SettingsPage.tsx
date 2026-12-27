import type { ReactNode } from "react";
import { ErrorState, Field, Loading, PageHeader } from "@/components/ui";
import { errorMessage } from "@/lib/format";
import { toast } from "@/lib/stores";
import { SavedInput, ZoneInput } from "./fields";
import { useSaveSettings, useSettings, type AppSettings } from "./settings";
import { Tools } from "./Tools";
import { language, setLanguage, tr, type Language } from "@/lib/i18n";

/** Each in its own words, so it can be found by someone who cannot read the other. */
const LANGUAGES: [Language, string][] = [["en", "English"], ["ar", "العربية"]];
const LANGUAGE = new Intl.DisplayNames(language, { type: "language" });
const languageName = (code: string) => {
  try {
    return LANGUAGE.of(code.split("_")[0]) ?? code;
  } catch {
    return code;
  }
};

export function SettingsPage() {
  const { data, error, refetch } = useSettings();
  const save = useSaveSettings();
  /** for switches and lists: what is chosen is saved at once */
  const pick = async (change: Partial<AppSettings>) => {
    try {
      await save(change);
      return true;
    } catch (e) {
      toast.error(tr("Not saved"), errorMessage(e));
      return false;
    }
  };
  const v = data?.values;
  return (
    <>
      <PageHeader title={tr("Settings")} subtitle={tr("Changes are saved as soon as you leave a field.")} />
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data || !v ? <Loading /> : (
        <div className="mx-auto max-w-5xl px-6 pb-16">
          <Group title={tr("Language")} text={tr("The language of the whole program.")}>
            <div className="flex gap-2 md:col-span-2" role="radiogroup" aria-label={tr("Language")}>
              {LANGUAGES.map(([id, name]) => <button key={id} type="button" role="radio" aria-checked={language === id} lang={id} className={`btn min-w-28 justify-center ${language === id ? "btn-primary" : ""}`} onClick={() => void pick({ language: id }).then((ok) => ok && setLanguage(id))}>{name}</button>)}
            </div>
          </Group>
          <Group title={tr("New projects")} text={tr("Used for the next project you make.")}>
            <SavedInput label={tr("Your name")} value={v.examiner_name} maxLength={200} placeholder={tr("Name or nickname")} hint={tr("Optional. Written next to every step in the log.")} onSave={(x) => save({ examiner_name: x })} />
            <ZoneInput value={v.project_timezone} pc={data.pc_timezone} onSave={(x) => save({ project_timezone: x })} />
            <div className="md:col-span-2"><SavedInput label={tr("Folder for projects")} value={v.cases_root} placeholder={data.default_cases_root} hint={tr("Projects you already have stay where they are.")} onSave={(x) => save({ cases_root: x || data.default_cases_root })} /></div>
          </Group>
          <Group title={tr("Helper programs")} text={tr("Trace uses these programs on your PC. It does not install anything by itself.")}><div className="md:col-span-2"><Tools /></div></Group>
          <Group title={tr("Reading pictures")} text={tr("Finding text and objects in pictures and videos.")}>
            <div className="md:col-span-2">
              <Switch label={tr("Find text and objects automatically")} hint={tr("After every import, in the background")} checked={v.auto_scan} onChange={(auto_scan) => void pick({ auto_scan })} />
            </div>
            <fieldset className="md:col-span-2">
              <legend className="label">{tr("Languages of the text")}</legend>
              {data.languages.length ? (
                <div className="flex flex-wrap gap-x-5 gap-y-1">
                  {data.languages.map((l) => {
                    const on = v.ocr_languages.includes(l);
                    return <label key={l} className="flex cursor-pointer items-center gap-2 py-1 text-[13.5px]"><input type="checkbox" className="h-4 w-4" checked={on} disabled={on && v.ocr_languages.filter((x) => data.languages.includes(x)).length === 1} onChange={() => void pick({ ocr_languages: (on ? v.ocr_languages.filter((x) => x !== l) : [...v.ocr_languages, l]).filter((x) => data.languages.includes(x)) })} /> {languageName(l)}</label>;
                  })}
                </div>
              ) : <p className="text-[13px] text-muted">{tr("No language data found. It comes with Tesseract.")}</p>}
            </fieldset>
            <SavedInput label={tr("Check videos every")} unit={tr("seconds")} type="number" min={0.2} max={60} step={0.1} value={v.scan_every_seconds} hint={tr("Things that are visible for less time can be missed.")} onSave={(x) => save({ scan_every_seconds: Number(x) })} />
            <SavedInput label={tr("At most")} unit={tr("frames per video")} type="number" min={1} max={500} step={1} value={v.scan_max_frames} hint={tr("In long videos these are spread evenly.")} onSave={(x) => save({ scan_max_frames: Number(x) })} />
            <SavedInput label={tr("Minimum confidence")} unit={tr("percent")} type="number" min={5} max={95} step={1} value={Math.round(v.yolo_confidence * 100)} hint={tr("Lower finds more, with more mistakes.")} onSave={(x) => save({ yolo_confidence: Number(x) / 100 })} />
            {data.models.length > 1 && (
              <Field label={tr("Object model")}><select className="input" value={v.yolo_model} onChange={(e) => void pick({ yolo_model: e.target.value })}>{data.models.map((m) => <option key={m}>{m}</option>)}</select></Field>
            )}
          </Group>
          <Group title={tr("Similar pictures")} text={tr("Every two pictures get a difference from 0 (same) to 64.")}>
            <SavedInput label={tr("Allowed difference")} type="number" unit={tr("of 64")} min={0} max={32} step={1} value={v.phash_threshold} hint={tr("8 also finds resized and cropped copies. 0 finds only near-identical ones.")} onSave={(x) => save({ phash_threshold: Number(x) })} />
          </Group>
          <Group title={tr("Audio")} text={tr("Default for finding the mains hum.")}>
            <Field label={tr("Mains hum")} hint={tr("Choose one if your recordings always come from the same region.")}>
              <select className="input" value={v.mains_hz} onChange={(e) => void pick({ mains_hz: Number(e.target.value) as 0 | 50 | 60 })}>
                <option value={0}>{tr("Automatic")}</option>
                <option value={50}>{tr("50 Hz (most of the world)")}</option>
                <option value={60}>{tr("60 Hz (North America and others)")}</option>
              </select>
            </Field>
          </Group>
          <Group title={tr("Maps")} text={tr("Downloaded height data is kept, so places open faster next time.")}>
            <SavedInput label={tr("Space for stored height data")} type="number" unit={tr("MB")} min={50} max={50000} step={50} value={v.tile_cache_mb} hint={tr("When it is full, the oldest data is deleted.")} onSave={(x) => save({ tile_cache_mb: Number(x) })} />
          </Group>
        </div>
      )}
    </>
  );
}

/** Name and reason on the left, the fields on the right. */
function Group({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-10 gap-y-4 border-b border-line py-8 last:border-b-0 lg:grid-cols-[230px_minmax(0,1fr)]" aria-label={title}>
      <div>
        <h2 className="title text-[25px] text-balance">{title}</h2>
        <p className="mt-2 text-[13px] text-muted">{text}</p>
      </div>
      <div className="grid content-start gap-x-6 gap-y-5 md:grid-cols-2">{children}</div>
    </section>
  );
}

function Switch({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5">
      <input type="checkbox" className="mt-0.5 h-4 w-4" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="block text-[13.5px] font-medium">{label}</span><span className="block text-xs text-muted">{hint}</span></span>
    </label>
  );
}
