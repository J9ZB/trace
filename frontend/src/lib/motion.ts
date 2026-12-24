/** True when Windows (or the browser) asks for less movement. CSS handles itself; this is for movement made in code. */
export const lessMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Length of a movement in ms: the given time, or none at all when less movement is asked for. */
export const moveMs = (ms: number): number => (lessMotion() ? 0 : ms);
