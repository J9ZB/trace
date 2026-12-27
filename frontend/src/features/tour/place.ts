export interface Box { left: number; top: number; width: number; height: number }

const GAP = 14;

/** Where the card goes: below what is lit, else above, else beside it, else in its lower corner. Always on the screen. */
export function placeCard(lit: Box, card: { width: number; height: number }, screen: { width: number; height: number }, rtl: boolean): { left: number; top: number } {
  const clamp = (v: number, size: number, max: number) => Math.max(GAP, Math.min(v, max - size - GAP));
  const start = rtl ? lit.left + lit.width - card.width : lit.left;
  const at = (left: number, top: number) => ({ left: clamp(left, card.width, screen.width), top: clamp(top, card.height, screen.height) });
  if (lit.top + lit.height + 2 * GAP + card.height <= screen.height) return at(start, lit.top + lit.height + GAP);
  if (lit.top - 2 * GAP - card.height >= 0) return at(start, lit.top - GAP - card.height);
  const [after, before] = [lit.left + lit.width + GAP, lit.left - GAP - card.width];
  for (const left of rtl ? [before, after] : [after, before]) if (left >= GAP && left + card.width + GAP <= screen.width) return at(left, lit.top);
  return at(rtl ? lit.left + 2 * GAP : lit.left + lit.width - card.width - 2 * GAP, lit.top + lit.height - card.height - 2 * GAP);
}

/** The visible part of an element, a little larger than it is. */
export function visibleBox(r: Box, screen: { width: number; height: number }, pad = 6): Box | null {
  const left = Math.max(4, r.left - pad), top = Math.max(4, r.top - pad);
  const right = Math.min(screen.width - 4, r.left + r.width + pad), bottom = Math.min(screen.height - 4, r.top + r.height + pad);
  return right - left > 20 && bottom - top > 20 ? { left, top, width: right - left, height: bottom - top } : null;
}
