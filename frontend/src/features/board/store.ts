import { create } from "zustand";
import { ApiError, get as apiGet, post } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { toast } from "@/lib/stores";
import { DEFAULT_SIZE, diff, emptySnap, removeItems, type Card, type CardInfo, type CardType, type Group, type Snap, type Thread } from "./model";
import { tr } from "@/lib/i18n";

/** Board state. Every edit replaces the snapshot, so undo is "put the old snapshot back" and saving is
 *  "send the difference between what the server has and what is on screen". */

interface BoardPayload {
  case: string;
  revision: number;
  cards: Card[];
  groups: Group[];
  edges: Thread[];
  info: Record<string, CardInfo>;
}

export type SaveState = "saved" | "dirty" | "saving" | "error";

interface BoardStore {
  loaded: boolean;
  loadError: unknown;
  snap: Snap;
  info: Record<string, CardInfo>;
  past: Snap[];
  future: Snap[];
  save: SaveState;
  saveError: string;
  load: () => Promise<void>;
  /** leave the board: save what is pending, then forget it */
  leave: () => Promise<void>;
  /** one undoable edit; calls with the same `merge` key in a row are one undo step (typing, sliders) */
  commit: (fn: (s: Snap) => Snap, merge?: string) => void;
  undo: () => void;
  redo: () => void;
  flush: () => Promise<boolean>;
  refreshInfo: () => Promise<void>;
  /** add a card from another screen; waits its turn behind saves, and saves wait for it */
  send: (casePath: string, type: CardType, refId: number | null, data: Record<string, unknown>) => Promise<void>;
}

const HISTORY = 200;
const DELAY = 600;

let server: Snap = emptySnap(); // what the database holds
let revision = 0;
let caseKey = "";
let timer: ReturnType<typeof setTimeout> | undefined;
let running: Promise<boolean> | null = null;
let lastMerge = { key: "", at: 0 };
let generation = 0; // changes on every load / leave, so late answers for an old board are dropped

const byId = <T extends { id: string }>(rows: T[]) => Object.fromEntries(rows.map((r) => [r.id, r]));

export const useBoard = create<BoardStore>((set, get) => {
  const schedule = (ms = DELAY) => {
    clearTimeout(timer);
    timer = setTimeout(() => void get().flush(), ms);
  };
  const apply = (snap: Snap, extra: Partial<BoardStore>) => {
    set({ snap, save: "dirty", saveError: "", ...extra });
    schedule();
  };

  const fetchBoard = async () => {
    const gen = ++generation;
    clearTimeout(timer);
    set({ loaded: false, loadError: null });
    try {
      const b = await apiGet<BoardPayload>("/api/board");
      if (gen !== generation) return;
      server = { cards: byId(b.cards), groups: byId(b.groups), edges: byId(b.edges) };
      revision = b.revision;
      caseKey = b.case;
      set({ loaded: true, snap: server, info: b.info, past: [], future: [], save: "saved", saveError: "" });
    } catch (e) {
      if (gen === generation) set({ loadError: e });
    }
  };

  const saveLoop = async (): Promise<boolean> => {
    const gen = generation;
    for (;;) {
      // never compare against an unloaded (empty) board: that would look like "delete everything"
      if (!get().loaded) return true;
      const target = get().snap;
      const changes = diff(server, target);
      if (!changes) {
        if (gen === generation) set({ save: "saved", saveError: "" });
        return true;
      }
      set({ save: "saving" });
      try {
        const r = await post<{ revision: number; info: Record<string, CardInfo> }>("/api/board/changes", { case: caseKey, revision, ...changes });
        if (gen !== generation) return true;
        server = target;
        revision = r.revision;
        set((s) => ({ info: { ...s.info, ...r.info } }));
      } catch (e) {
        if (gen !== generation) return false;
        if (e instanceof ApiError && e.status === 409) {
          toast.error(tr("Board reloaded"), tr("{0}. The latest saved board is shown; your last unsaved edit was not kept.", errorMessage(e)));
          await fetchBoard();
          return false;
        }
        set({ save: "error", saveError: errorMessage(e) });
        if (e instanceof ApiError && e.status < 500) toast.error(tr("The board could not be saved"), errorMessage(e));
        // the server may only be restarting: keep the edits and try again
        if (!(e instanceof ApiError) || e.status >= 500) schedule(5000);
        return false;
      }
    }
  };

  return {
    loaded: false,
    loadError: null,
    snap: emptySnap(),
    info: {},
    past: [],
    future: [],
    save: "saved",
    saveError: "",

    load: async () => {
      if (running) await running; // e.g. the save started by leaving the page a moment ago
      // edits that could not be saved last time are still here: try again before replacing them
      if (get().loaded && diff(server, get().snap) && !(await get().flush()) && get().save === "error") return;
      await fetchBoard();
    },

    leave: async () => {
      const gen = generation;
      if (get().loaded && !(await get().flush()) && get().save === "error") {
        toast.error(tr("The board is not saved yet"), tr("Your last edits are kept while Trace stays open, and saving is tried again."));
        return;
      }
      if (gen !== generation) return; // opened again meanwhile
      generation++;
      clearTimeout(timer);
      set({ loaded: false, snap: emptySnap(), info: {}, past: [], future: [], save: "saved" });
    },

    commit: (fn, merge) => {
      const { snap, past, loaded } = get();
      if (!loaded) return;
      const next = fn(snap);
      if (next === snap) return;
      const joined = !!merge && merge === lastMerge.key && Date.now() - lastMerge.at < 1500 && past.length > 0;
      lastMerge = { key: merge ?? "", at: Date.now() };
      apply(next, { past: joined ? past : [...past.slice(-HISTORY + 1), snap], future: [] });
    },

    undo: () => {
      const { past, future, snap } = get();
      if (!past.length) return;
      lastMerge = { key: "", at: 0 };
      apply(past[past.length - 1], { past: past.slice(0, -1), future: [snap, ...future] });
    },

    redo: () => {
      const { past, future, snap } = get();
      if (!future.length) return;
      lastMerge = { key: "", at: 0 };
      apply(future[0], { past: [...past, snap], future: future.slice(1) });
    },

    flush: () => {
      clearTimeout(timer);
      // one save at a time; a save that is already running picks up newer edits itself
      running ??= saveLoop().finally(() => (running = null));
      return running;
    },

    refreshInfo: async () => {
      const gen = generation;
      try {
        const b = await apiGet<BoardPayload>("/api/board");
        if (gen === generation) set((s) => ({ info: { ...s.info, ...b.info } }));
      } catch {
        /* thumbnails only: the next load gets them */
      }
    },

    send: async (casePath, type, refId, data) => {
      while (running) await running;
      if (get().loaded && !(await get().flush())) throw new Error(tr("The board has unsaved changes"));
      while (running) await running;
      const gen = generation;
      const request = post<{ card: Card; info: Record<string, CardInfo>; revision: number }>("/api/board/send", { case: casePath, type, ref_id: refId, data, ...DEFAULT_SIZE[type] });
      const work = async (): Promise<boolean> => {
        const r = await request;
        if (gen !== generation || !get().loaded) return true; // the next load brings the card
        if (r.revision !== revision + 1) {
          // another window saved in between: adopting this number would hide its edits and later overwrite them
          await fetchBoard();
          return true;
        }
        const add = (s: Snap): Snap => ({ ...s, cards: { ...s.cards, [r.card.id]: r.card } });
        server = add(server);
        revision = r.revision;
        // earlier undo steps must not make the new card vanish
        set((s) => ({ snap: add(s.snap), past: s.past.map(add), future: s.future.map(add), info: { ...s.info, ...r.info } }));
        return saveLoop(); // edits made while the request was on its way
      };
      running = work().catch(() => false).finally(() => (running = null));
      await request;
      await running;
    },
  };
});

/** Which case the open board belongs to (copy / paste must not cross cases: the ids mean other items there). */
export const boardCase = () => caseKey;

export const patchCard = (id: string, data: Record<string, unknown>, merge?: string) =>
  useBoard.getState().commit((s) => (s.cards[id] ? { ...s, cards: { ...s.cards, [id]: { ...s.cards[id], data: { ...s.cards[id].data, ...data } } } } : s), merge);

export const deleteItems = (ids: { cards?: string[]; groups?: string[]; edges?: string[] }) => useBoard.getState().commit((s) => removeItems(s, ids));

/** Before the case is closed or changed: save what is pending. False (with a message) when that failed. */
export async function settleBoard(): Promise<boolean> {
  const b = useBoard.getState();
  if (!b.loaded || (await b.flush()) || useBoard.getState().save !== "error") return true;
  toast.error(tr("The board is not saved yet"), tr("Open the board, undo the last change, then try again."));
  return false;
}
