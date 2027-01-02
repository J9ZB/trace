"""The route of an email, read from its headers on this PC (SPEC §26).

Every server on the way writes its line on top, so the list is read from the bottom. Only the lines of the last
servers can be trusted: a sender can write any line below them.
"""

from __future__ import annotations

import email
import email.header
import email.utils
import re
from datetime import UTC
from email.message import Message
from typing import Any

from app.services.lookup.facts import Fact, line
from app.services.lookup.net import is_public


class MailError(ValueError):
    pass


def _plain(v: Any) -> str:
    try:
        return line(str(email.header.make_header(email.header.decode_header(str(v)))), 600)
    except (LookupError, ValueError, UnicodeError):
        return line(v, 600)


def _ips(text: str) -> list[str]:
    found = re.findall(
        r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])|(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])",
        re.sub(r"\bIPv6:", " ", text, flags=re.I),  # as mail servers write it: [IPv6:2a01:…]
        re.I,
    )
    out = []
    for x in found:
        try:
            if is_public(x):
                out.append(x)
        except ValueError:
            continue
    return list(dict.fromkeys(out))


def _address(v: Any) -> tuple[str, str]:
    name, addr = email.utils.parseaddr(str(v or ""))
    return _plain(name), addr.strip()


def _when(text: str) -> Any:
    try:
        d = email.utils.parsedate_to_datetime(text.strip())
        return d if d.tzinfo else d.replace(tzinfo=UTC)
    except (ValueError, TypeError, OverflowError):
        return None


def read(raw: str) -> dict[str, Any]:
    msg: Message = email.message_from_string(raw.lstrip("\ufeff\r\n \t")[:2_000_000])
    if not any(msg.get(h) for h in ("From", "Received", "Message-ID", "Date", "Subject")):
        raise MailError("No mail headers were found. In your mail program choose “Show original” and copy everything")
    facts: list[Fact] = []
    name, sender = _address(msg.get("From"))
    if sender:
        facts.append(Fact("From", f"{name} <{sender}>" if name else sender, look="email", target=sender))
    site = sender.rpartition("@")[2].lower()
    for h, label in (("Reply-To", "Answers go to"), ("Return-Path", "Errors go to")):
        _, other = _address(msg.get(h))
        if other and other.lower() != sender.lower():
            far = other.rpartition("@")[2].lower()
            differs = bool(site) and not (far == site or far.endswith("." + site) or site.endswith("." + far))
            facts.append(
                Fact(
                    label,
                    other,
                    look="email",
                    target=other,
                    warn=differs and h == "Reply-To",
                    say="Another website than the sender. Common in fraud, and also in newsletters" if differs else "",
                )
            )
    for h, label in (
        ("To", "To"),
        ("Subject", "Subject"),
        ("Message-ID", "Number of the message"),
        ("X-Mailer", "Program"),
        ("User-Agent", "Program"),
    ):
        if msg.get(h):
            facts.append(Fact(label, _plain(msg.get(h))))
    sent = _when(str(msg.get("Date") or ""))
    if sent:
        zone = sent.strftime("%z")
        facts.append(
            Fact(
                "Sent",
                sent.strftime("%Y-%m-%d %H:%M:%S ") + f"UTC{zone[:3]}:{zone[3:5]}",
                say="The clock and time zone of the sender's device. It can be set to anything",
            )
        )
    for h in ("X-Originating-IP", "X-Sender-IP", "X-Client-IP"):
        for ip in _ips(str(msg.get(h) or "")):
            facts.append(Fact("IP address of the sender", ip, look="ip", target=ip))
    # the topmost line is written by the server that received it; one further down can be made up by the sender
    checks = " ".join(str(x) for x in (msg.get_all("Authentication-Results") or [])[:1])
    for test, what in (("spf", "SPF"), ("dkim", "DKIM"), ("dmarc", "DMARC")):
        if m := re.search(rf"\b{test}=(\w+)", checks, re.I):
            good = m[1].lower() == "pass"
            facts.append(
                Fact(
                    what,
                    m[1].lower(),
                    warn=not good,
                    say="Passed: the mail really came through this website"
                    if good
                    else "Not passed: the sender may be made up",
                )
            )
    hops, before = [], None
    for v in reversed(msg.get_all("Received") or []):
        text = " ".join(str(v).split())
        body, _, date = text.rpartition(";")
        when = _when(date)
        by = re.search(r"\bby\s+([^\s;()]+)", body or text)
        came = re.search(r"\bfrom\s+([^\s;()]+)", body or text)
        ips = _ips(body or text)
        hops.append(
            {
                "source": came[1] if came else "",
                "text": by[1] if by else "",
                "ips": ips[:3],
                "time_utc": when.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ") if when else None,
                "seconds": round((when - before).total_seconds()) if when and before else None,
            }
        )
        before = when or before
    return {"facts": [f.as_dict() for f in facts], "hops": hops}
