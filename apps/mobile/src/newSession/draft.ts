/**
 * A new session's prompt drafts, one per Host and Workspace, kept on this phone until the first
 * send: a new session has no id yet, so the Host's per-session drafts (continuity.saveDraft) can't
 * hold them.
 */
import { useEffect, useRef, useState } from "react";
import { draftStore } from "./draftStore.ts";
import { type DraftStore, draftWriter, placeKey } from "./draftWriter.ts";
import type { Target } from "./model.ts";

export type { DraftStore } from "./draftWriter.ts";

/** The phone's own store; loaded on first use, as its module needs the native app. */
const secureDraftStore = draftStore(() => import("expo-secure-store"));

export type DraftStatus = "saved" | "saving" | "idle";

export interface Draft {
  readonly text: string;
  readonly setText: (text: string) => void;
  /** "saved" once the latest non-empty text is written. */
  readonly status: DraftStatus;
  /** Forgets this place's draft (after the first send). */
  readonly clear: () => Promise<void>;
}

/** The draft of the chosen Host and Workspace; switching place keeps the last one's draft. */
export const useDraft = (target: Target | null, store: DraftStore = secureDraftStore): Draft => {
  const key = target === null ? null : placeKey(target);
  const hostId = target?.hostId ?? null;
  const workspaceId = target?.workspaceId ?? null;
  const [text, setTextState] = useState("");
  const [status, setStatus] = useState<DraftStatus>("idle");
  const latest = useRef<{ key: string | null; text: string }>({ key, text: "" });

  const [writer] = useState(() =>
    draftWriter(store, (savedAt, saved) => {
      // Newer typing keeps "saving" until its own write lands.
      if (placeKey(savedAt) === latest.current.key && saved === latest.current.text)
        setStatus(saved.trim() === "" ? "idle" : "saved");
    })
  );

  useEffect(() => {
    latest.current = { key, text: "" };
    setTextState("");
    setStatus("idle");

    if (hostId === null || workspaceId === null) return;
    const mark = latest.current;

    void writer.flush().then(() =>
      store.load({ hostId, workspaceId }).then((saved) => {
        // Typing (or another place) since the switch wins over the stored draft.
        if (saved === null || latest.current !== mark) return;
        latest.current = { key, text: saved };
        setTextState(saved);
        setStatus("saved");
      })
    );
  }, [key, hostId, workspaceId, store, writer]);

  useEffect(() => () => void writer.flush(), [writer]);

  return {
    text,
    status,
    setText: (next) => {
      latest.current = { key, text: next };
      setTextState(next);

      if (target === null) return;
      setStatus(next.trim() === "" ? "idle" : "saving");
      writer.write(target, next);
    },
    clear: async () => {
      latest.current = { key, text: "" };
      setTextState("");
      setStatus("idle");

      if (target !== null) await writer.clear(target);
    },
  };
};
