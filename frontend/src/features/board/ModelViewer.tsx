import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei/core/OrbitControls";
import * as THREE from "three";
import type { OrbitControls as OrbitImpl } from "three-stdlib";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { Box, Check, Grid3x3, Palette, RotateCcw, RotateCw } from "lucide-react";
import { errorMessage } from "@/lib/format";
import { insideFile, num } from "./model";

/** Views an imported OBJ / PLY / GLB file. It only displays files: it never builds or changes a model. */

export interface ModelView {
  camera?: number[];
  wireframe?: boolean;
  materials?: boolean;
  opacity?: number;
}

const START = new THREE.Vector3(2.2, 1.6, 2.8);

async function loadModel(url: string, name: string): Promise<THREE.Object3D> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`The file could not be read (${r.status})`);
  const buf = await r.arrayBuffer();
  const magic = new TextDecoder("latin1").decode(buf.slice(0, 4));
  let obj: THREE.Object3D;
  if (magic === "glTF") obj = (await new GLTFLoader(new THREE.LoadingManager().setURLModifier(insideFile)).parseAsync(buf, "")).scene;
  else if (magic.startsWith("ply")) {
    const g = new PLYLoader().parse(buf);
    const coloured = g.hasAttribute("color");
    if (g.index) {
      if (!g.hasAttribute("normal")) g.computeVertexNormals();
      obj = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: coloured ? "#ffffff" : "#b8c0cc", vertexColors: coloured, side: THREE.DoubleSide, roughness: 0.8 }));
    } else obj = new THREE.Points(g, new THREE.PointsMaterial({ color: coloured ? "#ffffff" : "#ffa047", vertexColors: coloured, size: 2, sizeAttenuation: false }));
  } else {
    obj = new OBJLoader().parse(new TextDecoder().decode(buf));
    obj.traverse((o) => {
      if (o instanceof THREE.Mesh) o.material = new THREE.MeshStandardMaterial({ color: "#b8c0cc", vertexColors: o.geometry.hasAttribute("color"), side: THREE.DoubleSide, roughness: 0.8 });
    });
  }
  // centre the model and scale it by its diagonal, so any shape fits the view from every angle, whatever units the file uses
  const box = new THREE.Box3().setFromObject(obj);
  if (box.isEmpty() || !Number.isFinite(box.min.x + box.max.x)) throw new Error(`${name} contains no geometry`);
  const size = box.getSize(new THREE.Vector3());
  const k = 2.6 / (size.length() || 1);
  const wrap = new THREE.Group();
  obj.position.sub(box.getCenter(new THREE.Vector3()));
  wrap.add(obj);
  wrap.scale.setScalar(k);
  return wrap;
}

function dispose(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    for (const mat of [m.material].flat()) mat?.dispose();
  });
}

function Scene({ root, view }: { root: THREE.Object3D; view: ModelView }) {
  const invalidate = useThree((s) => s.invalidate);
  const plain = useMemo(() => new THREE.MeshStandardMaterial({ color: "#b8c0cc", side: THREE.DoubleSide, roughness: 0.8 }), []);
  useEffect(() => () => plain.dispose(), [plain]);
  const originals = useRef(new Map<THREE.Mesh, THREE.Material | THREE.Material[]>());
  useEffect(() => {
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh || o instanceof THREE.Points)) return;
      const key = o as THREE.Mesh;
      if (!originals.current.has(key)) originals.current.set(key, key.material);
      key.material = view.materials === false && o instanceof THREE.Mesh ? plain : originals.current.get(key)!;
      for (const mat of [key.material].flat()) {
        const op = view.opacity ?? 1;
        mat.transparent = op < 1;
        mat.opacity = op;
        mat.depthWrite = op >= 1;
        if ("wireframe" in mat) (mat as THREE.MeshStandardMaterial).wireframe = !!view.wireframe;
        mat.needsUpdate = true;
      }
    });
    invalidate();
  }, [root, view.materials, view.opacity, view.wireframe, plain, invalidate]);
  return <primitive object={root} />;
}

function Grab({ onReady }: { onReady: (grab: () => { png: string; camera: number[] }) => void }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    onReady(() => {
      gl.render(scene, camera);
      return { png: gl.domElement.toDataURL("image/png"), camera: camera.position.toArray().map((n) => Math.round(n * 1000) / 1000) };
    });
  }, [gl, scene, camera, onReady]);
  return null;
}

export default function ModelViewer({ url, name, initial, onDone }: { url: string; name: string; initial: ModelView; onDone: (view: ModelView, png: string) => void }) {
  const [root, setRoot] = useState<THREE.Object3D | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<ModelView>({ wireframe: false, materials: true, opacity: 1, ...initial });
  const [spin, setSpin] = useState(false);
  const controls = useRef<OrbitImpl>(null);
  const grab = useRef<(() => { png: string; camera: number[] }) | null>(null);
  const ready = useMemo(() => (g: () => { png: string; camera: number[] }) => void (grab.current = g), []);

  useEffect(() => {
    let live = true;
    let made: THREE.Object3D | null = null;
    loadModel(url, name).then(
      (o) => {
        made = o;
        if (live) setRoot(o);
        else dispose(o);
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
      if (made) dispose(made);
    };
  }, [url, name]);

  const start = initial.camera?.length === 3 && initial.camera.every((n) => num(n) !== null) ? initial.camera : START.toArray();
  const reset = () => {
    setSpin(false);
    setView({ wireframe: false, materials: true, opacity: 1 });
    const c = controls.current;
    if (!c) return;
    c.target.set(0, 0, 0);
    c.object.position.copy(START);
    c.update();
  };
  const done = () => {
    const g = grab.current?.();
    if (g) onDone({ ...view, camera: g.camera }, g.png);
  };
  const Tool = ({ on, label, onClick, children }: { on?: boolean; label: string; onClick: () => void; children: React.ReactNode }) => (
    <button className={`rounded p-1.5 ${on ? "bg-raised text-accent" : "text-muted hover:text-fg"}`} title={label} aria-label={label} aria-pressed={on} onClick={onClick}>{children}</button>
  );

  return (
    <div className="nodrag nopan nowheel flex h-full flex-col" data-testid="model-viewer" data-ready={root ? "1" : "0"}>
      <div className="relative min-h-0 flex-1 bg-bg">
        {error ? (
          <div className="p-3 text-xs text-danger">This model could not be shown: {error}</div>
        ) : !root ? (
          <div className="p-3 text-xs text-muted">Loading model…</div>
        ) : (
          <Canvas resize={{ offsetSize: true }} frameloop={spin ? "always" : "demand"} dpr={[1, 2]} camera={{ position: start as [number, number, number], fov: 40, near: 0.01, far: 100 }}>
            <color attach="background" args={["#141414"]} />
            <ambientLight intensity={1.1} />
            <directionalLight position={[3, 5, 4]} intensity={2.2} />
            <directionalLight position={[-4, 2, -3]} intensity={0.8} />
            <Suspense fallback={null}>
              <Scene root={root} view={view} />
            </Suspense>
            <OrbitControls ref={controls} makeDefault autoRotate={spin} autoRotateSpeed={2.5} enableDamping={false} />
            <Grab onReady={ready} />
          </Canvas>
        )}
      </div>
      <div className="flex items-center gap-0.5 border-t border-line px-1 py-0.5">
        <Tool label="Reset view" onClick={reset}><RotateCcw className="h-3.5 w-3.5" /></Tool>
        <Tool label="Rotate" on={spin} onClick={() => setSpin((v) => !v)}><RotateCw className="h-3.5 w-3.5" /></Tool>
        <Tool label="Wireframe" on={!!view.wireframe} onClick={() => setView((v) => ({ ...v, wireframe: !v.wireframe }))}><Grid3x3 className="h-3.5 w-3.5" /></Tool>
        <Tool label="Original materials" on={view.materials !== false} onClick={() => setView((v) => ({ ...v, materials: v.materials === false }))}>{view.materials === false ? <Box className="h-3.5 w-3.5" /> : <Palette className="h-3.5 w-3.5" />}</Tool>
        <input type="range" min={0.1} max={1} step={0.05} value={view.opacity ?? 1} onChange={(e) => setView((v) => ({ ...v, opacity: Number(e.target.value) }))} className="mx-1 min-w-0 flex-1 accent-[#ffa047]" aria-label="Opacity" title={`Opacity ${Math.round((view.opacity ?? 1) * 100)} %`} />
        <Tool label="Keep this view" onClick={done}><Check className="h-3.5 w-3.5" /></Tool>
      </div>
    </div>
  );
}
