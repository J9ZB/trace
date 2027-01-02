"""How a look-up asks the internet: small, slow-safe, and honest about what went wrong.

``TRACE_LOOKUP_URL`` sends every question to a test server instead: http://test/<host>/<path>.
"""

from __future__ import annotations

import gzip
import hashlib
import http.client
import io
import ipaddress
import json
import os
import socket
import ssl
import threading
import time
import urllib.error
import urllib.request
import zlib
from collections.abc import Callable
from dataclasses import dataclass, field
from functools import cache
from typing import Any
from urllib.parse import quote, urljoin, urlsplit

import certifi

AGENT = "Trace desktop app"
MAX_BYTES = 12 << 20


class AskError(Exception):
    """The source could not be asked, or its answer could not be used. Never the same as "nothing found"."""


class Nothing(Exception):
    """The source answered, and it knows nothing about this."""


class PrivateAddress(AskError):
    pass


@dataclass
class Reply:
    status: int
    url: str
    headers: dict[str, str]
    body: bytes

    def text(self) -> str:
        kind = self.headers.get("content-type", "")
        name = kind.split("charset=")[1].split(";")[0].strip(" \"'") if "charset=" in kind else "utf-8"
        try:
            return self.body.decode(name, "replace")
        except LookupError:
            return self.body.decode("utf-8", "replace")


@cache
def _tls() -> ssl.SSLContext:
    """The certificates of Windows, and a current list next to them: a fresh PC has not fetched every root yet."""
    ctx = ssl.create_default_context()
    ctx.load_verify_locations(certifi.where())
    return ctx


def resolve(host: str, port: int) -> list[str]:
    return list(dict.fromkeys(str(x[4][0]) for x in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)))


def is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%")[0])
    inner = getattr(ip, "ipv4_mapped", None) or getattr(ip, "sixtofour", None)
    return ip.is_global and not ip.is_multicast and (inner is None or inner.is_global)


def _public_socket(address: tuple[str, int], timeout: Any = None, source_address: Any = None) -> socket.socket:
    """Connects to the very address that was checked, so a name cannot point somewhere else a moment later."""
    host, port = address
    found = resolve(host, port)
    if not found or not all(is_public(x) for x in found):
        raise PrivateAddress("This address points to this PC or the home network, so it was not opened")
    last: OSError | None = None
    for ip in found[:3]:
        try:
            return socket.create_connection((ip, port), timeout, source_address)
        except OSError as exc:
            last = exc
    raise last or OSError("no address")


class _PlainConnection(http.client.HTTPConnection):
    def __init__(self, *a: Any, **k: Any) -> None:
        super().__init__(*a, **k)
        self._create_connection = _public_socket


class _SafeConnection(http.client.HTTPSConnection):
    def __init__(self, *a: Any, **k: Any) -> None:
        super().__init__(*a, **k)
        self._create_connection = _public_socket


class _PublicOnly(urllib.request.HTTPSHandler, urllib.request.HTTPHandler):
    def __init__(self) -> None:
        urllib.request.HTTPSHandler.__init__(self, context=_tls())

    def http_open(self, req: urllib.request.Request) -> Any:
        return self.do_open(_PlainConnection, req)

    def https_open(self, req: urllib.request.Request) -> Any:
        return self.do_open(_SafeConnection, req, context=_tls())


class _Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_a: Any, **_k: Any) -> None:
        return None


class _WebOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> Any:
        if urlsplit(newurl).scheme not in ("http", "https"):
            return None
        fp.close()  # the page that only says "moved" is not read, however long it is
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _unpack(body: bytes, how: str, limit: int) -> bytes:
    """A small packed answer can unpack to more than the memory holds, so reading stops at the limit."""
    if how == "gzip":
        with gzip.GzipFile(fileobj=io.BytesIO(body)) as f:
            return f.read(limit + 1)
    if how == "deflate":
        for bits in (zlib.MAX_WBITS, -zlib.MAX_WBITS):
            try:
                return zlib.decompressobj(bits).decompress(body, limit + 1)
            except zlib.error:
                continue
    return body


def _where(url: str) -> str:
    test = os.environ.get("TRACE_LOOKUP_URL")
    if not test:
        return url
    p = urlsplit(url)
    return f"{test}/{p.netloc}{p.path or '/'}" + (f"?{p.query}" if p.query else "")


def _take(res: Any, most: int, until: float, stop: Callable[[], None]) -> bytes:
    """Up to ``most`` bytes. A server that sends one byte now and then cannot hold a look-up for hours."""
    parts: list[bytes] = []
    size = 0
    while size < most:
        stop()
        if time.monotonic() > until:
            raise TimeoutError
        piece = res.read1(min(1 << 16, most - size))
        if not piece:
            if getattr(res, "length", None):
                raise http.client.IncompleteRead(b"", res.length)
            break
        parts.append(piece)
        size += len(piece)
    return b"".join(parts)


def fetch(url: str, *, headers: dict[str, str] | None = None, body: bytes | None = None, timeout: float = 20,
          limit: int = MAX_BYTES, follow: bool = True, public_only: bool = False, cut: bool = False,
          stop: Callable[[], None] = lambda: None) -> Reply:
    """One question. Every status comes back as an answer; only a broken connection is an error.

    ``public_only``: for addresses that came from outside. They may not lead to this PC or the home network.
    ``cut``: keep the first ``limit`` bytes of a long page instead of giving up.
    ``timeout``: for every wait; the whole answer may take four times as long. ``stop`` raises when the user stops.
    """
    if urlsplit(url).scheme not in ("http", "https"):
        raise AskError("Only web addresses can be opened")
    test = bool(os.environ.get("TRACE_LOOKUP_URL"))
    handlers: list[Any] = [_WebOnly() if follow else _Stay()]
    if public_only and not test:
        handlers += [urllib.request.ProxyHandler({}), _PublicOnly()]
    else:
        handlers.append(urllib.request.HTTPSHandler(context=_tls()))
    opener = urllib.request.build_opener(*handlers)
    until = time.monotonic() + 4 * timeout
    try:
        req = urllib.request.Request(_where(url), data=body, headers={
            "User-Agent": AGENT, "Accept-Encoding": "gzip", **(headers or {})})
        try:
            res = opener.open(req, timeout=timeout)
        except urllib.error.HTTPError as exc:
            res = exc
        with res:
            raw = _take(res, limit + 1, until, stop)
            got = {k.lower(): v for k, v in res.headers.items()}
            status, final = int(res.status or 0), str(res.url or url)
    except PrivateAddress:
        raise
    except urllib.error.URLError as exc:
        raise AskError(_why(exc.reason)) from exc
    except (OSError, http.client.HTTPException, ValueError) as exc:
        raise AskError(_why(exc)) from exc
    if len(raw) > limit and not cut:
        raise AskError("The answer is too long")
    try:
        data = _unpack(raw[:limit], got.get("content-encoding", "").lower(), limit)
    except (OSError, EOFError, zlib.error) as exc:
        raise AskError("The answer could not be read") from exc
    if len(data) > limit and not cut:
        raise AskError("The answer is too long")
    return Reply(status, url if test else final, got, data[:limit])


def _why(exc: Any) -> str:
    if isinstance(exc, PrivateAddress):
        return str(exc)
    if isinstance(exc, TimeoutError) or "timed out" in str(exc):
        return "No answer in time"
    if isinstance(exc, ssl.SSLError):
        return "The secure connection was refused"
    if isinstance(exc, socket.gaierror):
        return "The address was not found, or this PC is offline"
    return "The connection failed"


@dataclass
class Ask:
    """What one source may do: ask, and keep what came back."""

    stop: Callable[[], None] = lambda: None
    replies: list[Reply] = field(default_factory=list)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def get(self, url: str, *, missing: tuple[int, ...] | None = None, **k: Any) -> Reply:
        """``missing``: codes that mean "not known here". A 404 means it where the address itself names the target; at a
        fixed address with a question behind it, it only means that the service has moved."""
        if missing is None:
            missing = () if "?" in url else (404,)
        self.stop()
        r = fetch(url, stop=self.stop, **k)
        self.stop()
        if r.status in missing:
            with self._lock:
                self.replies.append(r)
            raise Nothing
        if r.status == 429:
            raise AskError("Asked too often for now. Try again later")
        if r.status in (401, 403):
            raise AskError("The source refused the question")
        if r.status >= 500:
            raise AskError("The source has a problem of its own right now")
        if not 200 <= r.status < 300:
            raise AskError(f"The source answered with error {r.status}")
        with self._lock:
            self.replies.append(r)
        return r

    def json(self, url: str, **k: Any) -> Any:
        k.setdefault("headers", {"Accept": "application/json"})
        r = self.get(url, **k)
        try:
            return json.loads(r.body)
        except ValueError as exc:
            self.replies.remove(r)
            raise AskError("The answer could not be read") from exc

    def post(self, url: str, data: Any, **k: Any) -> Any:
        return self.json(url, body=json.dumps(data).encode(),
                         headers={"Accept": "application/json", "Content-Type": "application/json"}, **k)

    def dns(self, name: str, kind: str) -> list[str]:
        """One kind of record, asked over HTTPS at Cloudflare. A name that does not exist has none."""
        d = self.json(f"https://cloudflare-dns.com/dns-query?name={quote(name)}&type={kind}",
                      headers={"Accept": "application/dns-json"})
        if d.get("Status") not in (0, 3):
            raise AskError("The source has a problem of its own right now")
        return [str(x["data"]) for x in d.get("Answer") or [] if x.get("type") == DNS_TYPES[kind]]

    def sha256(self) -> str:
        """One answer: its own hash. Several: the hash of their hashes, in the order they came."""
        each = [hashlib.sha256(r.body).hexdigest() for r in self.replies]
        return each[0] if len(each) == 1 else hashlib.sha256("\n".join(each).encode()).hexdigest() if each else ""


DNS_TYPES = {"A": 1, "NS": 2, "CNAME": 5, "SOA": 6, "PTR": 12, "MX": 15, "TXT": 16, "AAAA": 28, "CAA": 257}


def join(base: str, link: str) -> str:
    try:
        return urljoin(base, link)
    except ValueError:
        return ""
