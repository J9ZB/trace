import { Link } from "react-router-dom";
import { AlertTriangle, Copy, MapPin, Search } from "lucide-react";
import { copyText } from "@/lib/copy";
import { language, tr } from "@/lib/i18n";
import { safeUrl } from "@/lib/safeUrl";
import { thingName } from "@/lib/serverText";
import { KIND_NAME, type Fact } from "./types";

let names: Intl.DisplayNames | undefined;
export function countryName(code: string): string {
  try {
    names ??= new Intl.DisplayNames([language], { type: "region" });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The place for a fact that has a position, on the map of the project. */
const mapLink = (f: Fact, from: string) => `/landmark?${new URLSearchParams({ lat: String(f.lat), lon: String(f.lon), label: f.text || f.label, how: from })}`;

/** What a source says, one line per fact. A fact that can be looked up itself has a button for it. */
export function Facts({ facts, from }: { facts: Fact[]; from: string }) {
  // the same label many times over, such as subdomains, is written once
  return (
    <dl className="text-[14px]">
      {facts.map((f, i) => {
        const again = i > 0 && facts[i - 1].label === f.label;
        const url = f.url ? safeUrl(f.url) : null;
        const picture = f.picture ? safeUrl(f.picture) : null;
        const value = f.text || (f.country ? countryName(f.country) : "");
        const label = thingName(f.label);
        return (
          <div key={i} className={`group grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)] gap-x-4 py-1.5 ${again || !i ? "" : "border-t border-line"}`}>
            <dt className="pt-px text-[13px] text-muted">{again ? <span className="sr-only">{label}</span> : label}</dt>
            <dd className="flex min-w-0 items-start gap-2">
              <span className="min-w-0 flex-1 break-words">
                {f.warn && <AlertTriangle className="me-1.5 mb-0.5 inline h-4 w-4 text-warn" aria-label={tr("Careful")} />}
                {value && (url ? <a href={url} target="_blank" rel="noreferrer" dir="auto" className="underline decoration-line-strong underline-offset-3 hover:text-accent">{value}</a> : <bdi>{value}</bdi>)}
                {value && f.text && f.country && <span className="text-muted"> ({countryName(f.country)})</span>}
                {f.say && <span className={value ? "block text-[13px] text-muted" : ""}>{!value && url ? <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-3 hover:text-accent">{thingName(f.say)}</a> : thingName(f.say)}</span>}
                {picture && <a href={picture} target="_blank" rel="noreferrer" className="block text-[13px] underline underline-offset-3 hover:text-accent">{tr("Open the picture")}</a>}
              </span>
              <span className="flex shrink-0 gap-0.5">
                {f.lat !== undefined && f.lon !== undefined && <Link to={mapLink(f, from)} className="btn btn-ghost btn-sm" title={tr("Show on the map")} aria-label={tr("Show on the map")}><MapPin className="h-3.5 w-3.5" /></Link>}
                {f.look && f.target && <Link to={`/lookup?${new URLSearchParams({ kind: f.look, q: f.target })}`} className="btn btn-ghost btn-sm" title={tr("Look this up: {0}", KIND_NAME[f.look])} aria-label={tr("Look up {0}", f.target)} data-testid="look-next"><Search className="h-3.5 w-3.5" /></Link>}
                {f.text && <button className="btn btn-ghost btn-sm opacity-0 group-hover:opacity-100 focus-visible:opacity-100" title={tr("Copy")} aria-label={tr("Copy {0}", f.text)} onClick={() => void copyText(f.text!)}><Copy className="h-3.5 w-3.5" /></button>}
              </span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
