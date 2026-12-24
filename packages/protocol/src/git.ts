/**
 * Git errors, the Changes tab's writes (capability `git.write`), `git.watch`, `git.log`, and
 * `git.diff` with what an attributed one leaves out (ADR 0153); `git.status` and `git.show` stay
 * in `rpc.ts`.
 */
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { NotFound } from "./errors.ts";
import { BlobId, SessionId, TurnId } from "./ids.ts";
import { optionalArray, optionalNullable } from "./models.ts";

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  cwd: Schema.String,
  message: Schema.String,
}) {}

/** Paths relative to the repository's top level, as `git.status` reports them. */
const GitPaths = { cwd: Schema.String, paths: Schema.Array(Schema.String) };

/** Stages the paths' changes, deletions included (capability `git.write`). */
export const GitStage = Rpc.make("git.stage", {
  payload: GitPaths,
  success: Schema.Void,
  error: GitError,
});

/** Takes the paths out of the index, back to HEAD (capability `git.write`). */
export const GitUnstage = Rpc.make("git.unstage", {
  payload: GitPaths,
  success: Schema.Void,
  error: GitError,
});

/**
 * Puts tracked paths' unstaged changes back to the index's version (capability
 * `git.write`). Untracked files are the Client's to trash; they are refused here.
 */
export const GitDiscard = Rpc.make("git.discard", {
  payload: GitPaths,
  success: Schema.Void,
  error: GitError,
});

/** What `git.commit` streams: the hooks' output as it comes, then how it ended. */
export const GitCommitItem = Schema.TaggedUnion({
  Output: { text: Schema.String },
  Committed: { head: Schema.String },
  /** git (or a hook) refused; `Output` already carried why. */
  Failed: { exitCode: Schema.Int },
});

export type GitCommitItem = typeof GitCommitItem.Type;

/**
 * Commits the index with `message`, running the repository's hooks (capability
 * `git.write`). The commit runs to its end even when the stream is dropped.
 */
export const GitCommit = Rpc.make("git.commit", {
  payload: { cwd: Schema.String, message: Schema.String },
  success: GitCommitItem,
  error: GitError,
  stream: true,
});

/**
 * One item each time git's own state moves for `cwd`'s checkout: its index, HEAD, HEAD's reflog
 * or packed refs (capability `git.watch`). The working tree's edits come from `files.watch`.
 */
export const GitWatch = Rpc.make("git.watch", {
  payload: { cwd: Schema.String },
  success: Schema.Null,
  error: GitError,
  stream: true,
});

export class GitWatchRpcs extends RpcGroup.make(GitWatch) {}

/** One commit as `git.log` reads it; `date` is the author date, ISO-8601. */
export class GitLogCommit extends Schema.Class<GitLogCommit>("GitLogCommit")({
  sha: Schema.String,
  subject: Schema.String,
  /** The message after the subject line, trailing newlines trimmed; empty when there is none. */
  body: Schema.String,
  author: Schema.String,
  date: Schema.String,
}) {}

/** The most `git.log` answers in one call. */
export const MAX_GIT_LOG = 100;

/**
 * The newest `limit` commits reachable from HEAD at `cwd`, newest first (capability `git.log`);
 * empty on an unborn branch. Read-only: no hook or config command runs.
 */
export const GitLog = Rpc.make("git.log", {
  payload: {
    cwd: Schema.String,
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_GIT_LOG })),
  },
  success: Schema.Struct({ commits: Schema.Array(GitLogCommit) }),
  error: GitError,
});

export class GitLogRpcs extends RpcGroup.make(GitLog) {}

/**
 * How the branch stands against its upstream, beside `git.status`'s ahead and
 * behind (capability `git.sync`). Older Daemons leave it out.
 */
export const GitTracking = Schema.Struct({
  /** The upstream as git names it ("origin/main"); null when the branch has none. */
  upstream: Schema.NullOr(Schema.String),
  /** The upstream is configured but its branch is gone from the remote. */
  gone: Schema.Boolean,
  /** Where Publish branch pushes (origin, else the first remote); null with an upstream or no remote. */
  remote: Schema.NullOr(Schema.String),
});

export type GitTracking = typeof GitTracking.Type;

/**
 * What `git.sync` does. Pull follows the repository's pull.rebase / pull.ff and
 * is `--ff-only` when neither is set; push goes to the upstream, publish is
 * `push -u` to the remote; sync pulls, then pushes what's ahead. Never forced.
 */
export const GitSyncAction = Schema.Literals(["fetch", "pull", "push", "publish", "sync"]);

export type GitSyncAction = typeof GitSyncAction.Type;

/** Why a sync stopped, so the Client can say what to do next. */
export const GitSyncFailure = Schema.Literals([
  "no-remote",
  "no-upstream",
  "detached",
  /** Pull can't fast-forward and the repository sets no other way to pull. */
  "diverged",
  /** The remote refused a push that isn't a fast-forward. */
  "rejected",
  "conflicts",
  /** Pulling would overwrite uncommitted changes. */
  "local-changes",
  "auth",
  "network",
  "timeout",
  "failed",
]);

export type GitSyncFailure = typeof GitSyncFailure.Type;

export const GitSyncStep = Schema.Literals(["fetch", "pull", "push"]);

export type GitSyncStep = typeof GitSyncStep.Type;

/** What `git.sync` streams: each step as it starts, then how it ended. */
export const GitSyncItem = Schema.TaggedUnion({
  Step: { step: GitSyncStep, remote: Schema.String },
  Done: {},
  /** `output` is git's own words (its last lines). */
  Failed: { reason: GitSyncFailure, exitCode: Schema.NullOr(Schema.Int), output: Schema.String },
});

export type GitSyncItem = typeof GitSyncItem.Type;

/**
 * Fetches, pulls or pushes the branch checked out at `cwd` (capability
 * `git.sync`), never prompting for credentials. Closing the stream stops git.
 */
export const GitSync = Rpc.make("git.sync", {
  payload: { cwd: Schema.String, action: GitSyncAction },
  success: GitSyncItem,
  error: GitError,
  stream: true,
});

/**
 * Makes `path` a git repository with the Host's own git config, then an empty first commit so
 * Worktrees can branch from it (capability `git.init`). `head` is null, with git's words in
 * `note`, when git refused that commit (no identity set, say); the repository stays.
 */
export const GitInit = Rpc.make("git.init", {
  payload: { path: Schema.String },
  success: Schema.Struct({
    head: Schema.NullOr(Schema.String),
    note: Schema.NullOr(Schema.String),
  }),
  error: GitError,
});

export class GitWriteRpcs extends RpcGroup.make(
  GitInit,
  GitStage,
  GitUnstage,
  GitDiscard,
  GitCommit,
  GitSync
) {}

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
