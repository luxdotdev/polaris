/**
 * Handlers for `git.*`: status, diff, show, log, and the Changes tab's writes. The
 * transport mounts this layer next to the other partial handler layers.
 */
import { WorkingTreeFallback } from "./diffScope.ts";
import {
  type ChangedBy,
  DiffFile,
  GitCommit,
  GitCommitItem,
  GitDiff,
  GitDiscard,
  GitError,
  GitInit,
  GitLog,
  GitLogCommit,
  GitShow,
  GitStage,
  GitStatus,
  GitStatusEntry,
  GitSync,
  GitSyncItem,
  GitUnstage,
  GitWatch,
  NotFound,
} from "@polaris/protocol";
import { Cause, Effect, Match, Option, Queue, Stream } from "effect";
import { RpcGroup } from "effect/rpc";
import { BlobChannel } from "../services.ts";
import { RequestShare } from "../shares/connection.ts";
import { EventStore } from "../store/EventStore.ts";
import { ReadContent, toContent } from "../files/fs.ts";
import { generatedPaths } from "../reviewer/generated.ts";
import type { AttributedDiffOptions, Attribution, TurnsDiff } from "./attribution/index.ts";
import { computeDiff, DiffNotFound, type DiffResult, type DiffSpec, turnsOf } from "./diff.ts";
import { GitCommandError } from "./git.ts";
import { finishingGit, interruptibleGit, interruptibleGitPromise } from "./interrupt.ts";
import { gitLog } from "./log.ts";
import { showFile } from "./show.ts";
import { gitStatus, type Status } from "./status.ts";
import { publishRemoteAt, runSync, type SyncEvent } from "./sync.ts";
import { watchGit } from "./watch.ts";
import {
  commit,
  type CommitEvent,
  discardPaths,
  initRepository,
  stagePaths,
  unstagePaths,
} from "./write.ts";

export class GitRpcs extends RpcGroup.make(
  GitInit,
  GitStatus,
  GitDiff,
  GitShow,
  GitStage,
  GitUnstage,
  GitDiscard,
  GitCommit,
  GitWatch,
  GitSync,
  GitLog
) {}

const gitError = (cwd: string) => (cause: unknown) =>
  new GitError({ cwd, message: cause instanceof Error ? cause.message : String(cause) });

export const handleGitStatus = Effect.fn("git.status")(function* ({
  cwd,
  ignored,
}: typeof GitStatus.payloadSchema.Type) {
  const status = yield* interruptibleGit({
    try: () => gitStatus(cwd, { ignored: ignored === true }),
    catch: gitError(cwd),
  });

  const tracking = yield* interruptibleGitPromise(() => trackingOf(cwd, status));

  return {
    branch: status.branch,
    head: status.head,
    ahead: status.ahead,
    behind: status.behind,
    entries: status.entries.map((entry) => new GitStatusEntry(entry)),
    tracking,
  };
});

/** `tracking` (capability `git.sync`): asks git for the remotes only when there's no upstream to sync with. */
const trackingOf = async (cwd: string, status: Status) => ({
  upstream: status.upstream,
  gone: status.upstreamGone,
  remote:
    status.upstream === null || status.upstreamGone
      ? await publishRemoteAt(cwd).catch(() => null)
      : null,
});

type Named = (by: ReadonlyArray<ChangedBy>) => ReadonlyArray<ChangedBy>;

/** The file index with each file's `generated` verdict; null where it couldn't be read. */
const indexWithGenerated = async (
  diff: DiffResult,
  own: Attribution | null,
  named: Named
): Promise<ReadonlyArray<DiffFile>> => {
  const { index } = diff;

  const generated = await generatedPaths({
    root: diff.root,
    at: diff.rulesAt,
    repo: diff.root,
    paths: index.map((file) => file.path),
  }).catch(() => null);

  return index.map((file) => {
    const by = own?.shared.get(file.path) ?? own?.shared.get(file.oldPath ?? file.path);

    const entry = {
      path: file.path,
      oldPath: file.oldPath,
      status: file.status,
      offset: file.offset,
      length: file.length,
      additions: file.additions,
      deletions: file.deletions,
      binary: file.binary,
      generated: generated?.has(file.path) ?? null,
    };

    return new DiffFile(by === undefined ? entry : { ...entry, alsoChangedBy: named(by) });
  });
};

/** What an attributed diff left out is listed this far, and counted past it. */
const MAX_OTHERS_LISTED = 500;

/** A Teammate's Share covers this Agent Session only: others' names and files stay out. */
const whatElse = ({ base, head, others }: Attribution, shared: boolean) => {
  const files = shared ? [] : others.slice(0, MAX_OTHERS_LISTED);

  return {
    trees: { base, head },
    otherChanges: { files, more: others.length - files.length },
  };
};

const unnamed: Named = () => [{ sessionId: null, title: "" }];

/**
 * A Teammate's diff is always attributed, whatever its Client asked for, and refused when it
 * can't be: the rest of the checkout isn't shared (ADR 0153).
 */
const readDiff = (
  store: EventStore["Service"] | null,
  cwd: string,
  spec: DiffSpec,
  options: AttributedDiffOptions
): Effect.Effect<TurnsDiff, unknown> => {
  const turns = turnsOf(spec);
  const teammate = options.teammate === true;

  if (teammate && (store === null || turns === null))
    return Effect.fail(new Error("Only a diff of the shared session's own changes can be read"));

  return store !== null && turns !== null && (teammate || turns.attributed === true)
    ? Effect.flatMap(
        // Loaded with the first diff that asks for it: start-up doesn't pay for it.
        Effect.promise(() => import("./attribution/index.ts")),
        ({ attributedDiff }) => attributedDiff(store, cwd, turns, options)
      )
    : interruptibleGit({
        try: async () => ({ diff: await computeDiff(cwd, spec, options), own: null }),
        catch: (cause) => cause,
      });
};

const notFoundOr = (cwd: string) => (cause: unknown) =>
  cause instanceof DiffNotFound
    ? new NotFound({ what: cause.what, id: cause.id })
    : gitError(cwd)(cause);

/** For a Teammate: git's own words can name files their Share doesn't cover. */
const withoutPaths = (cwd: string) => (cause: unknown) =>
  notFoundOr(cwd)(
    cause instanceof GitCommandError ? new Error("git couldn't read this diff") : cause
  );

/** `store` tells whose changes are whose; without it a diff holds everything that changed. */
export const handleGitDiff = Effect.fn("git.diff")(function* (
  { cwd, spec }: typeof GitDiff.payloadSchema.Type,
  store: EventStore["Service"] | null = null
) {
  const workingTree = yield* WorkingTreeFallback;
  const shared = Option.isSome(yield* Effect.serviceOption(RequestShare));

  const { diff, own } = yield* readDiff(store, cwd, spec, { workingTree, teammate: shared }).pipe(
    Effect.mapError(shared ? withoutPaths(cwd) : notFoundOr(cwd))
  );

  const fileIndex = yield* interruptibleGitPromise(() =>
    indexWithGenerated(diff, own, shared ? unnamed : (by) => by)
  );

  const blobs = yield* BlobChannel;
  const blobId = yield* blobs.offer(diff.bytes);

  const answer: typeof GitDiff.successSchema.Type = {
    blobId,
    size: diff.bytes.byteLength,
    files: diff.files,
    fileIndex,
  };

  const attributed: typeof answer = own === null ? answer : { ...answer, ...whatElse(own, shared) };

  return attributed;
});

export const handleGitShow = Effect.fn("git.show")(function* ({
  cwd,
  revision,
  path,
}: typeof GitShow.payloadSchema.Type) {
  const file = yield* interruptibleGit({
    try: () => showFile(cwd, revision, path),
    catch: notFoundOr(cwd),
  });

  const content = toContent(file.mimeType, file.bytes);

  if (ReadContent.$is("Inline")(content)) {
    return { size: file.size, mimeType: file.mimeType, content };
  }

  const blobs = yield* BlobChannel;
  const blobId = yield* blobs.offer(file.bytes);

  return { size: file.size, mimeType: file.mimeType, content: { _tag: "Blob" as const, blobId } };
});

export const handleGitLog = Effect.fn("git.log")(function* ({
  cwd,
  limit,
}: typeof GitLog.payloadSchema.Type) {
  const commits = yield* interruptibleGit({ try: () => gitLog(cwd, limit), catch: gitError(cwd) });

  return { commits: commits.map((c) => new GitLogCommit(c)) };
});

const pathsWith =
  (name: string, write: (cwd: string, paths: ReadonlyArray<string>) => Promise<void>) =>
  ({ cwd, paths }: typeof GitStage.payloadSchema.Type) =>
    // Index and work tree writes: an interrupt lets them finish.
    finishingGit({ try: () => write(cwd, paths), catch: gitError(cwd) }).pipe(
      Effect.withSpan(name)
    );

export const handleGitInit = ({ path }: typeof GitInit.payloadSchema.Type) =>
  finishingGit({ try: () => initRepository(path), catch: gitError(path) }).pipe(
    Effect.withSpan("git.init")
  );

export const handleGitStage = pathsWith("git.stage", stagePaths);

export const handleGitUnstage = pathsWith("git.unstage", unstagePaths);

export const handleGitDiscard = pathsWith("git.discard", discardPaths);

const commitItem = (event: CommitEvent): GitCommitItem => {
  if (event.kind === "output") return GitCommitItem.cases.Output.make({ text: event.text });

  if (event.kind === "committed") return GitCommitItem.cases.Committed.make({ head: event.head });

  return GitCommitItem.cases.Failed.make({ exitCode: event.exitCode });
};

/** The commit runs in a promise of its own, so closing the stream never stops git midway. */
export const handleGitCommit = ({ cwd, message }: typeof GitCommit.payloadSchema.Type) =>
  Stream.callback<GitCommitItem, GitError>((queue) =>
    Effect.sync(() => {
      commit(cwd, message, (event) => Queue.offerUnsafe(queue, commitItem(event))).then(
        () => Queue.endUnsafe(queue),
        (cause: unknown) => Queue.failCauseUnsafe(queue, Cause.fail(gitError(cwd)(cause)))
      );
    })
  );

const syncItem = (event: SyncEvent): GitSyncItem =>
  Match.value(event).pipe(
    Match.discriminatorsExhaustive("kind")({
      step: ({ step, remote }) => GitSyncItem.cases.Step.make({ step, remote }),
      done: () => GitSyncItem.cases.Done.make({}),
      failed: ({ reason, exitCode, output }) =>
        GitSyncItem.cases.Failed.make({ reason, exitCode, output }),
    })
  );

/** Closing the stream (Cancel, or the Client going away) kills the git step that's running. */
export const handleGitSync = ({ cwd, action }: typeof GitSync.payloadSchema.Type) =>
  Stream.callback<GitSyncItem, GitError>((queue) =>
    Effect.gen(function* () {
      const stop = new AbortController();

      yield* Effect.addFinalizer(() => Effect.sync(() => stop.abort()));
      runSync(cwd, action, (event) => Queue.offerUnsafe(queue, syncItem(event)), {
        signal: stop.signal,
      }).then(
        () => Queue.endUnsafe(queue),
        (cause: unknown) => Queue.failCauseUnsafe(queue, Cause.fail(gitError(cwd)(cause)))
      );
    })
  );

/**
 * Requires `BlobChannel` per request: when the transport provides it per
 * connection through an RpcMiddleware, the handler picks that one up.
 */
export const GitRpcsLive = GitRpcs.toLayer(
  Effect.map(EventStore, (store) =>
    GitRpcs.of({
      "git.status": handleGitStatus,
      "git.diff": (payload) => handleGitDiff(payload, store),
      "git.show": handleGitShow,
      "git.init": handleGitInit,
      "git.stage": handleGitStage,
      "git.unstage": handleGitUnstage,
      "git.discard": handleGitDiscard,
      "git.commit": handleGitCommit,
      "git.watch": ({ cwd }) => watchGit(cwd),
      "git.sync": handleGitSync,
      "git.log": handleGitLog,
    })
  )
);
