import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei/core/OrbitControls";
import * as THREE from "three";
import type { OrbitControls as OrbitImpl } from "three-stdlib";
import { Box, Check, Grid3x3, Palette, RotateCcw, RotateCw } from "lucide-react";
import { errorMessage } from "@/lib/format";
import { dispose, Grab, type GrabFn, Lights, loadModel, type ModelView, PLAIN, Scene, START } from "@/features/model/scene";
import { num } from "./model";
import { tr, tx } from "@/lib/i18n";

/** A model on a board card: turn it, choose how it looks, keep that view as the card's picture. */
export default function ModelViewer({ url, name, initial, onDone }: { url: string; name: string; initial: ModelView; onDone: (view: ModelView, png: string) => void }) {
  const [root, setRoot] = useState<THREE.Object3D | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<ModelView>({ ...PLAIN, ...initial });
  const [spin, setSpin] = useState(false);
  const controls = useRef<OrbitImpl>(null);
  const grab = useRef<GrabFn | null>(null);
  const ready = useMemo(() => (g: GrabFn) => void (grab.current = g), []);

  useEffect(() => {
    let live = true;
    let made: THREE.Object3D | null = null;
    loadModel(url, name).then(
      ({ root: o }) => {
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
    setView(PLAIN);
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
          <div className="p-3 text-xs text-danger">{tx("This model could not be shown: {0}", error)}</div>
        ) : !root ? (
          <div className="p-3 text-xs text-muted">{tr("Loading model…")}</div>
        ) : (
          <Canvas flat resize={{ offsetSize: true }} frameloop={spin ? "always" : "demand"} dpr={[1, 2]} camera={{ position: start as [number, number, number], fov: 40, near: 0.01, far: 100 }}>
            <color attach="background" args={["#0b0909"]} />
            <Lights />
            <Suspense fallback={null}>
              <Scene root={root} view={view} />
            </Suspense>
            <OrbitControls ref={controls} makeDefault autoRotate={spin} autoRotateSpeed={2.5} enableDamping={false} />
            <Grab onReady={ready} />
          </Canvas>
        )}
      </div>
      <div className="flex items-center gap-0.5 border-t border-line px-1 py-0.5">
        <Tool label={tr("Reset view")} onClick={reset}><RotateCcw className="h-3.5 w-3.5" /></Tool>
        <Tool label={tr("Rotate")} on={spin} onClick={() => setSpin((v) => !v)}><RotateCw className="h-3.5 w-3.5" /></Tool>
        <Tool label={tr("Wireframe")} on={!!view.wireframe} onClick={() => setView((v) => ({ ...v, wireframe: !v.wireframe }))}><Grid3x3 className="h-3.5 w-3.5" /></Tool>
        <Tool label={tr("Original materials")} on={view.materials !== false} onClick={() => setView((v) => ({ ...v, materials: v.materials === false }))}>{view.materials === false ? <Box className="h-3.5 w-3.5" /> : <Palette className="h-3.5 w-3.5" />}</Tool>
        <input type="range" min={0.1} max={1} step={0.05} value={view.opacity ?? 1} onChange={(e) => setView((v) => ({ ...v, opacity: Number(e.target.value) }))} className="mx-1 min-w-0 flex-1 accent-[var(--color-accent)]" aria-label={tr("Opacity")} title={tr("Opacity {0} %", Math.round((view.opacity ?? 1) * 100))} />
        <Tool label={tr("Keep this view")} onClick={done}><Check className="h-3.5 w-3.5" /></Tool>
      </div>
    </div>
  );
}
