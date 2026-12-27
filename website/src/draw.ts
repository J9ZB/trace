/** Small drawings for the clue buttons, so nobody has to know what a "type G" socket is. The sockets match the ones in the program. */
const hole = (x: number, y: number, r = 3.2) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const slot = (x: number, y: number, w: number, h: number, turn = 0) => `<rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" rx=".8" transform="rotate(${turn} ${x} ${y})"/>`;
const SOCKETS: Record<string, string> = {
  A: slot(15, 20, 3, 10) + slot(25, 20, 3, 10),
  C: hole(13.5, 20, 2.8) + hole(26.5, 20, 2.8),
  E: hole(20, 11, 2.6) + hole(12.5, 22) + hole(27.5, 22) + '<circle cx="20" cy="11" r="1.1" fill="#efe6dd"/>',
  F: hole(12.5, 20) + hole(27.5, 20) + slot(20, 5.6, 7, 3.4) + slot(20, 34.4, 7, 3.4),
  G: slot(20, 11.5, 4, 9) + slot(11.5, 26, 8, 4) + slot(28.5, 26, 8, 4),
  I: slot(13, 16, 3.2, 10, 30) + slot(27, 16, 3.2, 10, -30) + slot(20, 28, 3.2, 9),
  J: hole(11, 18.5, 2.8) + hole(29, 18.5, 2.8) + hole(20, 24, 2.8),
};
const road = (line: string) => `<rect x="3" y="3" width="34" height="34" rx="4" fill="#5a5556"/><path d="M20 5v30" stroke="${line}" stroke-width="4" stroke-dasharray="7 4.5"/>`;
const OTHERS: Record<string, string> = {
  "warn:triangle": '<path d="M20 6 36 34H4z" fill="#fff" stroke="#d3242c" stroke-width="4.5" stroke-linejoin="round"/>',
  "warn:diamond": '<rect x="8" y="8" width="24" height="24" rx="2.5" transform="rotate(45 20 20)" fill="#f6c31c" stroke="#1a1414" stroke-width="1.8"/>',
  "line:white": road("#fff"),
  "line:yellow": road("#f6c31c"),
};

export function picture(kind: string, value: string): string {
  const inside = kind === "plug"
    ? `${"CEF".includes(value) ? '<circle cx="20" cy="20" r="18" fill="#efe6dd"/>' : '<rect x="3" y="3" width="34" height="34" rx="5" fill="#efe6dd"/>'}<g fill="#1a1414">${SOCKETS[value]}</g>`
    : OTHERS[`${kind}:${value}`];
  return inside ? `<svg viewBox="0 0 40 40" aria-hidden="true">${inside}</svg>` : "";
}
