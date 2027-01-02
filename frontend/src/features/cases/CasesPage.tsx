import { useEffect, useRef, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, AtSign, AudioWaveform, Box, Clock, Download, Earth, FileSearch, Images, Lightbulb, Loader2, type LucideIcon, MapPin, Mountain, Network, Plus, QrCode, ScanSearch, ShieldCheck, Sun, Upload, Wand2, X } from "lucide-react";
import {
  get,
  post,
  uploadWithProgress,
  type CaseImportResult,
  type CaseInfo,
  type CaseList,
  type CaseSummary,
  type ExportResult,
  type Job,
  type LibraryItem,
} from "@/lib/api";
import { filesFromInput } from "@/features/collect/collectFiles";
import { fullUrl } from "@/features/browser/types";
import { openTaken, takeIn } from "@/lib/intake";
import { toWorkspace } from "@/lib/workspace";
import { TourOffer } from "@/features/tour/Tour";
import { SetupStrip } from "@/features/settings/SetupWindow";
import { useSettings } from "@/features/settings/settings";
import { settleBoard } from "@/features/board/store";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { waitForJob } from "@/lib/ws";
import { toast, useUi } from "@/lib/stores";
import { errorMessage, formatBytes, noun, plural, shortHash } from "@/lib/format";
import { formatTime, localTimeZone } from "@/lib/time";
import { ErrorState, Field, Loading, ProgressBar, Section } from "@/components/ui";
import { JobProgress } from "@/components/JobProgress";
import { Thumb } from "@/components/evidence";
import { CaseMark, Lamp } from "./Lamp";
import { caseChanged } from "@/lib/caseSwitch";
import { tr, tx } from "@/lib/i18n";

export function CasesPage() {
  const [params, setParams] = useSearchParams();
  const [showNew, setShowNew] = useState(params.get("new") === "1");
  const { data: current } = useCurrentCase();

  useEffect(() => {
    if (params.get("new") === "1") {
      setShowNew(true);
      setParams({}, { replace: true });
    }
  }, [params, setParams]);

  if (!current) return null; // RequireCase opens the workspace first
  return (
    <>
      <Lamp seed={current.path}>
        <div className="flex min-h-[24rem] flex-col justify-end px-8 pt-8 pb-7">
          <Start c={current} />
        </div>
      </Lamp>
      <div className="space-y-12 p-8">
        <TourOffer />
        <SetupStrip />
        <Tools />
        <Contents c={current} />
        <section aria-labelledby="projects">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="projects" className="title text-[34px]">{tr("Projects")}</h2>
              <p className="mt-1 max-w-2xl text-[13px] text-muted">{tr("Optional. Use a project to keep the files, notes and maps of one topic together.")}</p>
            </div>
            {!showNew && <button className="btn" onClick={() => setShowNew(true)}><Plus className="h-4 w-4" />{tr(" New project")}</button>}
          </div>
          {showNew && <div className="mb-6"><NewCaseForm onClose={() => setShowNew(false)} /></div>}
          <div className="grid items-start gap-6 xl:grid-cols-[3fr_2fr]">
            <OpenCase />
            <ImportArchive />
          </div>
        </section>
      </div>
    </>
  );
}

const LINK = /^(https?:\/\/\S+|(?=\S*[a-z])[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?([/?#]\S*)?)$/i;

/** One box for everything: a place, a link, or files. */
function Start({ c }: { c: CaseInfo }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [words, setWords] = useState("");
  const [problem, setProblem] = useState("");

  const go = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    setWords("");
    // an address, a number or an @name is no place: it goes straight to Look up
    const found = await post<{ kind: string }[]>("/api/lookup/detect", { text: t }).catch(() => []);
    const kind = found[0]?.kind;
    const street = kind === "vin" && /\s/.test(t); // "10000 Sunset Blvd LA" has the length of a car number
    if (kind && !street && !["place", "link", "domain", "name"].includes(kind) && (kind !== "username" || t.startsWith("@"))) return navigate(`/lookup?${new URLSearchParams({ q: t })}`);
    try {
      const [p] = await post<{ lat: number; lon: number; name: string; how: string; size_m: number | null }[]>("/api/landmark/search", { text: t, near: null });
      navigate(`/landmark?${new URLSearchParams({ lat: String(p.lat), lon: String(p.lon), label: p.name, how: p.how, ...(p.size_m ? { size: String(p.size_m) } : {}) })}`);
    } catch (e) {
      if (!LINK.test(t)) {
        setWords(t);
        setProblem(errorMessage(e));
      } else
        try {
          qc.setQueryData(["browser"], await post("/api/browser/open", { urls: [fullUrl(t)], tab: null }));
          navigate("/browser");
        } catch (e) {
          toast.error(tr("The page could not be opened"), errorMessage(e));
        }
    }
    setBusy(false);
  };

  return (
    <div data-testid="current-case">
      <h1 dir="auto" className="title line-clamp-3 max-w-5xl pb-[0.12em] text-[clamp(56px,8vw,112px)] !leading-[0.88] break-words" title={c.name}>{c.is_workspace ? tr("Drop a file to start") : c.name}</h1>
      {c.description && <p dir="auto" className="mt-4 line-clamp-2 max-w-2xl text-[16px] leading-relaxed text-lamp-ink">{c.description}</p>}
      <form className="mt-5 flex max-w-3xl flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <input className="h-13 min-w-0 flex-[1_1_20rem] rounded-md border border-lamp-ink/45 bg-lamp-deep/80 px-4 text-[16px] text-fg outline-none placeholder:text-lamp-ink focus:border-accent" dir="auto" value={text} onChange={(e) => { setText(e.target.value); setWords(""); }} placeholder={tr("Paste a link, place, coordinates, email, @username or phone number")} aria-label={tr("Link, place, coordinates, email, username or phone number")} spellCheck={false} />
        {text.trim() ? (
          <button className="btn btn-primary btn-lg !h-13" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{tr(" Open")}</button>
        ) : (
          <button className="btn btn-primary btn-lg !h-13" type="button" onClick={() => input.current?.click()}><Upload className="h-4.5 w-4.5" />{tr(" Choose files")}</button>
        )}
        <input ref={input} type="file" multiple hidden data-testid="home-files" onChange={(e) => { void takeIn(filesFromInput(e.target.files), (items) => void (items.length === 1 && openTaken(items[0], navigate))); e.target.value = ""; }} />
      </form>
      {words ? (
        <p className="mt-3 max-w-3xl text-[14px] text-lamp-ink" role="alert">
          {tx("{0} You can also look on {1} or {2}, then paste its address here.", problem, <a className="font-semibold text-fg underline" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(words)}`}>{tr("OpenStreetMap")}</a>, <a className="font-semibold text-fg underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(words)}`}>{tr("Google Maps")}</a>)}
          {" "}{tx("Not a place? {0}", <button className="font-semibold text-fg underline" onClick={() => navigate(`/lookup?${new URLSearchParams({ q: words })}`)}>{tr("Look it up as a name, username or company")}</button>)}
        </p>
      ) : (
        <p className="mt-3 text-[14px] text-lamp-ink">{tr("You can also drop files on any screen, or paste a screenshot with Ctrl+V. Your files stay on this PC.")}</p>
      )}
      {c.evidence_count > 0 && <Latest count={c.evidence_count} />}
    </div>
  );
}

const PICTURES = "image/*,video/*";

/** The tools that begin with a file, and the ones that begin with a place or a time. */
function Tools() {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const then = useRef<(id: number) => void>(() => undefined);
  const { openViewer, setReverse, setOpenEvidence, setMaker, setCompare } = useUi();
  const list: [string, string, LucideIcon, string, (id: number) => void][] = [
    [tr("Reverse image search"), tr("Search with Google Lens, Yandex, Bing and TinEye"), ScanSearch, PICTURES, (id) => setReverse({ id, frame: null })],
    [tr("Photo and video viewer"), tr("Zoom, sharpen, brighten and check for editing"), Wand2, PICTURES, (id) => openViewer({ id })],
    [tr("Metadata"), tr("Camera, date, location and everything else in a file"), FileSearch, "", (id) => setOpenEvidence(id)],
    [tr("Photo to 3D model"), tr("Turn one photo into a 3D model"), Box, "image/*", (id) => setMaker({ id, frame: null })],
    [tr("Compare pictures"), tr("Slide, blend or line up two pictures"), Images, "image/*", (id) => setCompare({ a: { id, frame: null }, b: null })],
    [tr("QR codes and barcodes"), tr("Read a code from a picture without opening its link"), QrCode, PICTURES, (id) => navigate(`/lookup?tab=tools&tool=codes&evidence=${id}`)],
    [tr("Audio analysis"), tr("Spectrogram, noise filters, mains hum and cuts"), AudioWaveform, "audio/*,video/*", (id) => navigate(`/audio?id=${id}`)],
  ];
  const places: [string, string, LucideIcon, string][] = [
    [tr("Look up"), tr("Email, username, website, phone, plane, ship and more"), AtSign, "/lookup"],
    [tr("Map"), tr("Satellite map with pins, photos and measurements"), MapPin, "/landmark"],
    [tr("Find location"), tr("Find the country, nearby places and past weather"), Earth, "/where"],
    [tr("Terrain"), tr("Compare hills and skylines with your photo"), Mountain, "/terrain"],
    [tr("Sun and shadow"), tr("Find the time, date or place from a shadow"), Sun, "/sun"],
    [tr("Board"), tr("Connect people, posts, photos and maps"), Network, "/board"],
    [tr("Timeline"), tr("Photos, posts and events in order of time"), Clock, "/timeline"],
    [tr("OSINT practice"), tr("Solve exercises and check your answers"), Lightbulb, "/practice"],
  ];
  const row = (title: string, sub: string, Icon: LucideIcon, onClick: () => void) => (
    <li key={title}>
      <button className="group flex w-full items-center gap-5 border-t border-line py-4 text-start transition-colors hover:border-accent" onClick={onClick}>
        <Icon className="h-7 w-7 shrink-0 text-accent transition-colors group-hover:text-accent" strokeWidth={1.6} aria-hidden />
        <span className="min-w-0">
          <span className="title block text-[clamp(26px,2.6vw,38px)] !leading-none transition-colors group-hover:text-accent">{title}</span>
          <span className="mt-1.5 block text-[13px] text-muted">{sub}</span>
        </span>
      </button>
    </li>
  );
  return (
    <section aria-label={tr("Tools")} data-testid="questions">
      <input ref={input} type="file" hidden data-testid="question-file" onChange={(e) => { void takeIn(filesFromInput(e.target.files), (items) => then.current(items[0].id)); e.target.value = ""; }} />
      <div className="grid gap-x-14 lg:grid-cols-2">
        <ul>{list.map(([t, s, I, accept, open]) => row(t, s, I, () => {
          then.current = open;
          if (!input.current) return;
          input.current.accept = accept;
          input.current.click();
        }))}</ul>
        <ul>{places.map(([t, s, I, to]) => row(t, s, I, () => navigate(to)))}</ul>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------

function NewCaseForm({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: zones } = useQuery({ queryKey: ["timezones"], queryFn: () => get<string[]>("/api/cases/timezones"), staleTime: Infinity });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const { data: defaults } = useSettings();
  const [typedTz, setTz] = useState<string | null>(null);
  const [typedName, setExaminer] = useState<string | null>(null);
  const tz = typedTz ?? (defaults?.values.project_timezone || localTimeZone());
  const examiner = typedName ?? defaults?.values.examiner_name ?? "";
  const create = useMutation({
    mutationFn: () => post<CaseInfo>("/api/cases", { name, description, timezone_default: tz, examiner_name: examiner }),
    onSuccess: async (c) => {
      await caseChanged(qc);
      toast.success(tr("Project made"), c.name);
      onClose();
      navigate("/collect");
    },
    onError: (e) => toast.error(tr("The project could not be made"), errorMessage(e)),
  });
  const tzValid = !zones || zones.includes(tz);

  return (
    <Section
      title={tr("New project")}
      actions={
        <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label={tr("Close")}>
          <X className="h-4 w-4" />
        </button>
      }
    >
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Field label={tr("Project name *")}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus required placeholder={tr("e.g. The photo from the harbour")} />
        </Field>
        <Field label={tr("Your name")} hint={tr("Optional. Shown in the activity log.")}>
          <input className="input" value={examiner} onChange={(e) => setExaminer(e.target.value)} placeholder={tr("Name or nickname")} />
        </Field>
        <Field label={tr("Timezone")} hint={tzValid ? tr("Used to show times when the clock below is set to “Project”.") : tr("This timezone is not known. Pick one from the list.")}>
          <input className={`input ${tzValid ? "" : "border-danger"}`} list="tz-list" value={tz} onChange={(e) => setTz(e.target.value)} />
          <datalist id="tz-list">{zones?.map((z) => <option key={z} value={z} />)}</datalist>
        </Field>
        <Field label={tr("Description")}>
          <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={tr("What it is about")} />
        </Field>
        <div className="flex items-center gap-2 md:col-span-2">
          <button className="btn btn-primary" type="submit" disabled={!name.trim() || !tzValid || create.isPending}>
            {create.isPending && <Loader2 className="h-4 w-4 animate-spin" />}{tr(" Create and open")}
          </button>
          <button className="btn btn-ghost" type="button" onClick={onClose}>
            {tr("Cancel")}
          </button>
        </div>
      </form>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------

/** The newest evidence, straight from the library. A click opens the item. */
function Latest({ count }: { count: number }) {
  const setOpenEvidence = useUi((s) => s.setOpenEvidence);
  const { data } = useQuery({
    queryKey: ["evidence", "latest", count], // more items, same case: keep the old strip until the new one is here
    queryFn: () => get<{ items: LibraryItem[] }>("/api/evidence?limit=16&desc=true"),
    // never after a reset: then the project changed, and these numbers mean other files
    placeholderData: (before, q) => (q?.queryKey[2] === count ? undefined : before),
  });
  return (
    <ul className="mt-7 flex h-24 gap-2 overflow-hidden" aria-label={tr("Newest files")}>
      {data?.items.map((it) => (
        <li key={it.id} className="shrink-0">
          <button className="block h-24 w-32 overflow-hidden rounded-md focus-visible:-outline-offset-2" onClick={() => setOpenEvidence(it.id)} aria-label={tr("Open {0}", it.original_name)} title={it.original_name}>
            <Thumb id={it.id} kind={it.kind} hasThumb={it.has_thumb} className="h-full w-full" />
          </button>
        </li>
      ))}
    </ul>
  );
}

const KIND_NAMES: Record<string, [string, string]> = {
  image: ["picture", "pictures"],
  video: ["video", "videos"],
  audio: [tr("audio file"), tr("audio files")],
  document: ["document", "documents"],
  webcapture: [tr("saved page"), tr("saved pages")],
  model3d: [tr("3D model"), tr("3D models")],
  other: [tr("other file"), tr("other files")],
};

function Contents({ c }: { c: CaseInfo }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const zone = useDisplayZone();
  const [exporting, setExporting] = useState<Job | null>(null);
  const doExport = async () => {
    try {
      const job = await post<Job>("/api/cases/current/export");
      setExporting(job);
      const done = await waitForJob<ExportResult>(job.id);
      setExporting(null);
      if (done.status === "done" && done.result) {
        toast.success(tr("Project exported"), tr("{0}, SHA-256 {1}", done.result.archive, shortHash(done.result.sha256)));
        void qc.invalidateQueries({ queryKey: ["exports"] });
      } else if (done.status === "failed") toast.error(tr("Export failed"), done.error ?? "");
    } catch (e) {
      setExporting(null);
      toast.error(tr("Export failed"), errorMessage(e));
    }
  };

  const { data: exports } = useQuery({ queryKey: ["exports", c.path], queryFn: () => get<{ name: string; size: number }[]>("/api/cases/current/exports") });
  const kinds = Object.entries(c.evidence_by_kind).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  const fact = (key: string, n: number, what: string) => (
    <div key={key} className="flex flex-col-reverse justify-end">
      <dt className="mt-1 text-[13px] text-muted">{what}</dt>
      <dd className="font-display text-[44px] leading-none font-extrabold">{n.toLocaleString("en-US")}</dd>
    </div>
  );
  return (
    <section aria-labelledby="inside" data-testid="contents">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="inside" dir="auto" className="title truncate text-[34px]">{c.is_workspace ? tr("In your workspace") : tr("In {0}", c.name)}</h2>
          <p className="mt-1 text-[13px] text-muted">{tx("{0} since {1}, times in {2}", formatBytes(c.evidence_bytes), formatTime(c.created_at, zone, { seconds: false }), c.timezone_default)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn" onClick={() => navigate("/library")}><Images className="h-4 w-4" />{tr(" Open library")}</button>
          <button className="btn" onClick={() => navigate("/session")}>{tr("Edit info")}</button>
          <button className="btn" onClick={doExport} disabled={!!exporting}>{exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}{tr(" Export")}</button>
          {!c.is_workspace && <button className="btn" onClick={() => void toWorkspace(qc)}>{tr("Back to my workspace")}</button>}
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-12 gap-y-5">
        {kinds.map(([k, n]) => fact(k, n ?? 0, noun(n ?? 0, ...(KIND_NAMES[k] ?? KIND_NAMES.other))))}
        {fact("posts", c.post_count, noun(c.post_count, "post"))}
        {fact("log", c.log_count, noun(c.log_count, tr("log entry"), tr("log entries")))}
      </dl>
      <div className="mono mt-4 truncate text-faint" title={c.path}>{c.path}</div>
      {exports && exports.length > 0 && (
        <div className="mt-5 max-w-3xl">
          <h2 className="mb-2 text-[15px] font-semibold">{tr("Exports")}</h2>
          <ul className="space-y-1">
            {exports.slice(0, 5).map((x) => (
              <li key={x.name} className="flex items-center gap-3 text-[13px]">
                <Archive className="h-3.5 w-3.5 text-faint" />
                <span className="mono flex-1 truncate">{x.name}</span>
                <span className="text-xs text-faint">{formatBytes(x.size)}</span>
                <a className="btn btn-sm" href={`/api/cases/current/exports/${encodeURIComponent(x.name)}`} download>
                  <Download className="h-3.5 w-3.5" />{tr(" Download")}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------

function OpenCase() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["cases"], queryFn: () => get<CaseList>("/api/cases") });
  const [path, setPath] = useState("");
  const open = useMutation({
    mutationFn: async (p: string) => {
      if (!(await settleBoard())) throw new Error(tr("The board of the current project has unsaved edits"));
      return post<CaseInfo>("/api/cases/open", { path: p });
    },
    onSuccess: async (c) => {
      await caseChanged(qc);
      toast.success(tr("Project opened"), c.name);
      navigate(c.evidence_count ? "/library" : "/collect");
    },
    onError: (e) => toast.error(tr("The project could not be opened"), errorMessage(e)),
  });

  const all: CaseSummary[] = [...(data?.recent ?? []), ...(data?.in_root ?? [])];

  return (
    <Section title={tr("Open a project")} className="flex flex-col">
      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : all.length === 0 ? (
        <p className="text-[13px] text-muted">{tx("New projects are kept in {0}", <span className="mono">{data?.cases_root}</span>)}</p>
      ) : (
        <ul className="-mx-2 max-h-[26rem] space-y-0.5 overflow-y-auto" data-testid="case-list">
          {all.map((c) => {
            const isCurrent = data?.current === c.path;
            return (
              <li key={c.path}>
                <button
                  className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-start hover:bg-raised disabled:cursor-default"
                  disabled={isCurrent || !!c.error || open.isPending}
                  onClick={() => open.mutate(c.path)}
                >
                  <CaseMark path={c.path} on={isCurrent} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-semibold">{c.name}{c.is_workspace && c.name !== tr("My workspace") && <span className="font-normal text-muted">{tr(" (your workspace)")}</span>}</div>
                    {/* truncate from the left so the distinguishing folder name stays visible */}
                    <div className="mono truncate text-start text-faint [direction:rtl]" title={c.path}>
                      <bdi>{c.path}</bdi>
                    </div>
                  </div>
                  <div className="shrink-0 text-end text-xs text-faint">
                    {c.error ? <span className="text-danger">{c.error}</span> : isCurrent ? <span className="text-accent">{tr("Open now")}</span> : plural(c.evidence_count ?? 0, "item")}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <form
        className="mt-4 flex gap-2 border-t border-line pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (path.trim()) open.mutate(path.trim().replace(/^"|"$/g, ""));
        }}
      >
        <input className="input" placeholder={tr("Or paste the path of a project folder")} value={path} onChange={(e) => setPath(e.target.value)} />
        <button className="btn" type="submit" disabled={!path.trim() || open.isPending}>{tr("Open")}</button>
      </form>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------

function ImportArchive() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState("");
  const [upload, setUpload] = useState<number | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [result, setResult] = useState<{ ok: true; r: CaseImportResult } | { ok: false; error: string } | null>(null);
  const busy = upload !== null || job !== null;

  const run = async (start: () => Promise<Job>) => {
    setResult(null);
    try {
      const j = await start();
      setUpload(null);
      setJob(j);
      const done = await waitForJob<CaseImportResult>(j.id);
      setJob(null);
      if (done.status === "done" && done.result) {
        setResult({ ok: true, r: done.result });
        void qc.invalidateQueries({ queryKey: ["cases"] });
      } else setResult({ ok: false, error: done.error ?? done.status });
    } catch (e) {
      setUpload(null);
      setJob(null);
      setResult({ ok: false, error: errorMessage(e) });
    }
  };

  const onFile = (f: File | undefined) => {
    if (!f) return;
    const form = new FormData();
    form.append("file", f);
    setUpload(0);
    void run(() => uploadWithProgress<Job>("/api/cases/import", form, (l, t) => setUpload(t ? l / t : 0)));
  };

  const openImported = useMutation({
    mutationFn: async (p: string) => {
      if (!(await settleBoard())) throw new Error(tr("The board of the current project has unsaved edits"));
      return post<CaseInfo>("/api/cases/open", { path: p });
    },
    onSuccess: async (c) => {
      await caseChanged(qc);
      toast.success(tr("Project opened"), c.name);
      setResult(null);
    },
    onError: (e) => toast.error(tr("The project could not be opened"), errorMessage(e)),
  });

  return (
    <Section title={tr("Import a project (.tracecase)")}>
      <p className="mb-4 text-[13px] text-muted">
        {tr("Open a project that was exported from Trace. Every file is checked first.")}
      </p>
      <div className="flex flex-wrap gap-2">
        <input ref={fileRef} type="file" accept=".tracecase,.zip" className="hidden" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
        <button className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
          <Upload className="h-4 w-4" />{tr(" Choose file…")}
        </button>
      </div>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (path.trim()) void run(() => post<Job>("/api/cases/import-path", { path: path.trim().replace(/^"|"$/g, "") }));
        }}
      >
        <input className="input" placeholder={tr("Or paste the path of the file")} value={path} onChange={(e) => setPath(e.target.value)} />
        <button className="btn" type="submit" disabled={!path.trim() || busy}>{tr("Import")}</button>
      </form>
      {upload !== null && (
        <div className="mt-4 text-xs text-muted">
          {tx("Uploading… {0}%", Math.round(upload * 100))}
          <ProgressBar value={upload} className="mt-1" />
        </div>
      )}
      {job && <JobProgress jobId={job.id} />}
      {result?.ok === true && (
        <div className="mt-4 rounded-md border border-ok/40 bg-ok/8 p-3 text-[13px]" data-testid="import-result">
          <div className="flex items-center gap-2 font-medium text-ok">
            <ShieldCheck className="h-4 w-4" />{tr(" Project imported")}
          </div>
          <ul className="mt-2 space-y-0.5 text-xs text-muted">
            <li>{tx("{0} checked", plural(result.r.files_verified, "file"))}</li>
            <li>{tx("{0} unchanged", plural(result.r.evidence_verified, "item"))}</li>
            <li>{tr("Activity log: ")}{result.r.audit_chain_ok ? "intact" : <span className="text-danger">{tr("changed, see the activity log")}</span>}</li>
            <li className="mono truncate">{tx("Archive SHA-256 {0}", result.r.archive_sha256)}</li>
            <li className="mono truncate">{result.r.path}</li>
          </ul>
          <button className="btn btn-primary btn-sm mt-3" onClick={() => openImported.mutate(result.r.path)}>{tr("Open imported project")}</button>
        </div>
      )}
      {result?.ok === false && (
        <div className="mt-4 rounded-md border border-danger/40 bg-danger/10 p-3 text-[13px]" data-testid="import-error">
          <div className="font-medium text-danger">{tr("Import failed")}</div>
          <div className="mt-1 break-words text-xs text-muted">{result.error}</div>
        </div>
      )}
    </Section>
  );
}
