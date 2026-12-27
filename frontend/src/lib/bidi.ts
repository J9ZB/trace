/**
 * Numbers, sizes, file names and coordinates read left to right, also on an Arabic page. Without help the browser shows
 * 640×480 as 480×640 there and -5 as 5-. Elements that hold only such text are marked, and index.css sets their direction.
 */
const ARABIC = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/;

export function readsLeftToRight(text: string): boolean {
  return /[A-Za-z0-9]/.test(text) && !ARABIC.test(text);
}

function mark(el: Element) {
  if (!el.firstChild) return;
  for (const c of el.childNodes) if (c.nodeType !== Node.TEXT_NODE) return el.removeAttribute("data-ltr");
  if (readsLeftToRight(el.textContent ?? "")) el.setAttribute("data-ltr", "");
  else el.removeAttribute("data-ltr");
}

export function watchDirection(root: Element) {
  new MutationObserver((list) => {
    const seen = new Set<Element>();
    for (const m of list) {
      const el = m.target.nodeType === Node.TEXT_NODE ? m.target.parentElement : (m.target as Element);
      if (el) seen.add(el);
      for (const n of m.addedNodes)
        if (n instanceof Element) {
          seen.add(n);
          n.querySelectorAll("*").forEach((x) => seen.add(x));
        }
    }
    seen.forEach(mark);
  }).observe(root, { childList: true, characterData: true, subtree: true });
}
