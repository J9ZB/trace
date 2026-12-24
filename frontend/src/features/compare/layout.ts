/** How picture B is laid over picture A, as a CSS matrix. Both pictures are measured in their own pixels. */

export interface Size {
  w: number;
  h: number;
}
export type Matrix = number[][];

/** B as large as fits inside A, in the middle. */
export function centred(a: Size, b: Size): Matrix {
  const k = Math.min(a.w / b.w, a.h / b.h);
  return [
    [k, 0, (a.w - k * b.w) / 2],
    [0, k, (a.h - k * b.h) / 2],
    [0, 0, 1],
  ];
}

/** The server measures both pictures from 0 to 1. */
export function toPixels(m: Matrix, a: Size, b: Size): Matrix {
  const to = [a.w, a.h, 1];
  const from = [1 / b.w, 1 / b.h, 1];
  return m.map((row, i) => row.map((v, j) => to[i] * v * from[j]));
}

/** CSS writes a matrix column by column and has a third dimension. */
export function css(m: Matrix): string {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  return `matrix3d(${[a, d, 0, g, b, e, 0, h, 0, 0, 1, 0, c, f, 0, i].join(",")})`;
}

export function place(m: Matrix, x: number, y: number): [number, number] {
  const w = m[2][0] * x + m[2][1] * y + m[2][2];
  return [(m[0][0] * x + m[0][1] * y + m[0][2]) / w, (m[1][0] * x + m[1][1] * y + m[1][2]) / w];
}
