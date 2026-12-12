/**
 * A diff tab's content, kept live: read again whenever git's view of the Workspace moves
 * (each burst of file or git state changes, and each stage or unstage, refreshes it:
 * explorer/data/fetch.ts), as git now sees the file (`liveTarget`). While the Host is away
 * the last diff stays, and an unchanged reread changes nothing.
 */
import { useWorkerPool } from "@pierre/diffs/react";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useApp } from "../../../../shell/hooks.ts";
import { explorerKey, useExplorerState } from "../../explorer/data/store.ts";
import { pairOf } from "../model/content.ts";
import { type DiffState, diffViewOf, type ReadDiff, type ReadEvent } from "../model/read.ts";
import type { DiffTarget } from "../model/target.ts";
import { type ComposedDiff, composeDiff } from "./compose.ts";
import { loadSides } from "./load.ts";
import { liveTarget } from "./openChanges.ts";
import { readKey, reads } from "./reads.ts";
import { type SyntaxResult, syntaxPatch } from "./syntax.ts";

export type { DiffState } from "../model/read.ts";

export { forgetDiffReads } from "./reads.ts";

/** A syntax-aware diff slower than this (a big file's highlight) shows the line diff first. */
const EARLY_MS = 300;

/** A token match that hasn't answered by now is given up: the line diff stays. */
export const SYNTAX_DEADLINE_MS = 20_000;

const GAVE_UP: SyntaxResult = { kind: "line", reason: "failed" };

/** `work`'s answer, or `fallback` once `ms` pass without one. */
export const withDeadline = <A>(work: Promise<A>, ms: number, fallback: A): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const late = new Promise<A>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });

  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

const ready = (composed: ComposedDiff): ReadDiff => ({
  kind: "ready",
  key: composed.diff.cacheKey ?? "",
  composed,
});

const load = async (
  target: DiffTarget,
  syntax: boolean,
  pool: ReturnType<typeof useWorkerPool>,
  early: (diff: ReadDiff) => void
): Promise<ReadDiff> => {
  const sides = await loadSides(target);
  const pair = pairOf(sides.old, sides.new);

  if (pair.kind !== "text") return pair;

  if (!syntax) return ready(composeDiff(target, pair.old, pair.new, null));

  const timer = setTimeout(() => {
    const byLine = composeDiff(target, pair.old, pair.new, null);

    early(ready({ ...byLine, fallback: "pending" }));
  }, EARLY_MS);

  try {
    const patch = await withDeadline(
      syntaxPatch(pool, target.path, pair.old, pair.new),
      SYNTAX_DEADLINE_MS,
      GAVE_UP
    );

    return ready(composeDiff(target, pair.old, pair.new, patch));
  } finally {
    clearTimeout(timer);
  }
};

export const useDiff = (target: DiffTarget, syntax: boolean): DiffState => {
  const pool = useWorkerPool();
  const git = useExplorerState(explorerKey(target.hostKey, target.workspaceId)).git;
  const now = useMemo(() => liveTarget(target, git), [target, git]);

  const connected = useApp(
    (s) => s.hosts.find((h) => h.key === target.hostKey)?.status.state === "connected"
  );

  const key = readKey(target);
  const snapshot = useSyncExternalStore(reads.subscribe, () => reads.get(key));

  useEffect(() => {
    // `now` changes with each new status: the files may have moved.
    if (!connected) return undefined;
    let live = true;
    const send = (event: ReadEvent) => live && reads.send(key, event);

    send({ type: "start" });

    load(now, syntax, pool, (diff) => send({ type: "early", diff }))
      .then((diff) => send({ type: "loaded", diff }))
      .catch((cause: unknown) =>
        send({ type: "failed", message: cause instanceof Error ? cause.message : String(cause) })
      );

    return () => {
      live = false;
    };
  }, [now, key, syntax, connected, pool]);

  return diffViewOf(snapshot, connected);
};
