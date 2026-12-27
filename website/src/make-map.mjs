// Draws the world once, so the page does not have to: one SVG path per country, keyed by its number.
// Run from frontend/:  node ../website/src/make-map.mjs
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
const req = createRequire(process.cwd() + "/package.json");
const load = (n) => import(pathToFileURL(req.resolve(n)).href);
const { geoNaturalEarth1, geoPath } = await load("d3-geo");
const { feature } = await load("topojson-client");
const world = JSON.parse(readFileSync("node_modules/world-atlas/countries-110m.json", "utf8"));
const all = feature(world, world.objects.countries).features.filter((f) => f.id !== "010");
const path = geoPath(geoNaturalEarth1().fitWidth(1000, { type: "FeatureCollection", features: all })).digits(1);
const [[, y0], [, y1]] = path.bounds({ type: "FeatureCollection", features: all });
// the middle of the biggest piece: France is in Europe, not halfway to French Guiana
const middle = ({ geometry: g }) => {
  const parts = g.type === "Polygon" ? [g] : g.coordinates.map((coordinates) => ({ type: "Polygon", coordinates }));
  return path.centroid(parts.sort((a, b) => path.area(b) - path.area(a))[0]).map(Math.round);
};
const out = { box: `0 ${Math.floor(y0)} 1000 ${Math.ceil(y1 - y0)}`, land: all.map((f) => [f.id ?? "", path(f), ...middle(f)]) };
writeFileSync(new URL("./map.json", import.meta.url), JSON.stringify(out));
console.log(out.box, out.land.length);
