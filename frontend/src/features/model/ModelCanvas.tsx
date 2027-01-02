import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei/core/OrbitControls";
import * as THREE from "three";
import type { OrbitControls as OrbitImpl } from "three-stdlib";
import { errorMessage } from "@/lib/format";
import { dispose, Grab, type GrabFn, type Light, Lights, loadModel, type ModelStats, type ModelView, Scene, Swing } from "./scene";
import { useSweep } from "./sweep";
import { tr, tx } from "@/lib/i18n";

export type Motion = "still" | "swing" | "spin";

const UP: [number, number, number] = [0, 1, 0];
/** Straight at the front, a little from above: a model made from a photo opens as the photo saw it. */
const FRONT = new THREE.Vector3(0.7, 0.65, 3.75);

/** The drawing part of the 3D window. Loaded only when a model is opened: the 3D library is large. */
export default function ModelCanvas({ url, name, view, motion, light, sweep, resets, onLoad, onPicture }: { url: string; name: string; view: ModelView; motion: Motion; light: Light; /** the glowing line runs over the model */ sweep: boolean; /** goes up by one to put the camera back */ resets: number; onLoad: (s: ModelStats) => void; /** gets one picture of the model, for the library */ onPicture?: (png: string) => void }) {
  const [root, setRoot] = useState<THREE.Object3D | null>(null);
  const [error, setError] = useState("");
  const controls = useRef<OrbitImpl>(null);
  const cb = useRef({ onLoad, onPicture });
  useEffect(() => void (cb.current = { onLoad, onPicture }));
  const ready = useCallback((grab: GrabFn) => cb.current.onPicture?.(grab().png), []);

  useEffect(() => {
    let live = true;
    let made: THREE.Object3D | null = null;
    loadModel(url, name).then(
      ({ root: o, stats }) => {
        if (!live) return dispose(o);
        made = o;
        setRoot(o);
        cb.current.onLoad(stats);
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
      if (made) dispose(made);
    };
  }, [url, name]);

  useEffect(() => {
    const c = controls.current;
    if (!resets || !c) return;
    c.target.set(0, 0, 0);
    c.object.position.copy(FRONT);
    c.update();
  }, [resets]);

  if (error) return <p className="p-6 text-sm text-danger" role="alert">{tx("This model could not be shown: {0}", error)}</p>;
  if (!root) return <p className="p-6 text-sm text-muted">{tr("Loading the model")}</p>;
  return (
    <Canvas flat resize={{ offsetSize: true }} frameloop={motion === "still" && !sweep ? "demand" : "always"} dpr={[1, 2]} camera={{ position: FRONT.toArray(), fov: 40, near: 0.01, far: 100 }} data-testid="model-canvas">
      <color attach="background" args={["#0b0909"]} />
      <Lights from={light} />
      <Swept root={root} view={view} on={sweep} />
      <Swing root={root} on={motion === "swing"} />
      <OrbitControls ref={controls} makeDefault autoRotate={motion === "spin"} autoRotateSpeed={2.5} enableDamping={false} />
      <Grab onReady={ready} />
    </Canvas>
  );
}

function Swept({ root, view, on }: { root: THREE.Object3D; view: ModelView; on: boolean }) {
  const half = useMemo(() => new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()).y / 2 + 0.05, [root]);
  const line = useSweep(on, UP, half, -half, 0.018);
  return <Scene root={root} view={view} sweep={line} />;
}
