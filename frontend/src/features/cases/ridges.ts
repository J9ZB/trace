/**
 * Ridge patterns: the home page's lamp picture and the small mark beside each case.
 * The shape comes from the case's folder path, so a case keeps its own mark. It is decoration, not evidence:
 * nothing about the case's contents can be read from it.
 */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Small seeded random generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Closed rings around (0, 0), bent more and more towards the outside, `gap` apart. One SVG path string per ring. */
export function ridges(key: string, rings: number, gap: number, points = 72): string[] {
  const r = random(hash(key));
  const waves = [2, 3, 5].map((n) => ({ n, phase: r() * Math.PI * 2, twist: (r() - 0.5) * 0.16, size: (0.1 + r() * 0.1) / n }));
  const stretch = 1.12 + r() * 0.3;
  const tilt = (r() - 0.5) * 1.2;
  return Array.from({ length: rings }, (_, k) => {
    const base = (k + 0.6) * gap;
    const bend = Math.min(1, k / 7);
    const at = (i: number): [number, number] => {
      const a = (i / points) * Math.PI * 2;
      const d = base * (1 + bend * waves.reduce((s, w) => s + w.size * Math.sin(w.n * a + w.phase + k * w.twist), 0));
      const x = d * Math.cos(a);
      const y = d * Math.sin(a) * stretch;
      return [x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)];
    };
    const p = Array.from({ length: points }, (_, i) => at(i));
    const mid = (i: number) => {
      const [a, b] = [p[i % points], p[(i + 1) % points]];
      return `${((a[0] + b[0]) / 2).toFixed(1)} ${((a[1] + b[1]) / 2).toFixed(1)}`;
    };
    return `M${mid(0)}${p.map((_, i) => `Q${p[(i + 1) % points].map((v) => v.toFixed(1)).join(" ")} ${mid(i + 1)}`).join("")}Z`;
  });
}

/** Gaps along each ring, so the lines break the way real ridges do. */
export function breaks(key: string, rings: number, gap: number): string[] {
  const r = random(hash(`${key}#`));
  return Array.from({ length: rings }, (_, k) => `${(gap * (6 + r() * 20 + k)).toFixed(0)} ${(gap * (0.7 + r() * 0.7)).toFixed(0)} ${(gap * (3 + r() * 9)).toFixed(0)} ${(gap * 0.8).toFixed(0)}`);
}
