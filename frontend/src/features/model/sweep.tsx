import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";

/** A glowing line that runs over a 3D surface. It follows every bump, so the shape shows even where all is one colour. */
export interface SweepLine {
  at: { value: number };
  on: { value: number };
  /** the direction it runs in */
  along: THREE.Vector3;
  width: number;
}

const marked = new WeakMap<THREE.Material, SweepLine>();

/** Teaches a material to draw the line. The line is light that is added; what lies near it turns red first, or white would hide it. */
export function drawSweep(mat: THREE.Material, line: SweepLine) {
  if (marked.get(mat) === line) return;
  marked.set(mat, line);
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { sweepAt: line.at, sweepOn: line.on, sweepAlong: { value: line.along }, sweepWidth: { value: line.width } });
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nuniform vec3 sweepAlong;\nvarying float vSweep;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvSweep = dot((modelMatrix * vec4(transformed, 1.0)).xyz, sweepAlong);");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float sweepAt;\nuniform float sweepOn;\nuniform float sweepWidth;\nvarying float vSweep;")
      .replace("#include <opaque_fragment>", `#include <opaque_fragment>
        float away = abs(vSweep - sweepAt) / sweepWidth;
        gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * vec3(1.0, 0.1, 0.06), sweepOn * exp(-away * 0.55));
        gl_FragColor.rgb += sweepOn * (vec3(1.0, 0.75, 0.6) * exp(-away * away * 6.0) + vec3(1.0, 0.07, 0.04) * 0.75 * exp(-away * 0.55));`);
  };
  mat.customProgramCacheKey = () => "sweep";
  mat.needsUpdate = true;
}

/** Moves the line there and back between `from` and `to`, in about six seconds. */
export function useSweep(on: boolean, along: [number, number, number], from: number, to: number, width: number): SweepLine {
  const [x, y, z] = along;
  const line = useMemo<SweepLine>(() => ({ at: { value: from }, on: { value: 0 }, along: new THREE.Vector3(x, y, z), width }), [x, y, z, from, width]);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    line.on.value = on ? 1 : 0;
    invalidate();
  }, [on, line, invalidate]);
  useFrame(({ clock }) => {
    if (on) line.at.value = from + (to - from) * (0.5 - 0.5 * Math.cos(clock.elapsedTime * 1.05));
  });
  return line;
}
