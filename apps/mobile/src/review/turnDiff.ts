/**
 * A Turn's diff as a Host answers it (`git.diff`, attributed: ADR 0153): the files its Agent
 * Session changed, parsed by Pierre's patch parser, and what else changed in a shared checkout.
 */
import { GitDiffSpec, type OtherChanges, type SessionId, type TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import type { LiveHost } from "../runtime/hostConnection.ts";
import type { DiffFileInput } from "./diffRows.ts";
import { parsePatch } from "./patch.ts";

export interface TurnDiff {
  readonly files: ReadonlyArray<DiffFileInput>;
  /** Null when no other Agent Session shared the checkout, or on an older Daemon. */
  readonly others: OtherChanges | null;
}

export interface TurnRef {
  readonly cwd: string;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
}

/** The answer itself, for its counts; its patch stays a blob until it is taken. */
export const askTurnDiff = (live: Pick<LiveHost, "client">, { cwd, sessionId, turnId }: TurnRef) =>
  live.client["git.diff"]({
    cwd,
    spec: GitDiffSpec.cases.Turn.make({ sessionId, turnId, attributed: true }),
  });

const decoder = new TextDecoder();

const countLines = (hunks: DiffFileInput["diff"]["hunks"]) => ({
  added: hunks.reduce((n, h) => n + h.additionLines, 0),
  removed: hunks.reduce((n, h) => n + h.deletionLines, 0),
});

export const loadTurnDiff = Effect.fnUntraced(function* (
  live: Pick<LiveHost, "client" | "blobs">,
  turn: TurnRef
) {
  const answer = yield* askTurnDiff(live, turn);
  const bytes = yield* live.blobs.take(answer.blobId);
  const index = new Map((answer.fileIndex ?? []).map((f) => [f.path, f]));

  const files = parsePatch(decoder.decode(bytes)).map((diff): DiffFileInput => {
    const entry = index.get(diff.name);
    const counted = countLines(diff.hunks);

    return {
      diff,
      added: entry?.additions ?? counted.added,
      removed: entry?.deletions ?? counted.removed,
      alsoChangedBy: entry?.alsoChangedBy,
    };
  });

  return { files, others: answer.otherChanges ?? null } satisfies TurnDiff;
});
