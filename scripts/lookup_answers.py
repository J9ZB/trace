# ruff: noqa: E501
"""Made-up answers in the form of the real services, so the tests of the Look up page never need the internet.

``answer("POST"|"GET", "/host/path?query")`` → (status, content type, body). Nobody and nothing in here is real.
"""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

MAIL = "dana@sample-market.test"
KEYS = ("info:1:1\npub:AAAA:1:4096:1600000000::\nuid:Dana%20Sample <dana@sample-market.test>:1600000000::\n"
        "uid:Dana <dana.s@sample-market.test>:1600000000::\n")
DNS: dict[tuple[str, str], list[str]] = {
    ("sample-market.test", "A"): ["93.184.216.34"],
    ("sample-market.test", "NS"): ["ns1.sample-host.test."],
    ("sample-market.test", "MX"): ["10 aspmx.l.google.com."],
    ("sample-market.test", "TXT"): ['"v=spf1 include:_spf.google.com ~all"', '"google-site-verification=abc"'],
    ("_dmarc.sample-market.test", "TXT"): ['"v=DMARC1; p=reject"'],
    ("sample-market.com", "NS"): ["ns1.parked.test."],
    ("34.216.184.93.in-addr.arpa", "PTR"): ["web1.sample-host.test."],
}
DNS_NUMBER = {"A": 1, "NS": 2, "CNAME": 5, "PTR": 12, "MX": 15, "TXT": 16, "AAAA": 28}
HOME = """<html><head><title>Sample Market</title><meta name="generator" content="SampleCMS 4"></head><body>
<a href="/contact">Contact</a> <a href="https://www.instagram.com/samplemarket/">Instagram</a>
<script>gtag('config', 'G-ABCD123456')</script></body></html>"""
CONTACT = '<p>info [at] sample-market [dot] test</p><a href="tel:+97317123456">Call</a>'
VCARD = ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Sample Registrar"],
                   ["email", {}, "text", "abuse@sample-registrar.test"]]]
LEAK = {"Name": "SampleShop", "Title": "Sample Shop", "BreachDate": "2021-05-04", "PwnCount": 12345,
        "DataClasses": ["Email addresses", "Passwords"]}
SITES = {
    "license": ["test"], "categories": ["coding", "social", "dating"],
    "sites": [
        {"name": "CodeTown", "uri_check": "https://codetown.test/api/{account}", "uri_pretty": "https://codetown.test/@{account}",
         "e_code": 200, "e_string": '"id":', "m_string": "not found", "m_code": 404, "known": ["a"], "cat": "coding"},
        {"name": "AlwaysOk", "uri_check": "https://alwaysok.test/{account}", "e_code": 200, "e_string": "class=profile",
         "m_string": "Nobody here", "m_code": 200, "known": ["a"], "cat": "social"},
        {"name": "Refuses", "uri_check": "https://refuses.test/{account}", "e_code": 200, "e_string": "x",
         "m_string": "y", "m_code": 404, "known": ["a"], "cat": "social"},
        {"name": "Guarded", "uri_check": "https://guarded.test/{account}", "e_code": 200, "e_string": "x",
         "m_string": "y", "m_code": 404, "known": ["a"], "cat": "social", "protection": ["captcha"]},
        {"name": "Hearts", "uri_check": "https://hearts.test/{account}", "e_code": 200, "e_string": "id",
         "m_string": "y", "m_code": 404, "known": ["a"], "cat": "dating"},
    ],
}


def _dns(q: dict[str, list[str]]) -> Any:
    name, kind = q["name"][0], q["type"][0]
    return {"Status": 0, "Answer": [{"name": name, "type": DNS_NUMBER[kind], "data": x} for x in DNS.get((name, kind), [])]}


def _json(host: str, path: str, q: dict[str, list[str]]) -> Any:  # noqa: PLR0911, PLR0912
    """The answer, or None when the service knows nothing."""
    match host:
        case "api.gravatar.com":
            return {"display_name": "Dana S", "profile_url": "https://gravatar.com/danas", "location": "Sampletown",
                    "verified_accounts": [{"service_label": "GitHub", "url": "https://github.com/dana-sample"}]}
        case "api.xposedornot.com":
            return {"breaches": [["SampleShop"]]} if MAIL in path else None
        case "haveibeenpwned.com":
            return [LEAK] if q.get("Domain", ["sample-market.test"])[0] == "sample-market.test" else []
        case "api.github.com":
            return {"items": [{"commit": {"author": {"name": "Dana Sample", "email": MAIL, "date": "2024-03-02T10:00:00Z"}},
                               "author": {"login": "dana-sample"}, "repository": {
                                   "full_name": "dana-sample/market", "html_url": "https://github.com/dana-sample/market"}}]}
        case "cloudflare-dns.com":
            return _dns(q)
        case "data.iana.org":
            return {"services": [[["test"], ["https://rdap.sample-registry.test/"]]]}
        case "rdap.sample-registry.test":
            return {"ldhName": "SAMPLE-MARKET.TEST", "status": ["active"],
                    "events": [{"eventAction": "registration", "eventDate": "2019-02-03T00:00:00Z"}],
                    "entities": [{"roles": ["registrar"], "vcardArray": VCARD}],
                    "nameservers": [{"ldhName": "NS1.SAMPLE-HOST.TEST"}]} if path.endswith("/sample-market.test") else None
        case "rdap.org":
            return {"name": "SAMPLE-NET", "startAddress": "93.184.216.0", "endAddress": "93.184.216.255", "country": "BH"}
        case "api.certspotter.com":
            return [{"dns_names": ["sample-market.test", "shop.sample-market.test", "other.test"], "not_before": "2025-01-02T00:00:00Z"}]
        case "archive.org":
            if "samplename" in str(q):
                return {"archived_snapshots": {}}
            return {"archived_snapshots": {"closest": {"available": True, "timestamp": "20200102030405",
                                                       "url": "http://web.archive.org/web/20200102030405/http://sample-market.test/"}}}
        case "urlscan.io":
            return {"results": [{"_id": "abc", "task": {"time": "2025-04-05T00:00:00Z"},
                                 "page": {"domain": "sample-market.test", "title": "Sample Market", "ip": "93.184.216.34"}}]}
        case "ipwho.is":
            return {"success": True, "city": "Manama", "region": "Capital", "country": "Bahrain", "latitude": 26.2,
                    "longitude": 50.6, "connection": {"isp": "Sample Net", "domain": "sample-host.test"},
                    "timezone": {"id": "Asia/Bahrain"}}
        case "internetdb.shodan.io":
            return {"ports": [80, 443], "hostnames": ["web1.sample-host.test"], "tags": [], "cpes": [], "vulns": ["CVE-2021-44228"]}
        case "stat.ripe.net":
            return {"data": {"announced": True, "resource": "93.184.216.0/24", "asns": [{"asn": 64500, "holder": "SAMPLE"}]}}
        case "api.gleif.org":
            return {"data": [{"id": "00000000000000000000", "attributes": {"entity": {
                "legalName": {"name": "Sample Market W.L.L."}, "registeredAs": "12345",
                "legalAddress": {"addressLines": ["Road 1"], "city": "Manama", "country": "BH"}}}}]}
        case "www.wikidata.org":
            return {"search": [{"id": "Q1", "label": "Sample Market", "description": "market in Sampletown"}]}
        case "query.wikidata.org":
            return {"results": {"bindings": [{"s": {"value": "http://www.wikidata.org/entity/Q2"},
                                              "sLabel": {"value": "MS Sample"}, "built": {"value": "1998-01-01T00:00:00Z"}}]}}
        case "pub.orcid.org":
            return {"num-found": 1, "expanded-result": [{"orcid-id": "0000-0000-0000-0000", "given-names": "Dana",
                                                         "family-names": "Sample Market", "institution-name": ["Sample University"]}]}
        case "ec.europa.eu":
            return {"isValid": True, "userError": "VALID", "name": "SAMPLE LTD", "address": "Road 1"}
        case "api.adsb.lol":
            return {"ac": [{"lat": 26.1, "lon": 50.5, "seen_pos": 3, "flight": "SMP1", "r": "A9C-FG", "alt_baro": 10000, "gs": 300}]}
        case "hexdb.io":
            return {"ModeS": "894010", "Registration": "A9C-FG", "Manufacturer": "Sample", "Type": "S-1", "RegisteredOwners": "Sample Air"}
        case "meri.digitraffic.fi":
            if path.endswith("/vessels"):
                return [{"mmsi": 230982000, "imo": 9074729, "name": "MS SAMPLE", "callSign": "OSMP", "destination": "HELSINKI"}]
            return {"features": [{"geometry": {"coordinates": [24.9, 60.1]},
                                  "properties": {"timestampExternal": 1735689600000, "sog": 12.3}}]}
        case "vpic.nhtsa.dot.gov":
            return {"Results": [{"Make": "HONDA", "Model": "Accord", "ModelYear": "2003", "PlantCountry": "UNITED STATES (USA)"}]}
        case "mempool.space":
            if path.endswith("/txs"):
                return [{"txid": "a" * 64, "status": {"block_time": 1735689600}}]
            return {"chain_stats": {"tx_count": 2, "funded_txo_sum": 150000000, "spent_txo_sum": 50000000}}
        case "api.ethplorer.io":
            return {"ETH": {"balance": 1.5}, "countTxs": 7, "tokens": [{"balance": 1000000, "tokenInfo": {"symbol": "SMP", "decimals": "6"}}]}
        case "api.blockcypher.com":
            return {"balance": 200000000, "total_received": 300000000, "n_tx": 3}
        case "api.mainnet-beta.solana.com":
            return {"result": {"value": 2000000000}}
        case "hashlookup.circl.lu":
            return {"FileName": "empty.txt", "FileSize": "0", "hashlookup:trust": 80}
        case "api.maclookup.app":
            return {"found": True, "company": "Sample Devices", "country": "US"}
        case "cve.circl.lu":
            return {"cveMetadata": {"datePublished": "2021-12-10T00:00:00Z"}, "containers": {"cna": {
                "title": "Sample hole", "descriptions": [{"value": "A hole."}], "affected": [{"vendor": "Sample", "product": "Logger"}],
                "metrics": [{"cvssV3_1": {"baseScore": 10.0, "baseSeverity": "CRITICAL"}}]}}}
        case "commons.wikimedia.org":
            return {"query": {"pages": {"1": {"title": "File:Market.jpg", "coordinates": [{"lat": 48.8585, "lon": 2.2946}], "imageinfo": [
                {"descriptionurl": "https://commons.wikimedia.org/wiki/File:Market.jpg",
                 "extmetadata": {"DateTimeOriginal": {"value": "2020-01-02"}}}]}}}}
        case "api.panoramax.xyz":
            return {"features": [{"id": "p1", "geometry": {"coordinates": [2.2945, 48.8584]}, "properties": {"datetime": "2024-05-06T07:08:09Z"}}]}
    return None


def answer(target: str) -> tuple[int, str, bytes]:  # noqa: PLR0911
    u = urlsplit(target)
    host, _, path = u.path.strip("/").partition("/")
    path, q = unquote(path), parse_qs(u.query)
    everything = unquote(target)
    if "broken" in everything:  # a target with this word in it meets a service that is down
        return 503, "text/plain", b"down"
    if "toooften" in everything:
        return 429, "text/plain", b"slow down"
    if "rubbish" in everything:
        return 200, "application/json", b'{"unexpected": [1]}'
    if host == "raw.githubusercontent.com":
        if "wmn-data" in path:
            return 200, "text/plain", json.dumps(SITES).encode()
        return 200, "text/plain", b"mailinator.com\nsample-drop.test\n"
    if host == "keyserver.ubuntu.com":
        return 200, "text/plain", KEYS.encode()
    if host == "keys.openpgp.org":
        return 200, "text/plain", b"-----BEGIN PGP PUBLIC KEY BLOCK-----\nComment: Dana Sample\n"
    if host == "sample-market.test":
        if path in ("", "contact"):
            return 200, "text/html; charset=utf-8", (CONTACT if path else HOME).encode()
        return 404, "text/plain", b"no"
    if host == "codetown.test":
        return (200, "application/json", b'{"id": 1}') if path.endswith("/samplename") else (404, "text/plain", b"not found")
    if host == "alwaysok.test":
        return 200, "text/html", b"Nobody here"
    if host == "refuses.test":
        return 403, "text/html", b"no"
    if host == "hearts.test":
        return 200, "text/html", b"id"
    if host == "hexdb.io" and path == "reg-hex":
        return 200, "text/plain", b"894010"
    found = _json(host, path, q)
    if found is None:
        return 404, "application/json", b"{}"
    return 200, "application/json", json.dumps(found).encode()
