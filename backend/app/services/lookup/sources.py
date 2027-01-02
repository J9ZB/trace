"""Who can be asked about what, and how each answer is read (SPEC §26).

Every source is free, needs no account and is asked one question at a time. ``sends`` is shown before anything starts.
A source that finds nothing raises ``Nothing``; one that cannot be asked raises ``AskError``. An answer in an unknown
form is an error as well: "nothing found" is only said when the source said so.
"""

from __future__ import annotations

import hashlib
import ipaddress
import re
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from html import unescape
from typing import Any
from urllib.parse import quote, unquote, urlsplit

from app.services.lookup import detect, offline
from app.services.lookup.facts import Fact, dig, line, web
from app.services.lookup.net import Ask, AskError, Nothing, is_public, join

Run = Callable[[Ask, str], list[Fact]]
MANY = 60  # facts of one kind from one source


@dataclass(frozen=True)
class Source:
    id: str
    name: str
    host: str  # who gets the question; empty: nobody, it is worked out here
    kinds: tuple[str, ...]
    about: str
    sends: str
    run: Run
    on: bool = True
    touches: bool = False  # it opens the website itself, whose owner can see the visit
    view: str = ""  # the page for people, with {} for what was asked
    licence: str = ""


SOURCES: list[Source] = []


def source(id: str, name: str, host: str, kinds: str, about: str, sends: str, **more: Any) -> Callable[[Run], Run]:
    def keep(fn: Run) -> Run:
        SOURCES.append(Source(id, name, host, tuple(kinds.split()), about, sends, fn, **more))
        return fn

    return keep


def q(s: str) -> str:
    return quote(s, safe="")


def day(v: Any) -> str:
    return line(v, 40)[:10]


def need(facts: list[Fact]) -> list[Fact]:
    if not facts:
        raise Nothing
    return facts


def _rows(v: Any) -> list[dict[str, Any]]:
    if not isinstance(v, list):
        raise AskError("The answer could not be read")
    return [x for x in v if isinstance(x, dict)]


# ---------------------------------------------------------------- worked out on this PC

_LOCAL: dict[str, Callable[[str], list[Fact]]] = {
    "email": offline.email,
    "phone": offline.phone,
    "vin": offline.vin,
    "iban": offline.iban,
    "ship": offline.ship,
    "aircraft": offline.aircraft,
    "hash": offline.hashed,
    "wallet": offline.wallet,
    "mac": offline.mac,
    "place": offline.place,
    "link": offline.link,
    "ip": offline.ip,
}


def local(kind: str, target: str) -> list[Fact]:
    """Empty when nothing can be read from the target itself."""
    return _LOCAL[kind](target) if kind in _LOCAL else []


# ---------------------------------------------------------------- email


@source(
    "gravatar",
    "Gravatar",
    "gravatar.com",
    "email",
    "Public profile picture and name of the address",
    "A SHA-256 of the address, not the address itself",
    view="https://gravatar.com/",
)
def gravatar(ask: Ask, t: str) -> list[Fact]:
    h = hashlib.sha256(t.strip().lower().encode()).hexdigest()
    d = ask.json(f"https://api.gravatar.com/v3/profiles/{h}")
    out = [Fact("Profile", line(d["display_name"]) or h[:12], url=web(d.get("profile_url")))]
    for k, label in (
        ("job_title", "Job"),
        ("company", "Company"),
        ("location", "Location"),
        ("description", "About"),
        ("pronunciation", "Pronunciation"),
    ):
        if line(d.get(k)):
            out.append(Fact(label, line(d[k])))
    for a in d.get("verified_accounts") or []:
        out.append(
            Fact("Confirmed account", f"{line(dig(a, 'service_label'))}: {line(dig(a, 'url'))}", url=web(dig(a, "url")))
        )
    if web(d.get("avatar_url")):
        out.append(Fact("Picture", web(d["avatar_url"]), url=web(d["avatar_url"])))
    return out


@source(
    "breaches",
    "XposedOrNot",
    "api.xposedornot.com",
    "email",
    "Known data leaks this address was part of",
    "The address",
    view="https://xposedornot.com/",
)
def breaches(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://api.xposedornot.com/v1/check-email/{q(t)}")
    names = [line(x) for group in d["breaches"] for x in (group if isinstance(group, list) else [group])]
    if not names:
        raise Nothing
    about: dict[str, dict[str, Any]] = {}
    try:
        for b in _rows(ask.json("https://haveibeenpwned.com/api/v3/breaches", missing=())):
            about[re.sub(r"\W", "", line(b.get("Name"))).lower()] = b
    except (AskError, Nothing):
        pass  # the list only adds dates and what was in each leak
    out = []
    for n in sorted(names, key=lambda n: day(dig(about, re.sub(r"\W", "", n).lower(), "BreachDate")), reverse=True):
        leak = about.get(re.sub(r"\W", "", n).lower())
        text = (
            f"{day(leak['BreachDate'])} {line(leak['Title'])}: {', '.join(map(str, leak.get('DataClasses') or []))}"
            if leak
            else n
        )
        out.append(Fact("Data leak", line(text), warn=True))
    return out


def _unquote_uid(s: str) -> str:
    return (
        re.sub(r"%([0-9A-Fa-f]{2})", lambda m: chr(int(m[1], 16)), s)
        .encode("latin-1", "ignore")
        .decode("utf-8", "replace")
    )


def _uids(text: str) -> list[tuple[str, str, str]]:
    """(name, address, day it was made) of every identity in the list of a key server."""
    import datetime as dt

    out = []
    for row in text.splitlines():
        p = row.split(":")
        if p[0] == "uid" and len(p) > 1:
            m = re.match(r"(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$", _unquote_uid(p[1]))
            when = (
                dt.datetime.fromtimestamp(int(p[2]), dt.UTC).strftime("%Y-%m-%d")
                if len(p) > 2 and p[2].isdigit()
                else ""
            )
            name, addr = (m[1], m[2]) if m else ("", p[1] if "@" in p[1] else "")
            if addr:
                out.append((line(name, 120), addr.lower(), when))
    return out


@source(
    "keys",
    "Ubuntu keyserver",
    "keyserver.ubuntu.com",
    "email domain",
    "Names and other addresses on public encryption keys",
    "The address, or the website",
    view="https://keyserver.ubuntu.com/",
)
def keys(ask: Ask, t: str) -> list[Fact]:
    r = ask.get(f"https://keyserver.ubuntu.com/pks/lookup?op=index&options=mr&search={q(t)}", missing=(404,))
    found = _uids(r.text())
    if "info:" not in r.text():
        raise AskError("The answer could not be read")
    out, seen = [], set()
    low = t.lower()
    if "@" not in t:
        found = [u for u in found if u[1].rpartition("@")[2] == low or u[1].endswith("." + low)]
    elif all(u[1] != low for u in found):
        raise Nothing
    for name, addr, when in found:
        if (name, addr) not in seen:
            seen.add((name, addr))
            text = f"{name} <{addr}>" if name else addr
            out.append(
                Fact(
                    "Name on a key" if addr == low else "Address on a key",
                    text + (f", {when}" if when else ""),
                    say="Anybody can put a key with any name here, so this is a hint and no proof",
                    look="name" if addr == low and name else "email",
                    target=name if addr == low and name else addr,
                )
            )
    return need(out[:MANY])


@source(
    "openpgp",
    "keys.openpgp.org",
    "keys.openpgp.org",
    "email",
    "Encryption key whose owner confirmed the address",
    "The address",
    view="https://keys.openpgp.org/",
)
def openpgp(ask: Ask, t: str) -> list[Fact]:
    text = ask.get(f"https://keys.openpgp.org/vks/v1/by-email/{q(t)}").text()
    if "BEGIN PGP PUBLIC KEY" not in text:
        raise AskError("The answer could not be read")
    out = [Fact("Key", say="The owner of this address confirmed it and has an encryption key")]
    for m in re.finditer(r"^Comment: (.+)$", text, re.M):
        out.append(Fact("On the key", line(m[1])))
    return out


@source(
    "github_mail",
    "GitHub",
    "api.github.com",
    "email",
    "Accounts that published code with this address",
    "The address",
    view="https://github.com/search?type=commits&q=author-email%3A{}",
)
def github_mail(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(
        f"https://api.github.com/search/commits?q=author-email:{q(t)}&per_page=50&sort=author-date",
        headers={"Accept": "application/vnd.github+json"},
    )
    who: dict[tuple[str, str], list[str]] = {}
    today = offline.now()
    places: dict[str, str] = {}
    for c in _rows(d["items"]):
        a = dig(c, "commit", "author") or {}
        if line(a.get("email")).lower() != t.lower():
            continue
        who.setdefault((line(dig(c, "author", "login")), line(a.get("name"))), []).append(day(a.get("date")))
        places.setdefault(line(dig(c, "repository", "full_name")), web(dig(c, "repository", "html_url")))
    out = []
    for (login, name), days in who.items():
        if login:
            out.append(Fact("GitHub account", login, url=f"https://github.com/{login}", look="username", target=login))
        if name:
            out.append(
                Fact(
                    "Name used",
                    name,
                    look="name",
                    target=name,
                    say="Anybody can write any name and address into code, so this is a hint and no proof",
                )
            )
        days = [d for d in days if "1990" < d <= today]  # the clock of a PC can say anything
        if days:
            out.append(Fact("Code from", f"{min(days)} – {max(days)}"))
    out += [Fact("Project", n, url=u) for n, u in list(places.items())[:15] if n]
    return need(out)


MAILERS = (
    ("google.com", "Google Workspace"),
    ("googlemail.com", "Google Workspace"),
    ("outlook.com", "Microsoft 365"),
    ("protonmail", "Proton"),
    ("zoho", "Zoho"),
    ("yandex", "Yandex"),
    ("mimecast", "Mimecast"),
    ("pphosted", "Proofpoint"),
    ("messagingengine", "Fastmail"),
    ("icloud", "iCloud"),
    ("mail.ru", "Mail.ru"),
    ("secureserver", "GoDaddy"),
    ("amazonaws", "Amazon"),
    ("cloudflare", "Cloudflare"),
    ("barracuda", "Barracuda"),
    ("ovh", "OVH"),
    ("ionos", "IONOS"),
    ("hostinger", "Hostinger"),
    ("privateemail", "Namecheap"),
    ("registrar-servers", "Namecheap"),
)


def _txt(v: str) -> str:
    parts = re.findall(r'"((?:[^"\\]|\\.)*)"', v)
    return "".join(parts).replace('\\"', '"') if parts else v


def _dmarc(ask: Ask, host: str) -> str:
    return next((x for x in map(_txt, ask.dns(f"_dmarc.{host}", "TXT")) if x.lower().startswith("v=dmarc1")), "")


def _mail_setup(ask: Ask, host: str) -> list[Fact]:
    out = []
    named = [x.split()[-1].rstrip(".").lower() for x in ask.dns(host, "MX") if x.split()]
    servers = [x for x in named if x]
    if not named and (ask.dns(host, "A") or ask.dns(host, "AAAA")):
        out.append(Fact("Mail server", host, say="None is named, so mail goes to the website itself, if it takes any"))
    elif not servers:
        out.append(Fact("Mail server", say="There is none, so mail to this website does not arrive", warn=True))
    for s in servers[:5]:
        out.append(Fact("Mail server", s))
    if by := next((n for k, n in MAILERS if any(k in s for s in servers)), ""):
        out.append(Fact("Mail provider", by))
    spf = next((x for x in map(_txt, ask.dns(host, "TXT")) if x.lower().startswith("v=spf1")), "")
    dmarc = _dmarc(ask, host)
    rule = re.search(r"\bp=\s*(\w+)", dmarc, re.I)
    if not dmarc and _own(host) != host:  # the rule of the name above counts for its parts
        dmarc = _dmarc(ask, _own(host))
        rule = re.search(r"\bsp=\s*(\w+)", dmarc, re.I) or re.search(r"\bp=\s*(\w+)", dmarc, re.I)
    strict = bool(rule and rule[1].lower() in ("reject", "quarantine"))
    out.append(
        Fact(
            "Faked senders",
            spf and "SPF" + (", DMARC" if dmarc else ""),
            warn=not strict,
            say="The website asks others to refuse mail that only pretends to be from it"
            if strict
            else "The website does not ask others to refuse fakes, so a sender here is easy to fake",
        )
    )
    return out


@source(
    "mail_dns",
    "Mail setup",
    "cloudflare-dns.com",
    "email",
    "Whether the address can get mail, who runs it, and how easily it is faked",
    "Only the part after the @",
)
def mail_dns(ask: Ask, t: str) -> list[Fact]:
    return _mail_setup(ask, t.rpartition("@")[2])


@source(
    "disposable",
    "Throwaway addresses",
    "raw.githubusercontent.com",
    "email",
    "Whether the provider gives out addresses for a few minutes",
    "Nothing. A list is downloaded",
)
def disposable(ask: Ask, t: str) -> list[Fact]:
    text = ask.get(
        "https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/"
        "disposable_email_blocklist.conf",
        missing=(),
    ).text()
    names = set(text.split())
    if len(names) < 100 and "mailinator.com" not in names:
        raise AskError("The answer could not be read")
    parts = t.rpartition("@")[2].lower().split(".")
    if any(".".join(parts[i:]) in names for i in range(len(parts) - 1)):
        return [Fact("Kind", say="Throwaway address: anybody can make one and drop it after a few minutes", warn=True)]
    raise Nothing


# ---------------------------------------------------------------- websites


def _contacts(entities: Any, out: list[Fact], depth: int = 0) -> None:
    for e in (entities or [])[:20] if isinstance(entities, list) else []:
        if not isinstance(e, dict):
            continue
        roles = [line(r) for r in e.get("roles") or []]
        fields: dict[str, str] = {}
        for v in dig(e, "vcardArray", 1) or []:
            if isinstance(v, list) and len(v) > 3 and isinstance(v[3], str) and v[3].strip():
                fields.setdefault(line(v[0]), line(v[3]))
        label = {
            "registrar": "Registrar",
            "registrant": "Owner",
            "abuse": "Report abuse to",
            "administrative": "Contact",
            "technical": "Technical contact",
        }.get(next(iter(roles), ""), "Contact")
        name = fields.get("fn") or fields.get("org")
        if name:
            out.append(
                Fact(label, name, look="name" if label == "Owner" else "", target=name if label == "Owner" else "")
            )
        if fields.get("email"):
            out.append(Fact(label, fields["email"], look="email", target=fields["email"]))
        if depth < 2:
            _contacts(e.get("entities"), out, depth + 1)


# as in .co.uk
SECOND = {"ac", "co", "com", "edu", "go", "gob", "gov", "gouv", "info", "ltd", "me", "mil", "ne", "net", "nom", "or",
          "org", "plc", "sch"}


def _registered(t: str) -> list[str]:
    """The name itself, then without its first part, down to two parts: sub.shop.example.com → example.com."""
    parts = t.split(".")
    return [".".join(parts[i:]) for i in range(len(parts) - 1)]


def _own(t: str) -> str:
    """The name somebody registered: www.shop.example.co.uk → example.co.uk."""
    parts = t.split(".")
    two = len(parts) > 2 and len(parts[-1]) == 2 and parts[-2] in SECOND
    return ".".join(parts[-3 if two else -2 :])


@source(
    "rdap",
    "Domain register (RDAP)",
    "data.iana.org",
    "domain",
    "When the name was registered, until when, and where",
    "The name, to the register of its ending",
    view="https://lookup.icann.org/en/lookup?name={}",
)
def rdap(ask: Ask, t: str) -> list[Fact]:
    boot = ask.json("https://data.iana.org/rdap/dns.json", missing=())
    end = t.rsplit(".", 1)[1]
    base = next((urls[0] for ends, urls in boot["services"] if end in ends), "")
    ask.replies.clear()  # the list of registers is not an answer about the name
    if not base:
        raise AskError("The register of this ending cannot be asked this way. Use the directory")
    d = None
    for name in _registered(t):
        try:
            d = ask.json(
                f"{base.rstrip('/')}/domain/{q(name)}", headers={"Accept": "application/rdap+json"}, missing=(400, 404)
            )
            break
        except Nothing:
            continue
    if d is None:
        raise Nothing
    out = []
    if line(d["ldhName"]).lower() != t:
        out.append(Fact("Registered name", line(d["ldhName"]).lower()))
    names = {
        "registration": "Registered",
        "expiration": "Runs until",
        "last changed": "Last changed",
        "transfer": "Moved",
    }
    for e in d.get("events") or []:
        if (label := names.get(line(dig(e, "eventAction")))) and day(dig(e, "eventDate")):
            out.append(Fact(label, day(e["eventDate"])))
    _contacts(d.get("entities"), out)
    for n in (d.get("nameservers") or [])[:6]:
        out.append(Fact("Name server", line(dig(n, "ldhName")).lower()))
    if d.get("status"):
        out.append(Fact("Status", ", ".join(map(line, d["status"]))[:300]))
    return need(out)


PROOFS = (
    ("google-site-verification", "Google"),
    ("facebook-domain-verification", "Facebook / Meta"),
    ("ms=", "Microsoft 365"),
    ("apple-domain-verification", "Apple"),
    ("atlassian-domain-verification", "Atlassian"),
    ("adobe-idp-site-verification", "Adobe"),
    ("docusign", "DocuSign"),
    ("stripe-verification", "Stripe"),
    ("zoom", "Zoom"),
    ("slack-domain-verification", "Slack"),
    ("openai-domain-verification", "OpenAI"),
    ("anthropic-domain-verification", "Anthropic"),
    ("globalsign", "GlobalSign"),
    ("dropbox-domain-verification", "Dropbox"),
    ("webexdomainverification", "Webex"),
    ("hubspot", "HubSpot"),
    ("cisco-ci-domain-verification", "Cisco"),
    ("yandex-verification", "Yandex"),
    ("canva-site-verification", "Canva"),
    ("notion-domain-verification", "Notion"),
    ("github-verification", "GitHub"),
    ("miro-verification", "Miro"),
    ("tiktok-developers-site-verification", "TikTok"),
    ("have-i-been-pwned-verification", "Have I Been Pwned"),
    ("protonmail-verification", "Proton"),
    ("mongodb-site-verification", "MongoDB"),
    ("twilio-domain-verification", "Twilio"),
)
SENDERS = (
    ("spf.protection.outlook.com", "Microsoft 365"),
    ("_spf.google.com", "Google"),
    ("sendgrid.net", "SendGrid"),
    ("mailgun.org", "Mailgun"),
    ("servers.mcsv.net", "Mailchimp"),
    ("amazonses.com", "Amazon"),
    ("salesforce.com", "Salesforce"),
    ("zendesk.com", "Zendesk"),
    ("hubspotemail.net", "HubSpot"),
    ("mktomail.com", "Marketo"),
    ("spf.mandrillapp.com", "Mailchimp"),
    ("freshdesk", "Freshdesk"),
    ("zoho", "Zoho"),
    ("spf.mtasv.net", "Postmark"),
)


@source("dns", "DNS", "cloudflare-dns.com", "domain", "Servers, mail and the services the owner uses", "The name")
def dns(ask: Ask, t: str) -> list[Fact]:
    out = []
    for kind in ("A", "AAAA"):
        out += [Fact("Server address", ip, look="ip", target=ip) for ip in ask.dns(t, kind)[:8]]
    out += [Fact("Points to", c.rstrip(".")) for c in ask.dns(t, "CNAME")[:4]]
    texts = [_txt(x) for x in ask.dns(t, "TXT")]
    ns = [x.rstrip(".").lower() for x in ask.dns(t, "NS")]
    if not (out or texts or ns):
        raise Nothing
    out += [Fact("Name server", x) for x in ns[:6]]
    used = {name for x in texts for key, name in PROOFS if x.lower().startswith(key) or f"{key}=" in x.lower()}
    used |= {name for x in texts if x.lower().startswith("v=spf1") for key, name in SENDERS if key in x.lower()}
    if used:
        out.append(Fact("Services the owner uses", ", ".join(sorted(used))))
    return out + _mail_setup(ask, t) + [Fact("Text record", line(x)) for x in texts[:25]]


@source(
    "certs",
    "Certificates",
    "api.certspotter.com",
    "domain",
    "Parts of the website, from its public certificates",
    "The name",
    view="https://crt.sh/?q={}",
)
def certs(ask: Ask, t: str) -> list[Fact]:
    names: dict[str, str] = {}
    try:
        for c in _rows(
            ask.json(
                f"https://api.certspotter.com/v1/issuances?domain={q(t)}&include_subdomains=true"
                "&expand=dns_names&expand=issuer"
            )
        ):
            for n in c["dns_names"]:
                names[line(n).lower()] = max(names.get(line(n).lower(), ""), day(c.get("not_before")))
    except AskError:
        for c in _rows(ask.json(f"https://crt.sh/?q={q(t)}&output=json&exclude=expired", timeout=40)):
            for n in str(c["name_value"]).split():
                names[n.lower()] = max(names.get(n.lower(), ""), day(c.get("not_before")))
    mine = sorted((n for n in names if n == t or n.endswith("." + t)), key=lambda n: (n.count("."), n))
    more = len(mine) - 150
    out = [
        Fact(
            "Part of the website",
            n + (f", {names[n]}" if names[n] else ""),
            look="" if n.startswith("*") or n == t else "domain",
            target="" if n.startswith("*") or n == t else n,
        )
        for n in mine[:150]
    ]
    if more > 0:
        out.append(Fact("Note", say=f"And {more} more"))
    return need(out)


def _copies(ask: Ask, t: str) -> list[Fact]:
    out = []
    for when, label in (("19960101", "First copy"), ("", "Last copy")):
        d = ask.json(f"https://archive.org/wayback/available?url={q(t)}" + (f"&timestamp={when}" if when else ""))
        c = dig(d, "archived_snapshots", "closest")
        if "archived_snapshots" not in d:
            raise AskError("The answer could not be read")
        if c and dig(c, "available"):
            s = line(c["timestamp"])
            out.append(
                Fact(
                    label,
                    f"{s[:4]}-{s[4:6]}-{s[6:8]} {s[8:10]}:{s[10:12]} UTC",
                    url=web(c["url"]).replace("http://web.archive.org", "https://web.archive.org"),
                )
            )
    return need(out)


@source(
    "archive",
    "Internet Archive",
    "archive.org",
    "domain link",
    "First and last saved copy, also of pages that are gone",
    "The address",
    view="https://web.archive.org/web/*/{}",
)
def archive(ask: Ask, t: str) -> list[Fact]:
    return _copies(ask, t)


@source(
    "urlscan",
    "urlscan.io",
    "urlscan.io",
    "domain ip",
    "Earlier visits of a test browser: title, server, country",
    "The name or address. Nothing new is scanned",
    view="https://urlscan.io/search/#{}",
)
def urlscan(ask: Ask, t: str) -> list[Fact]:
    ip = bool(detect._ip(t))
    d = ask.json(
        f"https://urlscan.io/api/v1/search/?q={q(('page.ip:"' + t + '"') if ip else 'page.domain:' + t)}&size=50"
    )
    out, seen = [], set()
    for r in _rows(d["results"]):
        p = r.get("page") or {}
        host = line(p.get("domain")).lower()
        if not ip and host != t and not host.endswith("." + t):
            continue
        key = (host, line(p.get("title")), line(p.get("ip")))
        if key in seen:
            continue
        seen.add(key)
        text = f"{day(dig(r, 'task', 'time'))} {host}" + (f": {line(p.get('title'), 120)}" if p.get("title") else "")
        out.append(
            Fact(
                "Seen",
                text,
                url=f"https://urlscan.io/result/{q(line(r.get('_id')))}/",
                look="domain" if ip else "",
                target=host if ip else "",
            )
        )
        if not ip and p.get("ip") and all(f.target != p["ip"] for f in out):
            out.append(Fact("Server address", line(p["ip"]), look="ip", target=line(p["ip"])))
    return need(out[:40])


MAIL_IN = re.compile(r"[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24}", re.I)
PAGES = re.compile(
    r"(?:contact|about|impressum|imprint|kontakt|legal|team|privacy|support|ueber|à-propos|a-propos|اتصل|تواصل)", re.I
)
IDS = (
    ("Google Analytics", r"\bUA-\d{4,10}-\d{1,3}\b"),
    ("Google Analytics", r"[\"'=](G-[A-Z0-9]{8,12})\b"),
    ("Google Tag Manager", r"\bGTM-[A-Z0-9]{5,9}\b"),
    ("Google AdSense", r"\b(?:ca-)?pub-\d{16}\b"),
    ("Meta Pixel", r"fbq\(\s*[\"']init[\"']\s*,\s*[\"'](\d{10,18})"),
    ("Yandex Metrica", r"\bym\(\s*(\d{6,10})"),
    ("Hotjar", r"hjid\s*:\s*(\d{5,9})"),
)
SOCIAL = re.compile(
    r"^https?://(?:[\w-]+\.)?(facebook|instagram|twitter|x|linkedin|youtube|tiktok|t|github|telegram|whatsapp|wa|threads|"
    r"pinterest|snapchat|vk|discord|bsky|medium|reddit)\.(?:com|me|net|org|gg|app)/",
    re.I,
)


def _mails(html: str, t: str) -> set[str]:
    plain = re.sub(
        r"\s*[\[(]\s*(?:at|ät)\s*[\])]\s*",
        "@",
        re.sub(r"\s*[\[(]\s*(?:dot|punkt)\s*[\])]\s*", ".", unescape(html), flags=re.I),
        flags=re.I,
    )
    found = {m.lower().strip(".") for m in MAIL_IN.findall(plain)}
    for code in re.findall(
        r"(?:data-cfemail=[\"']|email-protection#)([0-9a-f]{8,300})", html
    ):  # Cloudflare hides addresses this way
        raw = bytes.fromhex(code[: len(code) // 2 * 2])
        got = bytes(b ^ raw[0] for b in raw[1:]).decode("utf-8", "replace").lower()
        if MAIL_IN.fullmatch(got):
            found.add(got)
    junk = (
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".svg",
        ".webp",
        ".css",
        ".js",
        "example.com",
        "domain.com",
        "sentry.io",
        "wixpress.com",
    )
    return {m for m in found if not m.endswith(junk)}


@source(
    "site",
    "The website itself",
    "",
    "domain",
    "Email addresses, phone numbers, accounts and tracking numbers on its pages",
    "A normal visit to a few pages. The owner can see it, with your internet address",
    touches=True,
    view="https://{}",
)
def site(ask: Ask, t: str) -> list[Fact]:
    import phonenumbers

    how: dict[str, Any] = {"public_only": True, "cut": True, "limit": 3 << 20, "timeout": 15}
    try:
        first = ask.get(f"https://{t}/", **how)
    except Nothing:
        raise AskError("The website answered with error 404") from None
    except AskError as exc:
        if "home network" in str(exc):
            raise
        first = ask.get(f"http://{t}/", **how)
    html = first.text()
    out = []
    if m := re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S):
        out.append(Fact("Title", line(unescape(m[1]), 200), url=web(first.url)))
    if m := re.search(r"<meta[^>]+name=[\"']description[\"'][^>]*content=[\"']([^\"']{3,600})", html, re.I):
        out.append(Fact("About", line(unescape(m[1]))))
    end = detect.host_of(first.url)
    if end and end.removeprefix("www.") != t.removeprefix("www."):
        out.append(Fact("Sends visitors on to", end, look="domain", target=end))
    if m := re.search(r"<meta[^>]+name=[\"']generator[\"'][^>]*content=[\"']([^\"']{2,120})", html, re.I):
        out.append(Fact("Made with", line(unescape(m[1]))))
    for h in ("server", "x-powered-by"):
        if first.headers.get(h):
            out.append(Fact("Server program", line(first.headers[h], 120)))
    links = [join(first.url, unescape(x).strip()) for x in re.findall(r"href\s*=\s*[\"']([^\"'#]{1,1500})", html, re.I)]
    inner = list(
        dict.fromkeys(
            u
            for u in links
            if detect.host_of(u) == end and PAGES.search(urlsplit(u).path) and urlsplit(u).scheme in ("http", "https")
        )
    )[:5]
    pages = [(first.url, html)]

    def more(u: str) -> tuple[str, str] | None:
        try:
            r = ask.get(u, missing=(403, 404, 410), **how)
        except (Nothing, AskError):
            return None  # a page less, and the first one was read
        return (u, r.text()) if "text" in r.headers.get("content-type", "text") else None

    with ThreadPoolExecutor(3) as pool:
        pages += [x for x in pool.map(more, [*inner, f"https://{t}/.well-known/security.txt"]) if x]
    ask.stop()
    mails: dict[str, str] = {}
    calls: dict[str, str] = {}
    people: dict[str, str] = {}
    marks: dict[tuple[str, str], None] = {}
    for u, text in pages:
        for a in _mails(text, t):
            mails.setdefault(a, u)
        for x in re.findall(r"href\s*=\s*[\"']tel:([^\"']{5,40})", text, re.I):
            try:
                n = phonenumbers.parse(unescape(x).replace("%20", " "), None)
                if phonenumbers.is_valid_number(n):
                    calls.setdefault(phonenumbers.format_number(n, phonenumbers.PhoneNumberFormat.E164), u)
            except phonenumbers.NumberParseException:
                continue
        for x in re.findall(r"href\s*=\s*[\"']([^\"']{8,500})", text, re.I):
            x = unescape(x)
            if (
                SOCIAL.match(x)
                and len(urlsplit(x).path.strip("/").split("/")) <= 2
                and not re.search(r"/(?:share|sharer|intent|dialog|plugins)\b", x)
            ):
                people.setdefault(x.split("?")[0].rstrip("/"), u)
        for name, rule in IDS:
            for m in re.finditer(rule, text):
                marks[(name, m[1] if m.groups() else m[0])] = None
    out += [Fact("Email address", a, url=web(u), look="email", target=a) for a, u in sorted(mails.items())[:MANY]]
    out += [Fact("Phone number", a, url=web(u), look="phone", target=a) for a, u in list(calls.items())[:20]]
    out += [Fact("Account", a, url=web(a)) for a in list(people)[:25]]
    out += [
        Fact("Tracking number", f"{n}: {v}", say="The same number on two websites means one owner or one agency")
        for n, v in list(marks)[:12]
    ]
    return need(out)


@source(
    "site_leaks",
    "Have I Been Pwned",
    "haveibeenpwned.com",
    "domain",
    "Known data leaks of this website itself",
    "The name",
    view="https://haveibeenpwned.com/Breaches",
)
def site_leaks(ask: Ask, t: str) -> list[Fact]:
    rows = []
    for name in _registered(t)[-2:]:
        rows += _rows(ask.json(f"https://haveibeenpwned.com/api/v3/breaches?Domain={q(name)}"))
    return need(
        [
            Fact(
                "Data leak",
                f"{day(b['BreachDate'])} {line(b['Title'])}: {int(b['PwnCount']):,} accounts, "
                f"{', '.join(map(str, b.get('DataClasses') or []))}"[:400],
                warn=True,
            )
            for b in rows
        ]
    )


_NEAR = {
    "o": "0",
    "0": "o",
    "l": "1i",
    "i": "1l",
    "1": "li",
    "e": "3",
    "a": "4",
    "s": "5z",
    "m": "nr",
    "n": "m",
    "u": "v",
    "v": "u",
    "w": "v",
    "g": "q",
    "c": "k",
    "k": "c",
    "b": "d",
    "t": "r",
    "y": "i",
}


def lookalikes(t: str) -> list[str]:
    name, _, end = t.partition(".")
    out = [
        f"{name}.{e}"
        for e in ("com", "net", "org", "co", "io", "app", "info", "online", "site", "shop", "xyz")
        if e != end
    ]
    out += [f"{name[:i]}{c}{name[i + 1 :]}.{end}" for i, x in enumerate(name) for c in _NEAR.get(x, "")]
    out += [f"{name[:i]}{name[i + 1 :]}.{end}" for i in range(len(name)) if len(name) > 3]
    out += [f"{name[:i]}{name[i + 1]}{name[i]}{name[i + 2 :]}.{end}" for i in range(len(name) - 1)]
    out += [f"{name[:i]}{name[i]}{name[i:]}.{end}" for i in range(len(name))]
    out += [f"{name}{x}.{end}" for x in ("-login", "-support", "-secure", "-shop", "s")]
    return [x for x in dict.fromkeys(out) if x != t and detect.DOMAIN.fullmatch(x)][:120]


def _try_dns(ask: Ask, name: str) -> list[str] | None:
    try:
        return ask.dns(name, "NS")
    except AskError:
        return None  # a broken server of one name is no reason to drop the others


@source(
    "lookalikes",
    "Look-alike names",
    "cloudflare-dns.com",
    "domain",
    "Registered names that are easily mistaken for this one",
    "Up to 120 similar names",
    on=False,
)
def similar(ask: Ask, t: str) -> list[Fact]:
    base = _own(t)
    with ThreadPoolExecutor(12) as pool:
        names = lookalikes(base)
        found = list(pool.map(lambda n: _try_dns(ask, n), names))
    if sum(x is None for x in found) > len(names) / 4:
        raise AskError("Too many of the names got no answer")
    return need(
        [
            Fact("Exists", n, look="domain", target=n, say="A similar name is no proof of anything bad")
            for n, ns in zip(names, found, strict=True)
            if ns
        ]
    )


# ---------------------------------------------------------------- internet addresses


@source(
    "rdap_ip",
    "Address register (RDAP)",
    "rdap.org",
    "ip",
    "Who the address was given to, and whom to report abuse to",
    "The address",
    view="https://search.arin.net/rdap/?query={}",
)
def rdap_ip(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://rdap.org/ip/{quote(t, safe=':')}", headers={"Accept": "application/rdap+json"})
    out = [Fact("Network", f"{line(d.get('name'))} {line(d['startAddress'])} – {line(d['endAddress'])}".strip())]
    if len(line(d.get("country"))) == 2:
        out.append(
            Fact(
                "Country",
                country=line(d["country"]).upper(),
                say="Where the network is registered, not where the device is",
            )
        )
    _contacts(d.get("entities"), out)
    return out


@source("ipwho", "ipwho.is", "ipwho.is", "ip", "Rough place and provider", "The address", view="https://ipwho.is/{}")
def ipwho(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://ipwho.is/{q(t)}")
    if not d["success"]:
        raise Nothing
    out = [
        Fact(
            "Rough place",
            ", ".join(x for x in (line(d.get("city")), line(d.get("region")), line(d.get("country"))) if x),
            lat=float(d["latitude"]),
            lon=float(d["longitude"]),
            say="Often wrong by a city or more. It is never an address",
        )
    ]
    for k, label in (("isp", "Provider"), ("org", "Used by"), ("domain", "Website")):
        if v := line(dig(d, "connection", k)):
            out.append(
                Fact(
                    label,
                    v,
                    look="domain" if k == "domain" and detect._domain(v) else "",
                    target=v if k == "domain" else "",
                )
            )
    if v := line(dig(d, "timezone", "id")):
        out.append(Fact("Time zone", v))
    return out


@source(
    "internetdb",
    "Shodan InternetDB",
    "internetdb.shodan.io",
    "ip",
    "Open doors, names and known weaknesses, scanned earlier",
    "The address",
    view="https://www.shodan.io/host/{}",
    licence="Free for non-commercial use",
)
def internetdb(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://internetdb.shodan.io/{q(t)}")
    out = [Fact("Open ports", ", ".join(map(str, d["ports"])))] if d["ports"] else []
    out += [Fact("Name", line(h), look="domain", target=line(h)) for h in d.get("hostnames", [])[:20]]
    out += [Fact("Mark", line(x)) for x in d.get("tags", [])[:10]]
    out += [Fact("Program", line(x)) for x in d.get("cpes", [])[:15]]
    out += [
        Fact(
            "Possible weakness",
            line(x),
            look="cve",
            target=line(x),
            warn=True,
            say="Guessed from the version, so it may be fixed already",
        )
        for x in d.get("vulns", [])[:30]
    ]
    return need(out)


@source("ptr", "Name of the address", "cloudflare-dns.com", "ip", "The name its owner gave it", "The address")
def ptr(ask: Ask, t: str) -> list[Fact]:
    return need(
        [
            Fact("Name", x.rstrip("."), look="domain", target=x.rstrip("."))
            for x in ask.dns(ipaddress.ip_address(t).reverse_pointer, "PTR")[:10]
        ]
    )


@source(
    "ripe",
    "RIPEstat",
    "stat.ripe.net",
    "ip",
    "The network it belongs to right now",
    "The address",
    view="https://stat.ripe.net/{}",
)
def ripe(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://stat.ripe.net/data/prefix-overview/data.json?resource={q(t)}&sourceapp=trace")["data"]
    if not d["announced"]:
        return [Fact("Status", say="Not in use on the internet right now", warn=True)]
    return [
        Fact("Network now", f"{line(d['resource'])}"),
        *[Fact("Run by", f"AS{a['asn']} {line(a['holder'])}") for a in d["asns"]],
    ]


# ---------------------------------------------------------------- people and companies


@source(
    "gleif",
    "Company register (GLEIF)",
    "api.gleif.org",
    "name",
    "Companies with a legal number: address, country, register",
    "The name",
    view="https://search.gleif.org/#/search/simpleSearch={}",
    licence="CC0",
)
def gleif(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(
        f"https://api.gleif.org/api/v1/lei-records?filter%5Bentity.legalName%5D={q(t)}&page%5Bsize%5D=8",
        headers={"Accept": "application/vnd.api+json"},
    )
    out = []
    for r in _rows(d["data"]):
        e = r["attributes"]["entity"]
        a = e.get("legalAddress") or {}
        where = ", ".join(
            line(x) for x in [*(a.get("addressLines") or []), a.get("postalCode"), a.get("city"), a.get("country")] if x
        )
        out.append(
            Fact(
                "Company",
                f"{line(e['legalName']['name'])}: {where}",
                url=f"https://search.gleif.org/#/record/{q(line(r['id']))}",
            )
        )
        if line(e.get("registeredAs")):
            out.append(Fact("Register number", f"{line(e['registeredAs'])} ({line(e['legalName']['name'])})"))
    return need(out)


def _sparql(ask: Ask, text: str) -> list[dict[str, str]]:
    d = ask.json(
        f"https://query.wikidata.org/sparql?format=json&query={q(text)}",
        headers={"Accept": "application/sparql-results+json"},
        timeout=30,
    )
    return [{k: line(dig(v, "value"), 600) for k, v in r.items()} for r in _rows(d["results"]["bindings"])]


@source(
    "wikidata",
    "Wikidata",
    "www.wikidata.org",
    "name",
    "Known people, companies and places with that name",
    "The name",
    view="https://www.wikidata.org/w/index.php?search={}",
    licence="CC0",
)
def wikidata(ask: Ask, t: str) -> list[Fact]:
    lang = "ar" if re.search("[\u0600-\u06ff]", t) else "en"
    d = ask.json(
        f"https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language={lang}&uselang={lang}&limit=8&search={q(t)}"
    )
    return need(
        [
            Fact(
                "Known as",
                f"{line(x.get('label') or x['id'])}: {line(x.get('description'))}".rstrip(": "),
                url=f"https://www.wikidata.org/wiki/{q(line(x['id']))}",
            )
            for x in _rows(d["search"])
        ]
    )


@source(
    "orcid",
    "ORCID",
    "pub.orcid.org",
    "name",
    "Researchers with that name and where they work",
    "The name",
    view="https://orcid.org/orcid-search/search?searchQuery={}",
)
def orcid(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(
        f"https://pub.orcid.org/v3.0/expanded-search/?q={q(chr(34) + t.replace(chr(34), '') + chr(34))}&rows=8"
    )
    if not d["num-found"]:
        raise Nothing
    out = []
    for r in _rows(d["expanded-result"]):
        name = line(r.get("credit-name")) or f"{line(r.get('given-names'))} {line(r.get('family-names'))}".strip()
        places = " ".join(map(line, r.get("institution-name") or []))
        said = f"{name} {line(r.get('given-names'))} {line(r.get('family-names'))} {places}"
        if not all(w in said.casefold() for w in t.casefold().split()):
            continue  # the words stood somewhere else in the record
        at = ", ".join(map(line, (r.get("institution-name") or [])[:3]))
        out.append(
            Fact("Researcher", name + (f": {at}" if at else ""), url=f"https://orcid.org/{q(line(r['orcid-id']))}")
        )
        out += [Fact("Email address", line(m), look="email", target=line(m)) for m in (r.get("email") or [])[:3]]
    return need(out)


@source(
    "vies",
    "EU VAT check (VIES)",
    "ec.europa.eu",
    "vat",
    "Whether the number is valid, and the company behind it",
    "The number",
    view="https://ec.europa.eu/taxation_customs/vies/#/vat-validation",
)
def vies(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://ec.europa.eu/taxation_customs/vies/rest-api/ms/{t[:2]}/vat/{q(t[2:])}")
    if d.get("userError") not in (None, "VALID", "INVALID"):
        raise AskError("The register of this country does not answer right now")
    if not d["isValid"]:
        return [Fact("Status", say="Not valid. It was never given out, or it was closed", warn=True)]
    out = [Fact("Status", say="Valid")]
    for k, label in (("name", "Company"), ("address", "Address")):
        v = line(d.get(k))
        if v and v != "---":
            out.append(Fact(label, v, look="name" if k == "name" else "", target=v if k == "name" else ""))
    return out


# ---------------------------------------------------------------- aircraft and ships


@source(
    "adsb",
    "adsb.lol",
    "api.adsb.lol",
    "aircraft",
    "Where it is now, if it is in the air",
    "The registration or address",
    view="https://adsb.lol/",
    licence="ODbL",
)
def adsb(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://api.adsb.lol/v2/{'hex' if offline.is_hex(t) else 'reg'}/{q(t)}")
    out = []
    for a in _rows(d["ac"])[:3]:
        if a.get("lat") is not None:
            out.append(
                Fact(
                    "Position",
                    f"{float(a['lat']):.4f}, {float(a['lon']):.4f}",
                    lat=float(a["lat"]),
                    lon=float(a["lon"]),
                    say=f"Heard {round(float(a.get('seen_pos') or 0))} seconds ago",
                )
            )
        for k, label in (
            ("flight", "Flight"),
            ("r", "Registration"),
            ("t", "Type"),
            ("desc", "Aircraft"),
            ("ownOp", "Owner"),
            ("squawk", "Code it sends"),
        ):
            if line(a.get(k)):
                out.append(Fact(label, line(a[k])))
        if isinstance(a.get("alt_baro"), (int, float)):
            out.append(Fact("Height", f"{a['alt_baro']:,.0f} ft, {a['alt_baro'] * 0.3048:,.0f} m"))
        if isinstance(a.get("gs"), (int, float)):
            out.append(Fact("Speed", f"{a['gs']:.0f} kn, {a['gs'] * 1.852:.0f} km/h"))
    return need(out)


@source(
    "hexdb",
    "hexdb.io",
    "hexdb.io",
    "aircraft",
    "Type and owner",
    "The registration or address",
    view="https://hexdb.io/",
)
def hexdb(ask: Ask, t: str) -> list[Fact]:
    code = t
    if not offline.is_hex(t):
        code = ask.get(f"https://hexdb.io/reg-hex?reg={q(t)}", missing=(404,)).text().strip().upper()
        if code == "N/A":
            raise Nothing
        if not offline.is_hex(code):
            raise AskError("The answer could not be read")
    d = ask.json(f"https://hexdb.io/api/v1/aircraft/{code}")
    if str(d.get("status")) == "404":
        raise Nothing
    out = [
        Fact(
            "Address of the radio",
            line(d.get("ModeS")) or code,
            look="" if offline.is_hex(t) else "aircraft",
            target="" if offline.is_hex(t) else code,
        )
    ]
    for k, label in (
        ("Registration", "Registration"),
        ("Manufacturer", "Maker"),
        ("Type", "Type"),
        ("RegisteredOwners", "Owner"),
    ):
        if line(d.get(k)):
            out.append(Fact(label, line(d[k])))
    return need(out[1:]) and out


_SHIPS = ("https://meri.digitraffic.fi/api/ais/v1/vessels", "https://meri.digitraffic.fi/api/ais/v1/locations")


@source(
    "digitraffic",
    "Digitraffic",
    "meri.digitraffic.fi",
    "ship",
    "Name, destination and position in the Baltic Sea",
    "Nothing. The list of all ships there is downloaded",
    view="https://www.marinetraffic.com/en/ais/index/search/all/keyword:{}",
    licence="CC BY 4.0, Fintraffic",
)
def digitraffic(ask: Ask, t: str) -> list[Fact]:
    import datetime as dt

    ships = [v for v in _rows(ask.json(_SHIPS[0], missing=())) if str(v.get("imo" if len(t) == 7 else "mmsi")) == t]
    if not ships:
        raise Nothing
    v = ships[0]
    out = [Fact("Ship", line(v["name"]))]
    for k, label in (
        ("imo", "IMO number"),
        ("mmsi", "MMSI"),
        ("callSign", "Call sign"),
        ("destination", "Destination"),
    ):
        if line(v.get(k)) not in ("", "0", t):
            out.append(
                Fact(
                    label,
                    line(v[k]),
                    look="ship" if k in ("imo", "mmsi") else "",
                    target=line(v[k]) if k in ("imo", "mmsi") else "",
                )
            )
    try:
        spots = _rows(ask.json(f"{_SHIPS[1]}?mmsi={v['mmsi']}", missing=(404,))["features"])
    except Nothing:
        spots = []  # on the list, and not heard lately
    for f in spots[:1]:
        lon, lat = f["geometry"]["coordinates"][:2]
        p = f["properties"]
        when = dt.datetime.fromtimestamp(p["timestampExternal"] / 1000, dt.UTC).strftime("%Y-%m-%d %H:%M UTC")
        out.append(Fact("Position", f"{lat:.4f}, {lon:.4f}, {when}", lat=lat, lon=lon))
        out.append(Fact("Speed", f"{float(p.get('sog') or 0):.1f} kn"))
    return out


@source(
    "wikidata_ship",
    "Wikidata",
    "query.wikidata.org",
    "ship",
    "Name, year and pictures of known ships",
    "The number",
    licence="CC0",
)
def wikidata_ship(ask: Ask, t: str) -> list[Fact]:
    prop = "P458" if len(t) == 7 else "P587"
    rows = _sparql(
        ask,
        f'SELECT ?s ?sLabel ?sDescription ?call ?built ?pic WHERE {{ ?s wdt:{prop} "{t}". '
        'OPTIONAL {?s wdt:P2317 ?call} OPTIONAL {?s wdt:P729 ?built} OPTIONAL {?s wdt:P18 ?pic} '
        'SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } LIMIT 5',
    )
    out = []
    for r in rows:
        out.append(
            Fact(
                "Ship",
                f"{r.get('sLabel', '')}: {r.get('sDescription', '')}".rstrip(": "),
                url=web(r.get("s")).replace("http://", "https://", 1),
            )
        )
        if r.get("call"):
            out.append(Fact("Call sign", r["call"]))
        if r.get("built"):
            out.append(Fact("In service since", r["built"][:4] if r["built"][4:10] == "-01-01" else r["built"][:10]))
        if web(r.get("pic")):
            out.append(
                Fact(
                    "Picture",
                    unquote(web(r["pic"]).rsplit("/", 1)[-1]),
                    url=web(r["pic"]).replace("http://", "https://", 1),
                )
            )
    seen: set[tuple[str, str]] = set()
    return need([f for f in out if (f.label, f.text) not in seen and not seen.add((f.label, f.text))])  # type: ignore[func-returns-value]


# ---------------------------------------------------------------- numbers of things


@source(
    "nhtsa",
    "NHTSA",
    "vpic.nhtsa.dot.gov",
    "vin",
    "Make, model, year and factory",
    "The VIN",
    view="https://vpic.nhtsa.dot.gov/decoder/Decoder?VIN={}",
    licence="Public domain",
)
def nhtsa(ask: Ask, t: str) -> list[Fact]:
    r = _rows(ask.json(f"https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/{q(t)}?format=json")["Results"])[0]
    out = [
        Fact(label, line(r[k]))
        for k, label in (
            ("Make", "Make"),
            ("Model", "Model"),
            ("ModelYear", "Model year"),
            ("Manufacturer", "Maker"),
            ("VehicleType", "Kind"),
            ("BodyClass", "Body"),
            ("Trim", "Version"),
            ("FuelTypePrimary", "Fuel"),
            ("EngineCylinders", "Cylinders"),
            ("DisplacementL", "Engine size in litres"),
        )
        if line(r.get(k)) not in ("", "Not Applicable")
    ]
    plant = ", ".join(line(r.get(k)) for k in ("PlantCity", "PlantState", "PlantCountry") if line(r.get(k)))
    return need(out + ([Fact("Factory", plant)] if plant else []))


def _amount(units: Any, per: float, coin: str) -> str:
    return f"{float(units) / per:,.8f}".rstrip("0").rstrip(".") + f" {coin}"


@source(
    "mempool",
    "mempool.space",
    "mempool.space",
    "wallet",
    "Balance and number of payments (Bitcoin)",
    "The address",
    view="https://mempool.space/address/{}",
)
def mempool(ask: Ask, t: str) -> list[Fact]:
    s = ask.json(f"https://mempool.space/api/address/{q(t)}")["chain_stats"]
    if not s["tx_count"]:
        raise Nothing
    out = [
        Fact("Balance", _amount(s["funded_txo_sum"] - s["spent_txo_sum"], 1e8, "BTC")),
        Fact("Received in all", _amount(s["funded_txo_sum"], 1e8, "BTC")),
        Fact("Payments", f"{s['tx_count']:,}"),
    ]
    last = _rows(ask.json(f"https://mempool.space/api/address/{q(t)}/txs"))
    for x in last[:5]:
        when = dig(x, "status", "block_time")
        out.append(
            Fact(
                "Last payment" if x is last[0] else "Earlier payment",
                (offline._time(when * 1000) if when else "?") + f" {line(x['txid'])[:16]}…",
                url=f"https://mempool.space/tx/{q(line(x['txid']))}",
            )
        )
    return out


@source(
    "ethplorer",
    "Ethplorer",
    "api.ethplorer.io",
    "wallet",
    "Balance and tokens (Ethereum)",
    "The address",
    view="https://etherscan.io/address/{}",
)
def ethplorer(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://api.ethplorer.io/getAddressInfo/{q(t)}?apiKey=freekey")
    out = [Fact("Balance", _amount(d["ETH"]["balance"], 1, "ETH"))]
    for x in (d.get("tokens") or [])[:15]:
        i = x.get("tokenInfo") or {}
        per = 10 ** int(i.get("decimals") or 0)
        if line(i.get("symbol")):
            out.append(
                Fact(
                    "Token",
                    f"{float(x['balance']) / per:,.4f} {line(i['symbol'], 30)}",
                    say="Anybody can send a worthless token here",
                )
            )
    if d.get("countTxs"):
        out.append(Fact("Payments", f"{d['countTxs']:,}"))
    return out


@source(
    "blockcypher",
    "BlockCypher",
    "api.blockcypher.com",
    "wallet",
    "Balance and payments (Dogecoin, Litecoin)",
    "The address",
)
def blockcypher(ask: Ask, t: str) -> list[Fact]:
    coin = "doge" if _coin(t) == "Dogecoin" else "ltc"
    d = ask.json(f"https://api.blockcypher.com/v1/{coin}/main/addrs/{q(t)}/balance")
    if not d["n_tx"]:
        raise Nothing
    return [
        Fact("Balance", _amount(d["balance"], 1e8, coin.upper())),
        Fact("Received in all", _amount(d["total_received"], 1e8, coin.upper())),
        Fact("Payments", f"{d['n_tx']:,}"),
    ]


@source(
    "solana",
    "Solana",
    "api.mainnet-beta.solana.com",
    "wallet",
    "Balance (Solana)",
    "The address",
    view="https://solscan.io/account/{}",
)
def solana(ask: Ask, t: str) -> list[Fact]:
    d = ask.post(
        "https://api.mainnet-beta.solana.com",
        {"jsonrpc": "2.0", "id": 1, "method": "getBalance", "params": [t]},
        missing=(),
    )
    return [Fact("Balance", _amount(d["result"]["value"], 1e9, "SOL"))]


def _coin(t: str) -> str:
    return (detect.wallet(t) or ("", ""))[0]


COINS = {
    "mempool": ("Bitcoin",),
    "ethplorer": ("Ethereum",),
    "blockcypher": ("Dogecoin", "Litecoin"),
    "solana": ("Solana",),
}


@source(
    "hashlookup",
    "CIRCL hashlookup",
    "hashlookup.circl.lu",
    "hash",
    "Whether the file belongs to known software",
    "The hash",
    view="https://www.virustotal.com/gui/search/{}",
)
def hashlookup(ask: Ask, t: str) -> list[Fact]:
    kind = {32: "md5", 40: "sha1", 64: "sha256"}.get(len(t))
    if not kind:
        raise AskError("This source knows MD5, SHA-1 and SHA-256 only")
    d = ask.json(f"https://hashlookup.circl.lu/lookup/{kind}/{t}", missing=(400, 404))
    if not any(k.startswith("hashlookup:") or k in ("MD5", "SHA-1", "FileName") for k in d):
        raise AskError("The answer could not be read")
    out = [
        Fact(label, line(d[k]))
        for k, label in (
            ("FileName", "File"),
            ("FileSize", "Size in bytes"),
            ("PackageName", "Package"),
            ("source", "Found in"),
            ("db", "List"),
            ("hashlookup:trust", "Trust out of 100"),
        )
        if line(d.get(k))
    ]
    if d.get("KnownMalicious"):
        out.insert(0, Fact("Careful", line(d["KnownMalicious"]), say="Known as harmful", warn=True))
    return need(out)


@source(
    "maclookup",
    "maclookup.app",
    "api.maclookup.app",
    "mac",
    "The maker of the device",
    "The first half of the address",
    view="https://maclookup.app/",
)
def maclookup(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://api.maclookup.app/v2/macs/{t.replace(':', '')[:6]}")
    if not d["found"]:
        raise Nothing
    out = [Fact("Maker", line(d["company"]) or "?")]
    return out + ([Fact("Country", country=d["country"])] if len(line(d.get("country"))) == 2 else [])


@source(
    "cve",
    "CIRCL",
    "cve.circl.lu",
    "cve",
    "What the weakness is and what it affects",
    "The number",
    view="https://nvd.nist.gov/vuln/detail/{}",
)
def cve(ask: Ask, t: str) -> list[Fact]:
    d = ask.json(f"https://cve.circl.lu/api/cve/{t}")
    if not d:
        raise Nothing
    c = d["containers"]["cna"]
    out = [Fact("Published", day(dig(d, "cveMetadata", "datePublished")))]
    if line(c.get("title")):
        out.append(Fact("Title", line(c["title"])))
    out += [Fact("About", line(x.get("value"), 1500)) for x in (c.get("descriptions") or [])[:1]]
    for box in [c, *(dig(d, "containers", "adp") or [])]:
        for m in box.get("metrics") or []:
            for k, v in m.items():
                if k.startswith("cvssV") and isinstance(v, dict) and all(f.label != "How bad" for f in out):
                    out.append(
                        Fact(
                            "How bad",
                            f"{v.get('baseScore')} / 10 {line(v.get('baseSeverity'))}",
                            warn=float(v.get("baseScore") or 0) >= 7,
                        )
                    )
            if "KEV" in str(dig(m, "other", "type")).upper():
                out.append(Fact("Careful", say="Used in real attacks, as the US agency CISA confirmed", warn=True))
    out += [
        Fact("Affects", f"{line(x.get('vendor'))} {line(x.get('product'))}".strip())
        for x in (c.get("affected") or [])[:10]
    ]
    out += [Fact("Read more", web(x.get("url")), url=web(x.get("url"))) for x in (c.get("references") or [])[:8]]
    return out


# ---------------------------------------------------------------- places


def _spot(t: str) -> tuple[float, float]:
    lat, lon = (float(x) for x in t.split(","))
    return lat, lon


@source(
    "commons",
    "Wikimedia Commons",
    "commons.wikimedia.org",
    "place",
    "Free photos taken within 500 m",
    "The position",
    view="https://wikimap.toolforge.org/",
)
def commons(ask: Ask, t: str) -> list[Fact]:
    lat, lon = _spot(t)
    d = ask.json(
        "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=geosearch&ggsnamespace=6&ggsradius=500&ggslimit=24"
        f"&ggscoord={lat}%7C{lon}&prop=imageinfo%7Ccoordinates&iiprop=url%7Cextmetadata&iiurlwidth=320&colimit=24"
    )
    if "query" not in d:
        if "batchcomplete" in d:
            raise Nothing
        raise AskError("The answer could not be read")
    out = []
    for p in d["query"]["pages"].values():
        i, c = dig(p, "imageinfo", 0) or {}, dig(p, "coordinates", 0) or {}
        d_ = re.search(r"(?:19|20)\d\d(?:-\d\d-\d\d)?", line(dig(i, "extmetadata", "DateTimeOriginal", "value")))
        when = d_[0] if d_ else ""
        out.append(
            Fact(
                "Photo nearby",
                line(p["title"]).removeprefix("File:") + (f", {when}" if when else ""),
                url=web(i.get("descriptionurl")),
                lat=c.get("lat"),
                lon=c.get("lon"),
            )
        )
    return need(out)


@source(
    "panoramax",
    "Panoramax",
    "api.panoramax.xyz",
    "place",
    "Free street pictures within about 100 m",
    "The position",
    view="https://api.panoramax.xyz/",
)
def panoramax(ask: Ask, t: str) -> list[Fact]:
    lat, lon = _spot(t)
    d = ask.json(
        f"https://api.panoramax.xyz/api/search?limit=20"
        f"&bbox={lon - 0.001:.5f},{lat - 0.001:.5f},{lon + 0.001:.5f},{lat + 0.001:.5f}",
        timeout=30,
    )
    out = []
    for f in _rows(d["features"]):
        x, y = f["geometry"]["coordinates"][:2]
        out.append(
            Fact(
                "Street picture",
                line(dig(f, "properties", "datetime"))[:16].replace("T", " "),
                lat=y,
                lon=x,
                url=f"https://api.panoramax.xyz/#focus=pic&pic={q(line(f['id']))}",
            )
        )
    return need(out)


BY_ID = {s.id: s for s in SOURCES}


def for_kind(kind: str, target: str = "") -> list[Source]:
    """The sources that make sense for this target: a Bitcoin address is not sent to an Ethereum service."""
    out = [s for s in SOURCES if kind in s.kinds]
    if kind == "wallet" and target:
        out = [s for s in out if _coin(target) in COINS.get(s.id, ())]
    if kind == "ip" and target and not is_public(target):
        out = []  # an address of a home network means nothing to anybody else
    if kind == "mac" and target and int(target[:2], 16) & 3:
        out = []
    return out
