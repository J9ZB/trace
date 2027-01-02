import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { Copy, ExternalLink, Loader2, Upload } from "lucide-react";
import { Field } from "@/components/ui";
import { post, uploadWithProgress } from "@/lib/api";
import { copyText } from "@/lib/copy";
import { errorMessage } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { useDisplayZone } from "@/lib/queries";
import { thingName } from "@/lib/serverText";
import { formatTime } from "@/lib/time";
import { Facts } from "./Facts";
import { build, EMPTY, ENGINES, type Query } from "./query";
import { KIND_NAME, type Fact } from "./types";

const TOOLS: [id: string, name: string, says: string, body: () => ReactNode][] = [
  ["query", tr("Search builder"), tr("Exact words, one website, a file type or a date"), () => <QueryTool />],
  ["addresses", tr("Possible email addresses"), tr("How a person's address at a company could be written"), () => <AddressTool />],
  ["mail", tr("Email headers"), tr("Where a mail really came from, and when"), () => <MailTool />],
  ["codes", tr("QR codes and barcodes"), tr("Read a code from a picture without opening its link"), () => <CodeTool />],
  ["coordinates", tr("Coordinates"), tr("Change between degrees, UTM, MGRS, plus codes and others"), () => <CoordinateTool />],
  ["decode", tr("Decode text and numbers"), tr("Base64, Morse, hidden times in post numbers, and file hashes"), () => <DecodeTool />],
];

export function Tools() {
  const [params, setParams] = useSearchParams();
  const now = TOOLS.find((t) => t[0] === params.get("tool")) ?? TOOLS[0];
  return (
    <div className="grid items-start gap-x-12 gap-y-8 px-8 pt-9 pb-12 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <ul>
        {TOOLS.map(([id, name, says]) => (
          <li key={id} className="border-t border-line">
            <button className="group block w-full py-2.5 text-start" aria-current={id === now[0]} onClick={() => setParams({ tab: "tools", tool: id })}>
              <span className={`text-[16px] font-medium group-hover:text-accent ${id === now[0] ? "text-accent" : ""}`}>{name}</span>
              <span className="block text-[13px] text-muted">{says}</span>
            </button>
          </li>
        ))}
      </ul>
      <section aria-labelledby="tool" className="max-w-4xl min-w-0" data-testid={`tool-${now[0]}`}>
        <h1 id="tool" className="title mb-6 text-[clamp(38px,4.4vw,64px)] !leading-[0.92]">{now[1]}</h1>
        {now[3]()}
      </section>
    </div>
  );
}

const Problem = ({ error }: { error: unknown }) => (error ? <p className="mt-4 text-[14px] text-danger" role="alert">{errorMessage(error)}</p> : null);

/** One result: what it is, the value, and a button to copy it. */
function Rows({ rows, zone }: { rows: { label: string; text: string }[]; zone?: string }) {
  return (
    <dl className="text-[14px]">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto] items-start gap-x-4 border-t border-line py-2">
          <dt className="text-[13px] text-muted">{thingName(r.label)}</dt>
          <dd className="whitespace-pre-wrap break-words"><bdi>{zone ? formatTime(r.text, zone) : r.text}</bdi></dd>
          <button className="btn btn-ghost btn-sm" title={tr("Copy")} aria-label={tr("Copy {0}", r.text)} onClick={() => void copyText(r.text)}><Copy className="h-3.5 w-3.5" /></button>
        </div>
      ))}
    </dl>
  );
}

/** Asks a moment after the last key, and only shows the answer to what stands in the box now. */
function useAnswer<T>(text: string, ask: (t: string) => Promise<T>): { data?: T; error: unknown } {
  const [v, setV] = useState<{ of: string; data?: T; error?: unknown }>({ of: "" });
  const last = useRef(ask);
  last.current = ask;
  useEffect(() => {
    if (!text.trim()) return;
    let alive = true;
    const t = setTimeout(() => void last.current(text).then((data) => alive && setV({ of: text, data }), (error: unknown) => alive && setV({ of: text, error })), 250);
    return () => { alive = false; clearTimeout(t); };
  }, [text]);
  return v.of === text && text.trim() ? { data: v.data, error: v.error } : { error: null };
}

const TYPES: [string, string][] = [["", tr("Any file or page")], ["pdf", "PDF"], ["doc,docx", "Word"], ["xls,xlsx,csv", "Excel, CSV"], ["ppt,pptx", "PowerPoint"], ["txt,log", tr("Plain text")], ["kml,kmz", "Google Earth (KML)"]];

function QueryTool() {
  const [q, setQ] = useState<Query>(EMPTY);
  const field = (key: keyof Query, label: string, hint = "", type = "text") => (
    <Field label={label} hint={hint}><input dir="auto" type={type} className="input !h-9 !text-[14px]" value={q[key]} onChange={(e) => setQ({ ...q, [key]: e.target.value })} spellCheck={false} /></Field>
  );
  const text = build(q);
  return (
    <>
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {field("words", tr("All of these words"))}
        {field("exact", tr("Exactly these words in this order"))}
        {field("any", tr("At least one of these words"))}
        {field("not", tr("None of these words"))}
        {field("site", tr("Only on this website"), tr("Write -example.com to leave a website out"))}
        <Field label={tr("File type")}><select className="input !h-9 !text-[14px]" value={q.type} onChange={(e) => setQ({ ...q, type: e.target.value })}>{TYPES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>
        {field("title", tr("Words in the title of the page"))}
        {field("address", tr("Words in the address of the page"))}
        {field("after", tr("Newer than"), tr("Dates only work on Google"), "date")}
        {field("before", tr("Older than"), "", "date")}
      </div>
      {text && (
        <>
          <p className="mono mt-7 rounded-md bg-well p-4 !text-[15px] leading-relaxed break-words" dir="ltr" data-testid="query">{text}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {ENGINES.map(([name, url, dates], i) => build(q, dates) && <a key={name} className={`btn ${i ? "" : "btn-primary"}`} href={url + encodeURIComponent(build(q, dates))} target="_blank" rel="noreferrer">{tr("Search on {0}", name)}<ExternalLink className="h-3.5 w-3.5" /></a>)}
            <button className="btn btn-ghost" onClick={() => void copyText(text)}><Copy className="h-3.5 w-3.5" />{tr("Copy")}</button>
          </div>
        </>
      )}
    </>
  );
}

function AddressTool() {
  const [person, setPerson] = useState("");
  const [domain, setDomain] = useState("");
  const run = useMutation({ mutationFn: () => post<string[]>("/api/lookup/tools/addresses", { person, domain }) });
  return (
    <>
      <p className="mb-5 max-w-2xl text-[14px] text-muted">{tr("These are guesses made from the name. Look one up to see whether it appears in a data leak, on Gravatar or on GitHub. Trace never writes to any of them.")}</p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
        <div className="w-64"><Field label={tr("Full name")}><input dir="auto" className="input !h-9 !text-[14px]" maxLength={200} value={person} onChange={(e) => setPerson(e.target.value)} /></Field></div>
        <div className="w-64"><Field label={tr("Website of the company")}><input dir="ltr" className="input !h-9 !text-[14px]" maxLength={300} value={domain} placeholder="example.com" onChange={(e) => setDomain(e.target.value)} spellCheck={false} /></Field></div>
        <button className="btn btn-primary !h-9" disabled={!person.trim() || !domain.trim() || run.isPending}>{tr("Show addresses")}</button>
      </form>
      <Problem error={run.error} />
      {run.data && (run.data.length ? (
        <ul className="mt-6" data-testid="addresses">
          {run.data.map((a) => (
            <li key={a} className="flex items-center gap-2 border-t border-line py-1.5 text-[15px]">
              <bdi className="min-w-0 flex-1 break-all">{a}</bdi>
              <button className="btn btn-ghost btn-sm" title={tr("Copy")} aria-label={tr("Copy {0}", a)} onClick={() => void copyText(a)}><Copy className="h-3.5 w-3.5" /></button>
              <Link className="btn btn-sm" to={`/lookup?${new URLSearchParams({ kind: "email", q: a })}`}>{tr("Look up")}</Link>
            </li>
          ))}
        </ul>
      ) : <p className="mt-5 text-[14px] text-muted">{tr("No address can be made from this name. Write it in Latin letters.")}</p>)}
    </>
  );
}

interface Mail { facts: Fact[]; hops: { source: string; text: string; ips: string[]; time_utc: string | null; seconds: number | null }[] }

function MailTool() {
  const [text, setText] = useState("");
  const zone = useDisplayZone();
  const { data, error } = useAnswer(text, (t) => post<Mail>("/api/lookup/tools/mail", { text: t }));
  return (
    <>
      <p className="mb-3 max-w-2xl text-[14px] text-muted">{tr("In Gmail open the mail, choose the three dots, then “Show original”, and copy everything. In Outlook choose “View message source”. Nothing leaves this PC.")}</p>
      <textarea dir="ltr" className="input mono !h-44 !py-2" maxLength={200_000} value={text} onChange={(e) => setText(e.target.value)} aria-label={tr("Email headers")} spellCheck={false} />
      <Problem error={error} />
      {data && (
        <div className="mt-6 space-y-8">
          <Facts facts={data.facts} from={tr("Email headers")} />
          {data.hops.length > 0 && (
            <section>
              <h2 className="title mb-1 text-[28px]">{tr("The way of the mail")}</h2>
              <p className="mb-3 text-[13px] text-muted">{tr("The first stop is on top. Stops before your own mail service can be made up by the sender.")}</p>
              <ol>
                {data.hops.map((h, i) => (
                  <li key={i} className="grid gap-x-4 border-t border-line py-2 text-[14px] sm:grid-cols-[minmax(0,1fr)_15rem]" data-testid="hop">
                    <span className="min-w-0 break-words"><bdi>{h.source || tr("Unknown")}</bdi> <span className="text-muted">{tr("to")}</span> <bdi>{h.text || tr("Unknown")}</bdi>
                      <span className="mt-1 flex flex-wrap gap-1.5">{h.ips.map((ip) => <Link key={ip} className="btn btn-sm mono" to={`/lookup?${new URLSearchParams({ kind: "ip", q: ip })}`}><bdi>{ip}</bdi></Link>)}</span>
                    </span>
                    <span className="text-[13px] text-muted">{h.time_utc && formatTime(h.time_utc, zone)}{h.seconds !== null && <span className={`block ${h.seconds < -60 ? "text-warn" : ""}`}>{h.seconds < 0 ? tr("{0} s before the last stop. One clock is wrong or the stop is made up", -h.seconds) : tr("{0} s after the last stop", h.seconds)}</span>}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      )}
    </>
  );
}

interface Code { type: string; text: string; guesses: { kind: string; target: string }[] }

function CodeTool() {
  const [params] = useSearchParams();
  const input = useRef<HTMLInputElement>(null);
  const id = Number(params.get("evidence"));
  const frame = params.get("frame");
  const run = useMutation({
    mutationFn: async (file: File | null) => {
      if (!file) return post<Code[]>("/api/lookup/tools/codes", { evidence_id: id, frame: frame ? Number(frame) : null, crop: null });
      const form = new FormData();
      form.append("file", file);
      return uploadWithProgress<Code[]>("/api/lookup/tools/codes/upload", form, () => undefined);
    },
  });
  const { mutate } = run;
  useEffect(() => { if (id) mutate(null); }, [id, frame, mutate]);
  const take = (list: FileList | null) => { if (list?.[0]) mutate(list[0]); };
  return (
    <>
      <div className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-line-strong p-6 text-center" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); take(e.dataTransfer.files); }}>
        <button className="btn btn-primary btn-lg" onClick={() => input.current?.click()} disabled={run.isPending}>{run.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}{tr("Choose a picture")}</button>
        <p className="text-[13px] text-muted">{tr("Or drop it here. It is only read and not added to your files. Nothing leaves this PC.")}</p>
        <input ref={input} type="file" accept="image/*" hidden data-testid="code-file" onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
      </div>
      <Problem error={run.error} />
      {run.data && !run.data.length && <p className="mt-5 text-[14px]">{tr("No code could be read. Cut the picture close to the code, or use a sharper one.")}</p>}
      {run.data?.map((c, i) => (
        <section key={i} className="mt-6 border-t border-line pt-4" data-testid="code">
          <h2 className="text-[13px] text-muted">{thingName(c.type)}</h2>
          <p className="mt-1 text-[18px] whitespace-pre-wrap break-words"><bdi>{c.text}</bdi></p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn btn-sm" onClick={() => void copyText(c.text)}><Copy className="h-3.5 w-3.5" />{tr("Copy")}</button>
            {c.guesses.map((g) => <Link key={g.kind} className="btn btn-sm" to={`/lookup?${new URLSearchParams({ kind: g.kind, q: g.target })}`}>{tr("Look up as {0}", KIND_NAME[g.kind])}</Link>)}
          </div>
        </section>
      ))}
    </>
  );
}

function CoordinateTool() {
  const [text, setText] = useState("");
  const { data, error } = useAnswer(text, (t) => post<{ label: string; text: string }[]>("/api/lookup/tools/coordinates", { text: t }));
  return (
    <>
      <input dir="auto" className="input !h-11 !text-[16px]" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder={tr("48.8584, 2.2945 or 31U DQ 48252 11954 or 8FW4V75V+9R")} aria-label={tr("Coordinates")} spellCheck={false} />
      <p className="mt-2 text-[13px] text-muted">{tr("Any form works, also links from Google Maps and other maps.")}</p>
      <Problem error={error} />
      {data && <div className="mt-6" data-testid="forms"><Rows rows={data} /><Link className="btn mt-4" to={`/lookup?${new URLSearchParams({ kind: "place", q: text.trim() })}`}>{tr("Look up this position")}</Link></div>}
    </>
  );
}

function DecodeTool() {
  const [text, setText] = useState("");
  const zone = useDisplayZone();
  const { data, error } = useAnswer(text, async (t) => {
    const [d, hashes] = await Promise.all([post<{ decoded: { label: string; text: string }[]; times: { label: string; text: string }[] }>("/api/lookup/tools/decode", { text: t }), post<{ label: string; text: string }[]>("/api/lookup/tools/hashes", { text: t })]);
    return { ...d, hashes };
  });
  const part = (title: string, says: string, rows: { label: string; text: string }[], z?: string) => rows.length > 0 && (
    <section><h2 className="title mb-1 text-[28px]">{title}</h2><p className="mb-3 text-[13px] text-muted">{says}</p><Rows rows={rows} zone={z} /></section>
  );
  return (
    <>
      <textarea dir="auto" className="input mono !h-32 !py-2" maxLength={200_000} value={text} onChange={(e) => setText(e.target.value)} placeholder={tr("Paste strange text, a long number or the link of a post")} aria-label={tr("Text to decode")} spellCheck={false} />
      <Problem error={error} />
      {data && (
        <div className="mt-6 space-y-8">
          {!data.decoded.length && !data.times.length && <p className="text-[14px] text-muted">{tr("This does not look like any code Trace knows.")}</p>}
          {part(tr("As a time"), tr("A number fits several clocks. Take the one that makes sense."), data.times, zone)}
          {part(tr("As text"), tr("Every reading that gives readable text."), data.decoded)}
          {part(tr("Hashes of this text"), tr("The same text always gives the same hash."), data.hashes)}
        </div>
      )}
    </>
  );
}
