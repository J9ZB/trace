// Runs in its own JavaScript world next to the page (SPEC §13). The page cannot call it, and nothing it adds
// is part of a recorded page: stash() takes everything out before saving, back() puts it back.
(() => {
  if (window.top !== window || globalThis.traceBar) return;
  const words = globalThis.traceWords ?? {};
  const t = (s) => words[s] ?? s;
  const say = (m) => globalThis.traceSay(JSON.stringify(m));
  const host = document.createElement("trace-bar");
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :host { all: initial; position: fixed !important; z-index: 2147483647 !important; left: 50%; bottom: 14px; transform: translateX(-50%); }
    div { display: flex; align-items: center; gap: 6px; padding: 6px; border-radius: 10px; background: #1d0408; color: #fff;
          font: 500 14px/1.2 "Segoe UI", system-ui, sans-serif; box-shadow: 0 4px 18px rgba(0,0,0,.45); }
    button { font: inherit; color: #fff; background: #3a0d13; border: 1px solid #7a1220; border-radius: 6px; padding: 7px 12px; cursor: pointer; }
    button:hover { background: #5c0a12; }
    button:focus-visible { outline: 2px solid #ff4d4d; outline-offset: 2px; }
    button.main { background: #d7192a; border-color: #d7192a; color: #fff; }
    button.main:hover { background: #e62a3a; }
    button:disabled { opacity: .55; cursor: default; }
    span { padding: 0 6px; max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .small button:not(.fold), .small span { display: none; }
  `);
  root.adoptedStyleSheets = [sheet];
  const box = document.createElement("div");
  const text = document.createElement("span");
  if (words.Hide) box.dir = "rtl"; // the words are only sent when Trace is in Arabic
  const button = (label, title, fn, name = "") => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = title;
    b.className = name;
    b.addEventListener("mousedown", (e) => e.preventDefault()); // keeps the marked text marked
    b.addEventListener("click", (e) => e.isTrusted && fn());
    return b;
  };
  const mark = button(t("Highlight"), t("Save the selected text with the address and the time"), () => {
    const h = grab();
    if (h) say({ do: "highlight", ...h });
    else note(t("Select some text on the page first"));
  });
  const record = button(t("Save page"), t("Save this page as a picture, HTML and MHTML"), () => {
    busy(true);
    say({ do: "record" });
  }, "main");
  const fold = button(t("Hide"), t("Make this bar small"), () => {
    fold.textContent = box.classList.toggle("small") ? "Trace" : t("Hide");
  }, "fold");
  text.setAttribute("role", "status");
  box.append(mark, record, text, fold);
  root.append(box);

  let timer = 0;
  const note = (t, keep = false) => {
    clearTimeout(timer);
    text.textContent = t;
    if (!keep) timer = setTimeout(() => (text.textContent = ""), 5000);
  };
  const busy = (on) => {
    record.disabled = on;
    if (on) note(t("Saving this page…"), true);
  };

  const paint = new CSSStyleSheet();
  paint.replaceSync("::highlight(trace-marks) { background-color: #f2d94e; color: #141414; }");
  const zoomed = new CSSStyleSheet();
  const marks = new Highlight();
  let zoom = 1;
  const dress = () => {
    CSS.highlights.set("trace-marks", marks);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((s) => s !== paint && s !== zoomed), paint, zoomed];
  };
  const undress = () => {
    CSS.highlights.delete("trace-marks");
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== paint && s !== zoomed);
  };

  const grab = () => {
    const sel = getSelection();
    const value = sel?.toString().trim();
    if (!value || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    marks.add(r.cloneRange());
    dress();
    const near = (node, a, b) => (node.nodeType === Node.TEXT_NODE ? node.data.slice(a, b) : "");
    return {
      text: value.slice(0, 20000),
      before: near(r.startContainer, Math.max(0, r.startOffset - 120), r.startOffset),
      after: near(r.endContainer, r.endOffset, r.endOffset + 120),
    };
  };

  let hidden = false;
  const show = () => {
    if (!hidden && !host.isConnected && document.documentElement) document.documentElement.append(host);
  };
  const front = () => document.visibilityState === "visible" && document.hasFocus() && say({ do: "front" });
  addEventListener("focus", front);
  document.addEventListener("visibilitychange", front);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", show);
  else show();
  setInterval(show, 1500); // some pages throw away everything they did not make

  say({ do: "hello" });
  globalThis.traceBar = {
    note,
    busy,
    grab,
    zoom(z) {
      zoom = z;
      zoomed.replaceSync(z === 1 ? "" : `:root { zoom: ${z}; }`);
      dress();
    },
    stash() {
      hidden = true;
      host.remove();
      undress();
    },
    back() {
      hidden = false;
      show();
      if (zoom !== 1 || marks.size) dress();
    },
  };
})();
