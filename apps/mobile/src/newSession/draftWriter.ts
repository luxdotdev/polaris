/** A new session's drafts as data: one per Host and Workspace, written after a pause. */
import type { Target } from "./model.ts";

/** Typing pauses this long before the draft is written. */
export const SAVE_DELAY_MS = 500;

export interface DraftStore {
  /** This place's draft; null without one. */
  readonly load: (target: Target) => Promise<string | null>;
  /** Empty text forgets this place's draft. */
  readonly save: (target: Target, text: string) => Promise<void>;
}

/** A place's whole ids as one string, which no other place shares. */
export const placeKey = ({ hostId, workspaceId }: Target): string =>
  JSON.stringify([hostId, workspaceId]);

export interface DraftWriter {
  /** Writes `text` as `target`'s once typing pauses; a pending write to another place goes first. */
  readonly write: (target: Target, text: string) => void;
  /** Writes what is pending now. */
  readonly flush: () => Promise<void>;
  /** Drops a pending write to `target` and forgets its draft. */
  readonly clear: (target: Target) => Promise<void>;
}

/** `onSaved` hears each write that landed, with the text it wrote. */
export const draftWriter = (
  store: DraftStore,
  onSaved: (target: Target, text: string) => void,
  delayMs = SAVE_DELAY_MS
): DraftWriter => {
  let pending: {
    readonly target: Target;
    readonly text: string;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;

  const flush = async () => {
    if (pending === null) return;
    const { target, text, timer } = pending;

    clearTimeout(timer);
    pending = null;
    await store.save(target, text);
    onSaved(target, text);
  };

  return {
    write: (target, text) => {
      if (pending !== null && placeKey(pending.target) !== placeKey(target)) void flush();

      if (pending !== null) clearTimeout(pending.timer);
      pending = { target, text, timer: setTimeout(() => void flush(), delayMs) };
    },
    flush,
    clear: async (target) => {
      if (pending !== null && placeKey(pending.target) === placeKey(target)) {
        clearTimeout(pending.timer);
        pending = null;
      }

      await store.save(target, "");
    },
  };
};
