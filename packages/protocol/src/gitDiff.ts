/**
 * `git.diff`: what it compares, its patch's file index, and what an attributed diff of an
 * Agent Session's Turns leaves out because others changed it (ADR 0153).
 */
import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { NotFound } from "./errors.ts";
import { GitError } from "./git.ts";
import { BlobId, SessionId, TurnId } from "./ids.ts";
import { optionalArray, optionalNullable } from "./models.ts";

/**
 * True: leave out what the Turns' own Agent Session didn't change when others worked in its
 * checkout meanwhile, and answer `otherChanges` (ADR 0153). A Client that doesn't show those
 * leaves it unset and gets everything that changed; an older Daemon ignores it.
 */
const attributed = Schema.optionalKey(Schema.Boolean);

/** What `git.diff` compares. */
export const GitDiffSpec = Schema.TaggedUnion({
  WorkingTree: { base: Schema.NullOr(Schema.String) },
  Turn: { sessionId: SessionId, turnId: TurnId, attributed },
  Range: { base: Schema.String, head: Schema.String },
  /**
   * A contiguous run of an Agent Session's Turns (capability `git.diff-turns`):
   * the first one's before-checkpoint to the last one's after-checkpoint.
   */
  Turns: { sessionId: SessionId, firstTurnId: TurnId, lastTurnId: TurnId, attributed },
});

export type GitDiffSpec = typeof GitDiffSpec.Type;

export const DiffFileStatus = Schema.Literals([
  "added",
  "modified",
  "deleted",
  "renamed",
  "copied",
  "mode-changed",
]);

export type DiffFileStatus = typeof DiffFileStatus.Type;

/** An Agent Session that changed a file; its id is null and its title empty for a Teammate. */
export const ChangedBy = Schema.Struct({
  sessionId: Schema.NullOr(SessionId),
  title: Schema.String,
});

export type ChangedBy = typeof ChangedBy.Type;

/** A file that changed during the Turns but isn't in their diff: `by` is empty when nothing explains it. */
export const OtherChange = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(["added", "modified", "deleted"]),
  by: Schema.Array(ChangedBy),
});

export type OtherChange = typeof OtherChange.Type;

/** What an attributed `git.diff` left out; `more` counts the files past the listed ones. */
export const OtherChanges = Schema.Struct({
  files: Schema.Array(OtherChange),
  more: Schema.Int,
});

export type OtherChanges = typeof OtherChanges.Type;

/** One file of a `git.diff` patch: where its bytes are, so a Client can parse files in batches. */
export class DiffFile extends Schema.Class<DiffFile>("DiffFile")({
  /** The new path (the old one for a deletion). */
  path: Schema.String,
  /** Set for renames and copies. */
  oldPath: Schema.NullOr(Schema.String),
  status: DiffFileStatus,
  /** Byte offset of its `diff --git` line in the patch, and its length in bytes. */
  offset: Schema.Int,
  length: Schema.Int,
  additions: Schema.Int,
  deletions: Schema.Int,
  binary: Schema.Boolean,
  generated: optionalNullable(Schema.Boolean), // Generated or lockfile; null: older Daemon.
  /** Other Agent Sessions that changed it too, when the changes can't be told apart (ADR 0153). */
  alsoChangedBy: Schema.optionalKey(Schema.Array(ChangedBy)),
}) {}

/** A unified diff; delivered as a blob because diffs can be very large. */
export const GitDiff = Rpc.make("git.diff", {
  payload: {
    cwd: Schema.String,
    spec: GitDiffSpec,
  },
  success: Schema.Struct({
    blobId: BlobId,
    size: Schema.Int,
    files: Schema.Int,
    /** Each file in patch order (capability `git.diff-files`; empty from older Daemons). */
    fileIndex: optionalArray(DiffFile),
    /** Set when the spec asked for `attributed` and another Agent Session shared the checkout. */
    otherChanges: Schema.optionalKey(OtherChanges),
    /** The trees an attributed diff compares when they aren't the Turns' checkpoints, for `git.show`. */
    trees: Schema.optionalKey(Schema.Struct({ base: Schema.String, head: Schema.String })),
  }),
  error: Schema.Union([GitError, NotFound]),
});
