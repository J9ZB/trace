/** Free websites worth knowing. ``for`` has the address with the searched thing already filled in: {} is the thing itself. */
import { tr } from "@/lib/i18n";

export interface Site {
  name: string;
  url: string;
  about: string;
  for?: Record<string, string>;
  /** needs an account, free of charge */
  account?: boolean;
}

export interface Group { id: string; title: string; sites: Site[] }

const s = (name: string, url: string, about: string, more: Site["for"] = undefined, account = false): Site => ({ name, url, about, for: more, account });
const all = (kinds: string, url: string) => Object.fromEntries(kinds.split(" ").map((k) => [k, url]));
const ANYTHING = "email username domain phone name aircraft ship vin iban wallet hash ip";

export const GROUPS: Group[] = [
  { id: "search", title: tr("Search engines"), sites: [
    s("Google", "https://www.google.com/", tr("The exact words, in quotes"), all(ANYTHING, "https://www.google.com/search?q=%22{}%22")),
    s("Bing", "https://www.bing.com/", tr("Often finds pages that Google leaves out"), all(ANYTHING, "https://www.bing.com/search?q=%22{}%22")),
    s("Yandex", "https://yandex.com/", tr("Best for Russia and its neighbours"), all("email username phone name", "https://yandex.com/search/?text=%22{}%22")),
    s("DuckDuckGo", "https://duckduckgo.com/", tr("Results that do not depend on who you are"), all("email username phone name domain", "https://duckduckgo.com/?q=%22{}%22")),
    s("Baidu", "https://www.baidu.com/", tr("The largest search engine of China"), all("name", "https://www.baidu.com/s?wd=%22{}%22")),
    s("Marginalia", "https://marginalia-search.com/", tr("Small, old and personal websites"), all("name username", "https://marginalia-search.com/search?query={}")),
    s("Google Scholar", "https://scholar.google.com/", tr("Research papers and who wrote them"), all("name", "https://scholar.google.com/scholar?q=%22{}%22")),
    s("Google Alerts", "https://www.google.com/alerts", tr("A mail whenever something new appears"), undefined, true),
  ] },
  { id: "people", title: tr("People, email and phone"), sites: [
    s("Epieos", "https://epieos.com/", tr("Accounts behind an email address or phone number"), all("email phone", "https://epieos.com/?q={}")),
    s("Have I Been Pwned", "https://haveibeenpwned.com/", tr("Data leaks an email address was in")),
    s("Intelligence X", "https://intelx.io/", tr("Leaks, old pages and the dark web. The free part is small"), all("email domain ip wallet phone", "https://intelx.io/?s={}")),
    s("Hunter", "https://hunter.io/", tr("Email addresses of a company and how they are formed"), undefined, true),
    s("WhatsMyName", "https://whatsmyname.app/", tr("The website behind the list of usernames Trace uses")),
    s("Instant Username", "https://instantusername.com/", tr("Another username check, with other websites")),
    s("Truecaller", "https://www.truecaller.com/", tr("Names other people saved for a phone number"), undefined, true),
    s("ORCID", "https://orcid.org/", tr("Researchers and where they work"), all("name", "https://orcid.org/orcid-search/search?searchQuery={}")),
    s("FamilySearch", "https://www.familysearch.org/", tr("Old registers of births, marriages and deaths"), undefined, true),
    s("Find a Grave", "https://www.findagrave.com/", tr("Graves with names, dates and photos")),
    s("Interpol red notices", "https://www.interpol.int/How-we-work/Notices/Red-Notices/View-Red-Notices", tr("People wanted in several countries")),
  ] },
  { id: "social", title: tr("Social media"), sites: [
    s("X advanced search", "https://x.com/search-advanced", tr("Posts by person, words, language and date"), { username: "https://x.com/search?q=from%3A{}&f=live" }, true),
    s("Bluesky", "https://bsky.app/", tr("Posts and people, open without an account"), all("username name", "https://bsky.app/search?q={}")),
    s("Reddit", "https://www.reddit.com/", tr("Posts, comments and forums"), { username: "https://www.reddit.com/user/{}", name: "https://www.reddit.com/search/?q=%22{}%22" }),
    s("TGStat", "https://tgstat.com/", tr("Channels and posts on Telegram")),
    s("Social Blade", "https://socialblade.com/", tr("How accounts on YouTube, Twitch and others grew")),
    s("YouTube metadata", "https://mattw.io/youtube-metadata/", tr("Exact upload time, tags and place of a video")),
    s("Facebook Ad Library", "https://www.facebook.com/ads/library/", tr("Every ad running on Facebook and Instagram, and who pays")),
    s("TikTok", "https://www.tiktok.com/", tr("Videos by words or tag"), { username: "https://www.tiktok.com/@{}" }),
    s("Snapchat Map", "https://map.snapchat.com/", tr("Public videos on a map, from the last days")),
    s("Mastodon", "https://mastodon.social/explore", tr("Posts from thousands of small servers")),
    s("Discord ID", "https://discord.id/", tr("What a Discord number says about an account or server")),
  ] },
  { id: "pictures", title: tr("Pictures and videos"), sites: [
    s("Google Lens", "https://lens.google.com/", tr("Things, buildings, products and text in a picture")),
    s("Yandex Images", "https://yandex.com/images/", tr("Strong with buildings, landscapes and similar scenes")),
    s("TinEye", "https://tineye.com/", tr("Where the same picture appeared first")),
    s("Bing Images", "https://www.bing.com/visualsearch", tr("Searches with a part of the picture")),
    s("FotoForensics", "https://fotoforensics.com/", tr("Error level analysis of a picture on the web")),
    s("Forensically", "https://29a.ch/photo-forensics/", tr("Clone detection, noise and more, in the browser")),
    s("InVID WeVerify", "https://www.invid-project.eu/tools-and-services/invid-verification-plugin/", tr("Browser add-on that checks videos and pictures")),
    s("Wikimedia Commons", "https://commons.wikimedia.org/", tr("Free photos, most with date and place"), all("name ship aircraft", "https://commons.wikimedia.org/w/index.php?search={}&title=Special%3AMediaSearch&type=image")),
    s("Flickr", "https://www.flickr.com/", tr("Photos with camera, date and place"), all("name", "https://www.flickr.com/search/?text={}")),
  ] },
  { id: "maps", title: tr("Maps and satellites"), sites: [
    s("Google Maps", "https://www.google.com/maps", tr("Street View, photos and older pictures of a street"), { place: "https://www.google.com/maps/@{lat},{lon},17z" }),
    s("Google Earth", "https://earth.google.com/web/", tr("3D buildings and older satellite pictures"), { place: "https://earth.google.com/web/@{lat},{lon},100a,800d,35y,0h,0t,0r" }),
    s("Yandex Maps", "https://yandex.com/maps/", tr("Street pictures in Russia, Turkey and Central Asia"), { place: "https://yandex.com/maps/?ll={lon}%2C{lat}&z=17&l=sat" }),
    s("Bing Maps", "https://www.bing.com/maps", tr("Slanted air pictures of many cities"), { place: "https://www.bing.com/maps?cp={lat}~{lon}&lvl=18&style=h" }),
    s("OpenStreetMap", "https://www.openstreetmap.org/", tr("The free map, with the history of every change"), { place: "https://www.openstreetmap.org/?mlat={lat}&mlon={lon}#map=17/{lat}/{lon}" }),
    s("Overpass Turbo", "https://overpass-turbo.eu/", tr("Ask the map: every bridge next to a church, for example")),
    s("Mapillary", "https://www.mapillary.com/app/", tr("Street pictures taken by people, with dates"), { place: "https://www.mapillary.com/app/?lat={lat}&lng={lon}&z=17" }),
    s("Wikimapia", "https://wikimapia.org/", tr("Places described by people who live there"), { place: "https://wikimapia.org/#lang=en&lat={lat}&lon={lon}&z=17&m=w" }),
    s("Esri Wayback", "https://livingatlas.arcgis.com/wayback/", tr("Satellite pictures of the same place since 2014")),
    s("Copernicus Browser", "https://browser.dataspace.copernicus.eu/", tr("New satellite pictures of everywhere, every few days"), { place: "https://browser.dataspace.copernicus.eu/?zoom=14&lat={lat}&lng={lon}" }),
    s("NASA Worldview", "https://worldview.earthdata.nasa.gov/", tr("The whole world every day: smoke, clouds, floods")),
    s("NASA FIRMS", "https://firms.modaps.eosdis.nasa.gov/map/", tr("Fires seen from space in the last hours")),
    s("Zoom Earth", "https://zoom.earth/", tr("Weather, storms and clouds almost live"), { place: "https://zoom.earth/maps/satellite/#view={lat},{lon},10z" }),
    s("PeakVisor", "https://peakvisor.com/panorama.html", tr("Names of the mountains you see from a place"), { place: "https://peakvisor.com/panorama.html?lat={lat}&lng={lon}" }),
    s("SunCalc", "https://www.suncalc.org/", tr("Sun and shadow for a place and time"), { place: "https://www.suncalc.org/#/{lat},{lon},17/" }),
    s("GeoHints", "https://geohints.com/", tr("Poles, signs, plates and road lines by country")),
    s("OpenRailwayMap", "https://www.openrailwaymap.org/", tr("Railway lines, their age and their signals"), { place: "https://www.openrailwaymap.org/?lat={lat}&lon={lon}&zoom=15" }),
    s("OpenInfraMap", "https://openinframap.org/", tr("Power lines, pipelines and masts"), { place: "https://openinframap.org/#15/{lat}/{lon}" }),
    s("Lightning maps", "https://www.lightningmaps.org/", tr("Lightning live, from thousands of receivers")),
    s("USGS earthquakes", "https://earthquake.usgs.gov/earthquakes/map/", tr("Earthquakes with time, place and strength")),
  ] },
  { id: "transport", title: tr("Planes, ships and cars"), sites: [
    s("ADS-B Exchange", "https://globe.adsbexchange.com/", tr("Planes live and on past days, without hidden ones")),
    s("Flightradar24", "https://www.flightradar24.com/", tr("Planes live, airports and flight numbers"), { aircraft: "https://www.flightradar24.com/data/aircraft/{}" }),
    s("FlightAware", "https://www.flightaware.com/", tr("Flights of the last days with times"), { aircraft: "https://www.flightaware.com/live/flight/{}" }),
    s("Planespotters", "https://www.planespotters.net/", tr("Photos and earlier owners of a plane"), { aircraft: "https://www.planespotters.net/search?q={}" }),
    s("JetPhotos", "https://www.jetphotos.com/", tr("Photos of planes with date and airport"), { aircraft: "https://www.jetphotos.com/registration/{}" }),
    s("MarineTraffic", "https://www.marinetraffic.com/", tr("Ships live, with photos and ports")),
    s("VesselFinder", "https://www.vesselfinder.com/", tr("Ships live and where they were"), { ship: "https://www.vesselfinder.com/vessels?name={}" }),
    s("Equasis", "https://www.equasis.org/", tr("Owner and safety checks of a ship"), undefined, true),
    s("PlatesMania", "https://platesmania.com/", tr("Photos of number plates from many countries")),
    s("NHTSA VIN decoder", "https://www.nhtsa.gov/vin-decoder", tr("Cars built for the USA")),
    s("Bahn Expert", "https://bahn.expert/", tr("Trains in Germany, with their cars and platforms")),
  ] },
  { id: "websites", title: tr("Websites and servers"), sites: [
    s("urlscan.io", "https://urlscan.io/", tr("Picture of a page without opening it yourself"), { domain: "https://urlscan.io/search/#page.domain%3A{}", ip: "https://urlscan.io/search/#page.ip%3A%22{}%22" }),
    s("VirusTotal", "https://www.virustotal.com/", tr("Files, links and servers checked by 70 scanners"), { domain: "https://www.virustotal.com/gui/domain/{}", ip: "https://www.virustotal.com/gui/ip-address/{}", hash: "https://www.virustotal.com/gui/file/{}" }),
    s("Wayback Machine", "https://web.archive.org/", tr("Old copies of a page"), { domain: "https://web.archive.org/web/*/{}", link: "https://web.archive.org/web/*/{raw}" }),
    s("archive.today", "https://archive.ph/", tr("Copies of pages, also of some behind a login"), { domain: "https://archive.ph/{}", link: "https://archive.ph/{raw}" }),
    s("crt.sh", "https://crt.sh/", tr("Every certificate, and so many subdomains"), { domain: "https://crt.sh/?q={}" }),
    s("Shodan", "https://www.shodan.io/", tr("Servers, cameras and devices on the internet"), { ip: "https://www.shodan.io/host/{}", domain: "https://www.shodan.io/domain/{}" }),
    s("Censys", "https://platform.censys.io/", tr("Servers and certificates, much like Shodan"), undefined, true),
    s("DNSDumpster", "https://dnsdumpster.com/", tr("Map of the servers behind a website")),
    s("SecurityTrails", "https://securitytrails.com/", tr("Earlier servers and owners of a website"), { domain: "https://securitytrails.com/domain/{}/dns" }, true),
    s("ViewDNS", "https://viewdns.info/", tr("Other websites on the same server or of the same owner"), { domain: "https://viewdns.info/reverseip/?host={}&t=1", ip: "https://viewdns.info/reverseip/?host={}&t=1" }),
    s("BuiltWith", "https://builtwith.com/", tr("Programs a website runs on, and shared ad numbers"), { domain: "https://builtwith.com/{}" }),
    s("PublicWWW", "https://publicwww.com/", tr("Searches the source code of websites, such as an ad number")),
    s("MXToolbox", "https://mxtoolbox.com/", tr("Mail servers and block lists"), { domain: "https://mxtoolbox.com/SuperTool.aspx?action=mx%3A{}" }),
    s("AbuseIPDB", "https://www.abuseipdb.com/", tr("Attacks reported from an IP address"), { ip: "https://www.abuseipdb.com/check/{}" }),
    s("GreyNoise", "https://viz.greynoise.io/", tr("Whether an IP address scans the whole internet"), { ip: "https://viz.greynoise.io/ip/{}" }),
    s("BGP toolkit", "https://bgp.he.net/", tr("Networks and who they belong to"), { ip: "https://bgp.he.net/ip/{}", domain: "https://bgp.he.net/dns/{}" }),
    s("WiGLE", "https://wigle.net/", tr("Wi-Fi networks and where they were seen"), undefined, true),
    s("MalwareBazaar", "https://bazaar.abuse.ch/browse/", tr("Harmful files and what they belong to")),
    s("Hybrid Analysis", "https://www.hybrid-analysis.com/", tr("Opens a file in a safe place and reports what it does")),
  ] },
  { id: "companies", title: tr("Companies and money"), sites: [
    s("OpenCorporates", "https://opencorporates.com/", tr("Companies of 140 countries in one search"), { name: "https://opencorporates.com/companies?q={}" }),
    s("UK Companies House", "https://find-and-update.company-information.service.gov.uk/", tr("British companies, directors and accounts"), { name: "https://find-and-update.company-information.service.gov.uk/search?q={}" }),
    s("SEC EDGAR", "https://www.sec.gov/edgar/search/", tr("Reports of companies listed in the USA"), { name: "https://www.sec.gov/edgar/search/#/q=%22{}%22" }),
    s("GLEIF", "https://search.gleif.org/", tr("Who owns whom among large companies")),
    s("OpenSanctions", "https://www.opensanctions.org/", tr("People and companies under sanctions, and politicians"), { name: "https://www.opensanctions.org/search/?q={}" }),
    s("Offshore Leaks", "https://offshoreleaks.icij.org/", tr("Panama Papers, Pandora Papers and others"), { name: "https://offshoreleaks.icij.org/search?q={}" }),
    s("OCCRP Aleph", "https://aleph.occrp.org/", tr("Leaks, registers and court papers for reporters"), { name: "https://aleph.occrp.org/search?q={}" }),
    s("LittleSis", "https://littlesis.org/", tr("Links between powerful people in the USA"), { name: "https://littlesis.org/search?q={}" }),
    s("Blockchair", "https://blockchair.com/", tr("Payments on Bitcoin, Ethereum and 40 others"), { wallet: "https://blockchair.com/search?q={}" }),
    s("Etherscan", "https://etherscan.io/", tr("Everything on Ethereum"), { wallet: "https://etherscan.io/search?q={}" }),
    s("Chainabuse", "https://www.chainabuse.com/", tr("Wallets reported for fraud"), { wallet: "https://www.chainabuse.com/address/{}" }),
  ] },
  { id: "news", title: tr("News and checking facts"), sites: [
    s("Google Fact Check", "https://toolbox.google.com/factcheck/explorer", tr("Claims that somebody already checked"), { name: "https://toolbox.google.com/factcheck/explorer/search/{};hl=en" }),
    s("Google News", "https://news.google.com/", tr("News from everywhere, by words and date"), { name: "https://news.google.com/search?q=%22{}%22" }),
    s("Snopes", "https://www.snopes.com/", tr("Rumours and fake pictures, explained")),
    s("Liveuamap", "https://liveuamap.com/", tr("Conflicts on a map, with the source of each event")),
    s("ACLED", "https://acleddata.com/", tr("Data on conflicts and protests"), undefined, true),
    s("GDELT", "https://www.gdeltproject.org/", tr("News of the whole world as data")),
    s("Newspapers in the archive", "https://archive.org/details/newspapers", tr("Scanned newspapers, free to read")),
    s("Old Maps Online", "https://www.oldmapsonline.org/", tr("Old maps of a place from many libraries")),
  ] },
  { id: "learn", title: tr("Learn and practise"), sites: [
    s("Bellingcat toolkit", "https://bellingcat.gitbook.io/toolkit", tr("Tools with honest notes on what they can do")),
    s("OSINT Framework", "https://osintframework.com/", tr("Hundreds of tools as a tree")),
    s("Sofia Santos", "https://gralhix.com/list-of-osint-exercises/", tr("OSINT exercises with worked solutions")),
    s("Geoguessr", "https://www.geoguessr.com/", tr("Find out where you are from a street picture"), undefined, true),
    s("OSINT Dojo", "https://www.osintdojo.com/", tr("Free lessons and small challenges")),
    s("Trace Labs", "https://www.tracelabs.org/", tr("Searches for missing people, done together")),
  ] },
];

/** The address with the thing filled in. */
export function fillIn(template: string, target: string): string {
  const [lat = "", lon = ""] = target.split(",").map((x) => x.trim());
  return template.replaceAll("{lat}", encodeURIComponent(lat)).replaceAll("{lon}", encodeURIComponent(lon)).replaceAll("{raw}", encodeURI(target)).replaceAll("{}", encodeURIComponent(target));
}

export const sitesFor = (kind: string): Site[] => GROUPS.flatMap((g) => g.sites).filter((x) => x.for?.[kind]);
