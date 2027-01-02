import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { insideFile } from "@/features/board/model";
import { ask } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { drawSweep, type SweepLine } from "./sweep";

/** What the board card and the big 3D window share: reading a model file and drawing it. */

export interface ModelView {
  camera?: number[];
  wireframe?: boolean;
  materials?: boolean;
  opacity?: number;
}

export interface ModelStats {
  format: string;
  triangles: number;
  vertices: number;
  materials: number;
  textures: number;
}

export const PLAIN: ModelView = { wireframe: false, materials: true, opacity: 1 };
export const START = new THREE.Vector3(2.2, 1.6, 2.8);
const CLAY = "#cbbcb8";

export async function loadModel(url: string, name: string): Promise<{ root: THREE.Object3D; stats: ModelStats }> {
  const r = await ask(url);
  if (!r.ok) throw new Error(tr("The file could not be read ({0})", r.status));
  const buf = await r.arrayBuffer();
  const magic = new TextDecoder("latin1").decode(buf.slice(0, 4));
  let obj: THREE.Object3D;
  let format: string;
  if (magic === "glTF") {
    format = tr("GLB");
    obj = (await new GLTFLoader(new THREE.LoadingManager().setURLModifier(insideFile)).parseAsync(buf, "")).scene;
  } else if (magic.startsWith("ply")) {
    format = tr("PLY");
    const g = new PLYLoader().parse(buf);
    const coloured = g.hasAttribute("color");
    if (g.index) {
      if (!g.hasAttribute("normal")) g.computeVertexNormals();
      obj = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: coloured ? "#ffffff" : CLAY, vertexColors: coloured, side: THREE.DoubleSide, roughness: 0.8 }));
    } else obj = new THREE.Points(g, new THREE.PointsMaterial({ color: coloured ? "#ffffff" : "#ff4d4d", vertexColors: coloured, size: 2, sizeAttenuation: false }));
  } else {
    format = tr("OBJ");
    obj = new OBJLoader().parse(new TextDecoder().decode(buf));
    obj.traverse((o) => {
      if (o instanceof THREE.Mesh) o.material = new THREE.MeshStandardMaterial({ color: CLAY, vertexColors: o.geometry.hasAttribute("color"), side: THREE.DoubleSide, roughness: 0.8 });
    });
  }
  // centre the model and scale it by its diagonal, so any shape fits the view from every angle, whatever units the file uses
  const box = new THREE.Box3().setFromObject(obj);
  if (box.isEmpty() || !Number.isFinite(box.min.x + box.max.x)) throw new Error(tr("{0} contains no geometry", name));
  const size = box.getSize(new THREE.Vector3());
  const k = 2.6 / (size.length() || 1);
  const wrap = new THREE.Group();
  obj.position.sub(box.getCenter(new THREE.Vector3()));
  wrap.add(obj);
  wrap.scale.setScalar(k);
  return { root: wrap, stats: { format, ...count(wrap) } };
}

function texturesOf(m: THREE.Material): THREE.Texture[] {
  return Object.values(m).filter((v): v is THREE.Texture => v instanceof THREE.Texture);
}

export function count(root: THREE.Object3D): Omit<ModelStats, "format"> {
  let triangles = 0;
  let vertices = 0;
  const mats = new Set<THREE.Material>();
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh || o instanceof THREE.Points)) return;
    const g = o.geometry as THREE.BufferGeometry;
    const n = g.getAttribute("position")?.count ?? 0;
    vertices += n;
    if (o instanceof THREE.Mesh) triangles += Math.floor((g.index?.count ?? n) / 3);
    for (const m of [o.material as THREE.Material | THREE.Material[]].flat()) mats.add(m);
  });
  return { triangles, vertices, materials: mats.size, textures: new Set([...mats].flatMap(texturesOf)).size };
}

export function dispose(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    for (const mat of [m.material].flat()) {
      if (!mat) continue;
      texturesOf(mat).forEach((t) => t.dispose());
      mat.dispose();
    }
  });
}

export type Light = "even" | "left" | "right" | "above";
const FROM = { left: [-5, 1.5, 1.5], right: [5, 1.5, 1.5], above: [0, 6, 0.8] } as const;

/** Even light is together about pi on a side that faces you: such a side then shows the colours that are in the file.
 * Light from one side throws the small shapes into relief. Needs a `flat` canvas. */
export function Lights({ from = "even" }: { from?: Light }) {
  if (from !== "even") return (
    <>
      <ambientLight intensity={0.35} />
      <directionalLight position={[...FROM[from]]} intensity={4.2} />
    </>
  );
  return (
    <>
      <ambientLight intensity={1.7} />
      <directionalLight position={[2, 3, 5]} intensity={1.7} />
      <directionalLight position={[-4, 2, -3]} intensity={0.8} />
    </>
  );
}

export function Scene({ root, view, sweep }: { root: THREE.Object3D; view: ModelView; sweep?: SweepLine }) {
  const invalidate = useThree((s) => s.invalidate);
  const plain = useMemo(() => new THREE.MeshStandardMaterial({ color: CLAY, side: THREE.DoubleSide, roughness: 0.8 }), []);
  useEffect(() => () => plain.dispose(), [plain]);
  const originals = useRef(new Map<THREE.Mesh, THREE.Material | THREE.Material[]>());
  useEffect(() => {
    const kept = originals.current;
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh || o instanceof THREE.Points)) return;
      const key = o as THREE.Mesh;
      if (!kept.has(key)) kept.set(key, key.material);
      key.material = view.materials === false && o instanceof THREE.Mesh ? plain : kept.get(key)!;
      for (const mat of [key.material].flat()) {
        const op = view.opacity ?? 1;
        mat.transparent = op < 1;
        mat.opacity = op;
        mat.depthWrite = op >= 1;
        if ("wireframe" in mat) (mat as THREE.MeshStandardMaterial).wireframe = !!view.wireframe;
        if (sweep) drawSweep(mat, sweep);
        mat.needsUpdate = true;
      }
    });
    invalidate();
    // put the file's own materials back, so clearing up reaches them and their pictures
    return () => kept.forEach((m, mesh) => void (mesh.material = m));
  }, [root, view.materials, view.opacity, view.wireframe, plain, sweep, invalidate]);
  return <primitive object={root} />;
}

/** Turns the model a little to the left and right, so its depth shows while the front stays in view. */
export function Swing({ root, on }: { root: THREE.Object3D; on: boolean }) {
  const t = useRef(0);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    if (on) return;
    t.current = 0;
    root.rotation.y = 0;
    invalidate();
  }, [on, root, invalidate]);
  useFrame((_, dt) => {
    if (!on) return;
    t.current += Math.min(dt, 0.1);
    root.rotation.y = Math.sin(t.current * 1.1) * 0.6;
  });
  return null;
}

export type GrabFn = () => { png: string; camera: number[] };

export function Grab({ onReady }: { onReady: (grab: GrabFn) => void }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    onReady(() => {
      gl.render(scene, camera);
      return { png: gl.domElement.toDataURL("image/png"), camera: camera.position.toArray().map((n) => Math.round(n * 1000) / 1000) };
    });
  }, [gl, scene, camera, onReady]);
  return null;
}
