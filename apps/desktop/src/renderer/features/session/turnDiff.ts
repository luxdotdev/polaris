/**
 * Fetching a Turn's diff (`git.diff` with the Turn spec, or Turns for a shown Turn the
 * Harness continued, `model/turnGroups.ts`) and parsing it, with
 * a cache so reopening a session paints its last diff at once. A Turn still
 * in flight diffs against the working tree, so it's fetched again as it goes.
 */
import type { GitDiffSpec, OtherChanges, SessionId } from "@polaris/protocol";
import { Data, Predicate } from "effect";
import { useEffect, useState } from "react";
import { type DiffFile, parseUnifiedDiff } from "./model/diff.ts";
import { withAlsoChanged } from "./model/otherChanges.ts";
import { polaris } from "../bridge.ts";
import type { TurnView } from "../../store/sessionModel.ts";
import type { TurnSpan } from "./model/turnGroups.ts";
import type { HostView } from "../../../shared/api.ts";
import { hasCapability, useHost } from "./hooks.ts";
import { useApp, useConnection } from "../../shell/hooks.ts";
import { workspacePathMissing } from "./workspacePresence.ts";

export type DiffState =
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready";
      readonly files: ReadonlyArray<DiffFile>;
      /** What else changed meanwhile, in a checkout the session shares; null when it was alone. */
      readonly others: OtherChanges | null;
    }
  | { readonly kind: "too-large"; readonly bytes: number }
  | { readonly kind: "error"; readonly code: string; readonly message: string };

/** A new Worktree exists a moment after its session starts; until then git finds no repository. */
const RETRIES = 5;

const RETRY_MS = 1000;

const retryable = (state: DiffState) =>
  state.kind === "error" && /not a git repository/i.test(state.message);

/** Past this, parsing on the main thread would drop frames; Review (Pierre) takes over. */
const MAX_BYTES = 4 * 1024 * 1024;

const cache = new Map<string, DiffState>();

const Specs = Data.taggedEnum<GitDiffSpec>();

/** One Turn's spec, or the run from the span's first Turn's checkpoint to its last's. */
export const spanSpec = (sessionId: SessionId, span: TurnSpan): GitDiffSpec =>
  span.first === span.last
    ? Specs.Turn({ sessionId, turnId: span.first, attributed: true })
    : Specs.Turns({
        sessionId,
        firstTurnId: span.first,
        lastTurnId: span.last,
        attributed: true,
      });

/** A span of several Turns needs `git.diff-turns`; older Daemons answer it with an error. */
export const spanDiffable = (span: TurnSpan, host: HostView | undefined) =>
  span.first === span.last || hasCapability(host, "git.diff-turns");

const UNSUPPORTED: DiffState = {
  kind: "error",
  code: "Unsupported",
  message: "Update the daemon on this host to see this turn's changes",
};

const load = async (
  hostKey: string,
  cwd: string,
  sessionId: SessionId,
  span: TurnSpan
): Promise<DiffState> => {
  const result = await polaris().request("git.diff", {
    hostKey,
    cwd,
    spec: spanSpec(sessionId, span),
  });

  if (!result.ok) return { kind: "error", ...result.error };
  const { bytes, fileIndex, otherChanges } = result.value;

  if (bytes.byteLength > MAX_BYTES) return { kind: "too-large", bytes: bytes.byteLength };

  const files = parseUnifiedDiff(new TextDecoder().decode(bytes));

  return {
    kind: "ready",
    files: withAlsoChanged(files, fileIndex ?? []),
    others: otherChanges ?? null,
  };
};

/** The span's diff; `revision` changes when it may have (the Turns' status, their file changes). */
export const useTurnDiff = (
  hostKey: string,
  cwd: string,
  sessionId: SessionId,
  span: TurnSpan | null,
  revision: string
): DiffState => {
  const first = span?.first ?? null;
  const last = span?.last ?? null;
  const host = useHost(hostKey);
  const unsupported = span !== null && !spanDiffable(span, host);
  const app = useConnection().store;
  const missing = useApp((s) => workspacePathMissing(s, hostKey, cwd));

  const key =
    first === null || last === null
      ? ""
      : `${hostKey}\u0000${sessionId}\u0000${first}\u0000${last}`;

  const [state, setState] = useState<{ key: string; value: DiffState } | null>(null);

  useEffect(() => {
    if (first === null || last === null || unsupported || missing) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A retry may fire after the Host marks the Workspace missing but before React cleans up.
    const canRead = () => live && !workspacePathMissing(app.getState(), hostKey, cwd);

    const read = async (attempt: number) => {
      if (!canRead()) return;
      const value = await load(hostKey, cwd, sessionId, { first, last });

      if (!canRead()) return;

      if (retryable(value) && attempt < RETRIES) {
        timer = setTimeout(() => void read(attempt + 1), RETRY_MS);

        return;
      }

      cache.set(key, value);
      setState({ key, value });
    };

    void read(0);

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [app, hostKey, cwd, sessionId, first, last, key, revision, unsupported, missing]);

  if (unsupported) return UNSUPPORTED;

  if (state?.key === key) return state.value;

  return cache.get(key) ?? { kind: "loading" };
};

/**
 * When a Turn's diff may have changed: its status and checkpoint, its file
 * changes, and, while it has no `after` checkpoint (it diffs the working
 * tree), every burst of file changes under its cwd (`files` from `useFilesTick`).
 */
export const diffRevision = (view: TurnView, files: number) => {
  const edits = view.items
    .filter((i) => Predicate.isTagged(i, "FileChange"))
    .map((i) => i.status)
    .join(",");

  const live = view.turn.checkpointAfter === null ? files : "";

  return `${view.turn.status}:${view.turn.checkpointAfter ?? ""}:${edits}:${live}`;
};

/** A shown Turn's `diffRevision`: any of its Turns' may change what the span's diff shows. */
export const spanRevision = (views: ReadonlyArray<TurnView>, files: number) =>
  views.map((view) => diffRevision(view, files)).join("|");
