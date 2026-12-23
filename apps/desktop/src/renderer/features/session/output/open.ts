/** The per-session open state of Output (`memory.ts`), in `localStorage`. */
import { Option, Schema } from "effect";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import {
  CLOSED,
  editOpens,
  type Memories,
  migrate,
  type OutputMemory,
  remember,
  toggled,
} from "./memory.ts";

const STORAGE_KEY = "polaris.output.open.v1";

const Persisted = Schema.Record(
  Schema.String,
  Schema.Struct({
    open: Schema.Boolean,
    toggled: Schema.Boolean,
    opened: Schema.optional(Schema.Boolean),
  })
);

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Persisted));

const storage = (): Storage | null =>
  "localStorage" in globalThis ? globalThis.localStorage : null;

const load = (): Memories => {
  try {
    const raw = storage()?.getItem(STORAGE_KEY) ?? null;

    return raw === null ? {} : migrate(Option.getOrElse(decode(raw), () => ({})));
  } catch {
    return {};
  }
};

const store = createStore<Memories>(load);

let saveTimer: ReturnType<typeof setTimeout> | null = null;

store.subscribe((state) => {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      storage()?.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Storage unavailable: Output still opens and closes, it just won't be remembered.
    }
  }, 300);
});

const update = (next: (memories: Memories) => Memories) => {
  const current = store.getState();
  const after = next(current);

  if (after !== current) store.setState(after, true);
};

export const useOutputOpen = (key: string): boolean =>
  useStore(store, (s) => (s[key] ?? CLOSED).open);

export const isOutputOpen = (key: string): boolean => (store.getState()[key] ?? CLOSED).open;

/** In a narrow window Output would open over the conversation, so only the user opens it. */
let covers = false;

export const setOutputCovers = (next: boolean) => {
  covers = next;
};

export const outputCovers = () => covers;

/** Nothing but the user opens Output: they closed it here, or it would cover the conversation. */
export const isOutputHeldClosed = (key: string): boolean => {
  const entry = store.getState()[key] ?? CLOSED;

  return (entry.toggled || covers) && !entry.open;
};

/** The user opened or closed Output: remembered, and edits no longer open it. */
export const setOutputOpen = (key: string, open: boolean) =>
  update((memories) => toggled(memories, key, open));

/** The session's first edit opens Output, once, unless the user chose or it would cover Intent. */
export const openForEdit = (key: string) => {
  if (!covers) update((memories) => editOpens(memories, key));
};

/** Output's open state now, for a preview to put back (`restoreOutput`). */
export type { OutputMemory } from "./memory.ts";

export const outputMemory = (key: string): OutputMemory => store.getState()[key] ?? CLOSED;

/** Opens Output for a preview without counting it as the user's choice. */
export const openForPreview = (key: string) =>
  update((memories) => remember(memories, key, { ...(memories[key] ?? CLOSED), open: true }));

/** Puts Output back as it was before a preview opened it. */
export const restoreOutput = (key: string, was: OutputMemory) =>
  update((memories) => remember(memories, key, was));
