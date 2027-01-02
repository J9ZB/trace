import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei/core/OrbitControls";
import * as THREE from "three";
import type { OrbitControls as OrbitImpl } from "three-stdlib";
import { RotateCcw, RotateCw } from "lucide-react";
import { ESRI, ESRI_CREDIT, TERRAIN_CREDIT } from "@/components/baseMap";
import { ErrorState, Loading } from "@/components/ui";
import { errorMessage } from "@/lib/format";
import { compass, destination, formatDistance, toUnit } from "@/lib/geo";
import { ApiError, ask } from "@/lib/api";
import { contours, contourStep } from "./model";
import { colourOf, type GridMeta, type Viewpoint } from "./types";
import { tr, tx } from "@/lib/i18n";
import { drawSweep, useSweep } from "@/features/model/sweep";

const SIZE = 10; // width of the ground in the 3D scene
const EAST: [number, number, number] = [1, 0, 0];
const HOME = new THREE.Vector3(0, 6.5, 8.5);

interface Grid {
  h: Float32Array;
  meta: GridMeta;
}

async function loadGrid(id: number, radius: number, signal: AbortSignal): Promise<Grid> {
  const r = await ask(`/api/terrain/viewpoints/${id}/grid?radius_m=${radius}&n=257`, { signal });
  if (!r.ok) throw new ApiError(r.status, ((await r.json().catch(() => null)) as { detail?: string } | null)?.detail ?? r.statusText);
  return { meta: JSON.parse(r.headers.get("X-Trace-Meta")!) as GridMeta, h: new Float32Array(await r.arrayBuffer()) };
}

/** Relief picture drawn from the heights: colour by height, light from the north-west. */
function reliefPicture({ h, meta }: Grid): HTMLCanvasElement {
  const n = meta.n;
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d")!;
  const img = g.createImageData(n, n);
  const cell = (2 * meta.radius_m) / (n - 1);
  const stops = [[92, 112, 84], [140, 142, 104], [166, 148, 118], [186, 178, 168], [240, 240, 240]];
  const span = Math.max(meta.max - meta.min, 60);
  for (let r = 0; r < n; r++) {
    for (let k = 0; k < n; k++) {
      const i = r * n + k;
      const dx = (h[r * n + Math.min(n - 1, k + 1)] - h[r * n + Math.max(0, k - 1)]) / (2 * cell);
      const dy = (h[Math.min(n - 1, r + 1) * n + k] - h[Math.max(0, r - 1) * n + k]) / (2 * cell);
      const light = (0.5 * dx + 0.5 * dy + 0.707) / Math.sqrt(dx * dx + dy * dy + 1); // light from north-west, 45° up
      const t = Math.min(1, Math.max(0, (h[i] - meta.min) / span)) * (stops.length - 1);
      const s = Math.min(stops.length - 2, Math.floor(t));
      for (let q = 0; q < 3; q++) img.data[i * 4 + q] = (stops[s][q] + (stops[s + 1][q] - stops[s][q]) * (t - s)) * (0.25 + 1.05 * Math.max(0, light));
      img.data[i * 4 + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Satellite tiles for exactly this square. Returns how many tiles were missing. */
async function satellitePicture(meta: GridMeta, live: () => boolean): Promise<{ canvas: HTMLCanvasElement; missing: number; all: number }> {
  const z = Math.min(18, Math.max(1, Math.round(Math.log2(2048 / (2 * meta.half * 256)))));
  const count = 2 ** z;
  const [x0, y0, x1, y1] = [meta.x - meta.half, meta.y - meta.half, meta.x + meta.half, meta.y + meta.half].map((v) => v * count);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 2048;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#555";
  g.fillRect(0, 0, 2048, 2048);
  const k = 2048 / (x1 - x0);
  const wanted: Promise<boolean>[] = [];
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(count, y1); y++) {
    for (let x = Math.floor(x0); x < x1; x++) {
      wanted.push(new Promise((done) => {
        const im = new Image();
        im.crossOrigin = "anonymous";
        im.onload = () => {
          if (live()) g.drawImage(im, (x - x0) * k, (y - y0) * k, k + 1, k + 1);
          done(true);
        };
        im.onerror = () => done(false);
        im.src = ESRI.replace("{z}", String(z)).replace("{x}", String(((x % count) + count) % count)).replace("{y}", String(y));
      }));
    }
  }
  const got = await Promise.all(wanted);
  return { canvas, missing: got.filter((v) => !v).length, all: got.length };
}

function heightAt({ h, meta }: Grid, u: number, v: number): number | null {
  const [x, y] = [u * (meta.n - 1), v * (meta.n - 1)];
  if (!(x >= 0 && y >= 0 && x <= meta.n - 1 && y <= meta.n - 1)) return null;
  const [c, r] = [Math.min(meta.n - 2, Math.floor(x)), Math.min(meta.n - 2, Math.floor(y))];
  const [a, b] = [x - c, y - r];
  const at = (q: number, p: number) => h[q * meta.n + p];
  return (at(r, c) * (1 - a) + at(r, c + 1) * a) * (1 - b) + (at(r + 1, c) * (1 - a) + at(r + 1, c + 1) * a) * b;
}

/** Position in the square, 0..1 from the north-west corner. */
function inSquare(meta: GridMeta, lon: number, lat: number): [number, number] {
  const [x, y] = toUnit([lon, lat]);
  let dx = x - meta.x;
  dx -= Math.round(dx); // the short way round the date line
  return [dx / (2 * meta.half) + 0.5, (y - meta.y) / (2 * meta.half) + 0.5];
}

function letterTexture(label: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.beginPath();
  g.arc(64, 64, 58, 0, 7);
  g.fillStyle = colourOf(label);
  g.fill();
  g.lineWidth = 8;
  g.strokeStyle = "#141414";
  g.stroke();
  g.fillStyle = "#141414";
  g.font = `700 ${label.length > 1 ? 56 : 76}px 'IBM Plex Sans Variable', 'Segoe UI', sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(label, 64, 70);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function lines(points: number[], colour: string, opacity = 1): THREE.LineSegments {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: colour, transparent: opacity < 1, opacity }));
}

interface SceneProps {
  grid: Grid;
  picture: HTMLCanvasElement;
  viewpoints: Viewpoint[];
  main: Viewpoint;
  azimuth: number;
  wire: boolean;
  lines: boolean;
  opacity: number;
  tall: number;
  sweep: boolean;
}

function Scene({ grid, picture, viewpoints, main, azimuth, wire, lines: withLines, opacity, tall, sweep }: SceneProps) {
  const line = useSweep(sweep, EAST, -SIZE / 2, SIZE / 2, 0.045);
  const invalidate = useThree((s) => s.invalidate);
  const { h, meta } = grid;
  const k = SIZE / (2 * meta.radius_m);
  const y = useMemo(() => (metres: number) => (metres - meta.min) * k * tall, [meta.min, k, tall]);

  const mesh = useMemo(() => {
    const n = meta.n;
    const g = new THREE.PlaneGeometry(SIZE, SIZE, n - 1, n - 1).rotateX(-Math.PI / 2);
    const p = g.getAttribute("position");
    for (let i = 0; i < n * n; i++) p.setY(i, y(h[i]));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
    return m;
  }, [h, meta.n, y]);

  // every fourth height, so that single cells can be seen
  const net = useMemo(() => {
    const n = meta.n;
    const s = SIZE / (n - 1);
    const pts: number[] = [];
    const put = (r: number, c: number) => pts.push(c * s - SIZE / 2, y(h[r * n + c]), r * s - SIZE / 2);
    for (let r = 0; r < n; r += 4) {
      for (let c = 0; c < n; c += 4) {
        if (c + 4 < n) { put(r, c); put(r, c + 4); }
        if (r + 4 < n) { put(r, c); put(r + 4, c); }
      }
    }
    return lines(pts, "#c2c2c2");
  }, [h, meta.n, y]);

  const contour = useMemo(() => {
    const c = contours(h, meta.n, contourStep(meta.max - meta.min));
    const pts: number[] = [];
    const s = SIZE / (meta.n - 1);
    for (let i = 0; i < c.length; i += 5) {
      const up = y(c[i + 4]) + 0.004;
      pts.push(c[i] * s - SIZE / 2, up, c[i + 1] * s - SIZE / 2, c[i + 2] * s - SIZE / 2, up, c[i + 3] * s - SIZE / 2);
    }
    return lines(pts, "#1a1a1a", 0.75);
  }, [h, meta, y]);

  const texture = useMemo(() => {
    const t = new THREE.CanvasTexture(picture);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  }, [picture]);

  useEffect(() => {
    const m = mesh.material;
    m.map = texture;
    m.transparent = opacity < 1;
    m.opacity = opacity;
    m.depthWrite = opacity >= 1;
    m.needsUpdate = true;
    invalidate();
  }, [mesh, texture, opacity, invalidate]);

  useEffect(() => {
    drawSweep(mesh.material, line);
    drawSweep(net.material as THREE.Material, line);
    invalidate();
  }, [mesh, net, line, invalidate]);

  const pins = useMemo(() => {
    const group = new THREE.Group();
    for (const v of viewpoints) {
      const [a, b] = inSquare(meta, v.lon, v.lat);
      const ground = heightAt(grid, a, b);
      if (ground === null) continue;
      const [px, pz] = [(a - 0.5) * SIZE, (b - 0.5) * SIZE];
      const foot = y(ground);
      group.add(lines([px, foot, pz, px, foot + 0.55, pz], colourOf(v.label)));
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: letterTexture(v.label), depthTest: false }));
      s.position.set(px, foot + 0.72, pz);
      s.scale.setScalar(v.id === main.id ? 0.46 : 0.36);
      group.add(s);
    }
    return group;
  }, [viewpoints, grid, meta, y, main.id]);

  const ray = useMemo(() => {
    const hor = main.horizon;
    if (!hor) return null;
    const i = Math.round(azimuth / hor.step_deg) % hor.angle_deg.length;
    const [lon, lat] = destination([main.lon, main.lat], i * hor.step_deg, hor.distance_m[i]);
    const [u, v] = inSquare(meta, lon, lat);
    // cut the line where it leaves the square
    const t = Math.min(1, ...[u, v].map((e) => 0.5 / Math.max(1e-9, Math.abs(e - 0.5))));
    const eye = hor.eye_m;
    const end = eye + (hor.height_m[i] - eye) * t;
    const g = new THREE.Group();
    g.add(lines([0, y(eye), 0, (u - 0.5) * t * SIZE, y(end), (v - 0.5) * t * SIZE], "#ffffff"));
    if (t === 1) {
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.07), new THREE.MeshBasicMaterial({ color: "#ffffff" }));
      ball.position.set((u - 0.5) * SIZE, y(end), (v - 0.5) * SIZE);
      g.add(ball);
    }
    return g;
  }, [main, azimuth, meta, y]);

  const north = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d")!;
    g.fillStyle = "#f4f4f4";
    g.font = "700 90px 'IBM Plex Sans Variable', 'Segoe UI', sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("N", 64, 68);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c) }));
    s.position.set(0, 0.4, -SIZE / 2 - 0.45);
    s.scale.setScalar(0.6);
    return s;
  }, []);

  // the graphics card keeps what is not released by hand
  const free = (o: THREE.Object3D | null) => () => o?.traverse((x) => {
    const m = x as THREE.Mesh;
    m.geometry?.dispose();
    const mat = m.material as THREE.MeshBasicMaterial | undefined;
    if (x instanceof THREE.Sprite) mat?.map?.dispose();
    mat?.dispose();
  });
  useEffect(() => free(mesh), [mesh]);
  useEffect(() => free(net), [net]);
  useEffect(() => free(contour), [contour]);
  useEffect(() => free(pins), [pins]);
  useEffect(() => free(ray), [ray]);
  useEffect(() => free(north), [north]);
  useEffect(() => () => texture.dispose(), [texture]);
  useEffect(() => invalidate(), [net, wire, contour, withLines, pins, ray, invalidate]);

  return (
    <>
      <primitive object={wire ? net : mesh} />
      {withLines && !wire && <primitive object={contour} />}
      <primitive object={pins} />
      {ray && <primitive object={ray} />}
      <primitive object={north} />
    </>
  );
}

const RADII = [1000, 2500, 5000, 10_000, 25_000, 50_000];

/** The ground around one viewpoint as a 3D surface, built only from public elevation data. */
export default function Terrain3D({ main, viewpoints, azimuth, onAzimuth }: { main: Viewpoint; viewpoints: Viewpoint[]; azimuth: number; onAzimuth: (a: number) => void }) {
  const [radius, setRadius] = useState(5000);
  const [grid, setGrid] = useState<Grid | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [again, setAgain] = useState(0);
  const [skin, setSkin] = useState<"relief" | "satellite">("relief");
  const [sat, setSat] = useState<{ canvas: HTMLCanvasElement; missing: number; all: number; meta: GridMeta } | null>(null);
  const [wire, setWire] = useState(false);
  const [withLines, setWithLines] = useState(true);
  const [opacity, setOpacity] = useState(1);
  const [tall, setTall] = useState(1);
  const [spin, setSpin] = useState(false);
  const [sweep, setSweep] = useState(false);
  const controls = useRef<OrbitImpl>(null);

  useEffect(() => {
    const stop = new AbortController();
    setGrid(null);
    setError(null);
    loadGrid(main.id, radius, stop.signal).then(setGrid, (e) => !stop.signal.aborted && setError(e));
    return () => stop.abort();
  }, [main.id, main.lat, main.lon, main.sea_flat, radius, again]);

  useEffect(() => {
    if (skin !== "satellite" || !grid) return;
    let live = true;
    setSat(null);
    void satellitePicture(grid.meta, () => live).then((s) => live && setSat({ ...s, meta: grid.meta }));
    return () => void (live = false);
  }, [skin, grid]);

  const relief = useMemo(() => grid && reliefPicture(grid), [grid]);
  const satReady = sat && grid && sat.meta === grid.meta && sat.missing < sat.all;
  const picture = skin === "satellite" && satReady ? sat.canvas : relief;
  const hor = main.horizon;
  const i = hor ? Math.round(azimuth / hor.step_deg) % hor.angle_deg.length : 0;
  const step = grid ? contourStep(grid.meta.max - grid.meta.min) : 0;
  const reset = () => {
    setSpin(false);
    const c = controls.current;
    if (!c) return;
    c.target.set(0, 0, 0);
    c.object.position.copy(HOME);
    c.update();
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3" data-testid="terrain-3d" data-ready={grid ? "1" : "0"}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted">
        <label className="flex items-center gap-1.5">{tr("Area")}
          <select className="input h-7 w-32" value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
            {RADII.map((r) => <option key={r} value={r}>{tx("{0} × {1} km", (2 * r) / 1000, (2 * r) / 1000)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5">{tr("Surface")}
          <select className="input h-7 w-28" value={skin} onChange={(e) => setSkin(e.target.value as typeof skin)}>
            <option value="relief">{tr("Relief")}</option>
            <option value="satellite">{tr("Satellite")}</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={withLines} onChange={(e) => setWithLines(e.target.checked)} />{tr(" Contour lines")}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={wire} onChange={(e) => setWire(e.target.checked)} />{tr(" Wireframe")}</label>
        <label className="flex items-center gap-1.5" title={tr("A glowing line runs over the ground and shows its shape")}><input type="checkbox" checked={sweep} onChange={(e) => setSweep(e.target.checked)} />{tr(" Light line")}</label>
        <label className="flex items-center gap-1.5">{tr("Opacity ")}<input type="range" className="w-20" min={0.2} max={1} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} /></label>
        <label className="flex items-center gap-1.5">{tr("Heights ")}<input type="range" className="w-20" min={1} max={4} step={0.5} value={tall} onChange={(e) => setTall(Number(e.target.value))} /> <span className="w-24 text-fg tabular-nums">×{tall} {tall === 1 ? tr("(true)") : tr("(stretched)")}</span></label>
        <span className="ms-auto flex gap-2">
          <button className="btn btn-sm" aria-pressed={spin} onClick={() => setSpin((v) => !v)}><RotateCw className="h-3.5 w-3.5" /> {spin ? tr("Stop") : tr("Rotate")}</button>
          <button className="btn btn-sm" onClick={reset}><RotateCcw className="h-3.5 w-3.5" />{tr(" Reset view")}</button>
        </span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-line bg-well">
        {error ? <ErrorState error={errorMessage(error)} onRetry={() => setAgain((n) => n + 1)} /> : !grid || !picture ? <Loading label={tr("Loading elevation…")} /> : (
          <Canvas resize={{ offsetSize: true }} frameloop={spin || sweep ? "always" : "demand"} dpr={[1, 2]} camera={{ position: HOME.toArray(), fov: 42, near: 0.05, far: 200 }}>
            <color attach="background" args={["#141414"]} />
            <Scene grid={grid} picture={picture} viewpoints={viewpoints} main={main} azimuth={azimuth} wire={wire} lines={withLines} opacity={opacity} tall={tall} sweep={sweep} />
            <OrbitControls ref={controls} makeDefault autoRotate={spin} autoRotateSpeed={1.5} enableDamping={false} maxPolarAngle={Math.PI * 0.52} minDistance={1} maxDistance={40} />
          </Canvas>
        )}
        {skin === "satellite" && grid && !sat && <p className="absolute top-2 start-2 rounded bg-bg px-2 py-1 text-xs text-muted">{tr("Loading satellite pictures…")}</p>}
        {skin === "satellite" && sat && sat.missing > 0 && <p className="absolute top-2 start-2 rounded bg-bg px-2 py-1 text-xs text-warn" role="status">{sat.missing === sat.all ? tr("The satellite pictures could not be loaded, so the relief is shown.") : tr("{0} of {1} satellite pictures are missing (grey areas).", sat.missing, sat.all)}</p>}
        <p className="pointer-events-none absolute end-2 bottom-2 rounded bg-bg/90 px-2 py-1 text-[11px] text-muted">{skin === "satellite" && satReady ? `${ESRI_CREDIT} · ` : ""}{TERRAIN_CREDIT}</p>
      </div>
      {hor ? (
        <label className="flex items-center gap-3 text-[13px] text-muted">
          {tr("Look toward")}
          <input type="range" className="flex-1" min={0} max={359.75} step={0.25} value={azimuth} onChange={(e) => onAzimuth(Number(e.target.value))} />
          <span className="w-80 text-fg tabular-nums">{tx("{0} {1}° · horizon {2}° up, {3} away", compass(azimuth), azimuth.toFixed(1), hor.angle_deg[i].toFixed(2), formatDistance(hor.distance_m[i]))}</span>
        </label>
      ) : <p className="text-[13px] text-muted">{tr("Calculate the horizon to see where a line of sight ends.")}</p>}
      {grid && <p className="text-xs text-faint">{tx("{0}Lowest {1} m, highest {2} m in this square. The curve of the Earth is not drawn here; the horizon calculation does include it.{3}", withLines && tr("Contour lines every {0} m. ", step), Math.round(grid.meta.min), Math.round(grid.meta.max), skin === "satellite" && tr(" Satellite pictures come from Esri over the internet, so Esri can see which area is opened."))}</p>}
    </div>
  );
}
