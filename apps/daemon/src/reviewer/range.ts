/**
 * What a Risk Summary covers: the commits (or trees) to diff, the directory
 * holding them, and the key it is cached under (ENG-185: per repo, merge base
 * and head). A pull request reads its Review Checkout; Agent Session Turns
 * read their checkpoints; "only the new changes" diffs from the interdiff.
 */
import {
  type AgentSession,
  GitError,
  NotFound,
  type ReviewCheckoutId,
  ReviewSubject,
  ReviewPrompt,
  repoKey,
  type RiskSummary,
  RiskSummaryKey,
  type SessionId,
  type Turn,
  type TurnId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { type Attribution, attributeTurns } from "../git/attribution/index.ts";
import { findRepoRoot } from "../git/git.ts";
import { interruptibleGit, interruptibleGitPromise } from "../git/interrupt.ts";
import { checkoutGit } from "../git/review/refs.ts";
import { ReviewCheckoutGit } from "../services.ts";
import { EventStore } from "../store/EventStore.ts";
import { composeTurns, type TurnCommits } from "./compose.ts";
import type { RulesMode } from "../rules/index.ts";

export interface ReviewRange {
  readonly key: RiskSummaryKey;
  readonly workspaceId: WorkspaceId;
  /** Where git and the Reviewer run: the Review Checkout, or the session's directory. */
  readonly cwd: string;
  /** What the diff starts from: the merge base, a Turn's before-checkpoint, or the interdiff's tree. */
  readonly base: string;
  readonly head: string;
  /** The real merge base, recorded on the checkout once reviewed. */
  readonly mergeBase: string;
  readonly mode: RulesMode;
  readonly checkoutId: ReviewCheckoutId | null;
  /**
   * Where `.gitattributes` and `.polaris/review.md` decide generated files: a PR's merge
   * base, so a PR can't hide its own code; null (the working tree) for an Agent Session.
   */
  readonly rulesAt: string | null;
  /** "Pull request #12", or the session's title. */
  readonly title: string;
  /** For Agent Sessions: the Turns' prompts, in order. */
  readonly prompts: ReadonlyArray<string>;
  readonly promptViews: ReadonlyArray<ReviewPrompt>;
  /**
   * What the summary doesn't cover, as a user reads it: why "only the new changes" fell back to a
   * full one, or that files the session didn't change were left out.
   */
  readonly note: string | null;
}

const gitError = (cwd: string) => (cause: { readonly message: string }) =>
  new GitError({ cwd, message: cause.message });

const commitOf = (cwd: string, ref: string) =>
  interruptibleGit({
    try: () => checkoutGit(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]),
    catch: (cause) => new GitError({ cwd, message: String(cause) }),
  });

const pullRequestRange = Effect.fn("pullRequestRange")(function* (
  subject: Extract<ReviewSubject, { _tag: "PullRequest" }>,
  checkoutId: ReviewCheckoutId | null,
  since: string | null
) {
  const store = yield* EventStore;
  const git = yield* ReviewCheckoutGit;
  const model = yield* store.model;
  const checkout = checkoutId === null ? undefined : model.reviewCheckouts.get(checkoutId);
  const workspace = checkout && model.workspaces.get(checkout.workspaceId);

  if (checkout === undefined || workspace === undefined) {
    return yield* new NotFound({ what: "review checkout", id: checkoutId ?? "none" });
  }

  if (checkout.head === null || checkout.mergeBase === null) {
    return yield* new GitError({
      cwd: checkout.path,
      message: "The Review Checkout isn't checked out yet",
    });
  }

  const full: ReviewRange = {
    key: RiskSummaryKey.make({
      repo: repoKey(subject.pullRequest.repo),
      mergeBase: checkout.mergeBase,
      head: checkout.head,
      since: null,
    }),
    workspaceId: checkout.workspaceId,
    cwd: checkout.path,
    base: checkout.mergeBase,
    head: checkout.head,
    mergeBase: checkout.mergeBase,
    mode: "history",
    checkoutId: checkout.id,
    rulesAt: checkout.mergeBase,
    title: `Pull request #${subject.pullRequest.number}`,
    prompts: [],
    promptViews: [],
    note: null,
  };

  if (since === null || since === checkout.head) return full;

  const interdiff = yield* git
    .interdiff({
      repoPath: workspace.path,
      reviewed: since,
      reviewedBase: checkout.reviewedMergeBase ?? checkout.mergeBase,
      head: checkout.head,
      base: checkout.latestBase || checkout.mergeBase,
    })
    .pipe(Effect.mapError(gitError(checkout.path)));

  if (interdiff.from === null) return { ...full, note: interdiff.reason };

  const incremental: ReviewRange = {
    ...full,
    key: RiskSummaryKey.make({
      repo: full.key.repo,
      mergeBase: interdiff.from,
      head: full.key.head,
      since,
    }),
    base: interdiff.from,
    mode: "snapshot",
  };

  return incremental;
});

const inRange = (
  turns: ReadonlyArray<Turn>,
  first: TurnId | null,
  last: TurnId | null
): ReadonlyArray<Turn> => {
  const start = first === null ? 0 : turns.findIndex((t) => t.id === first);
  const end = last === null ? turns.length - 1 : turns.findIndex((t) => t.id === last);

  return start === -1 || end === -1 ? [] : turns.slice(start, end + 1);
};

/** What the panel shows of the Turns when others worked in the checkout meanwhile (ADR 0153). */
const ownChange = Effect.fn("ownChange")(function* (
  session: AgentSession,
  covered: ReadonlyArray<Turn>,
  cwd: string,
  ends: { readonly before: string; readonly after: string }
) {
  const store = yield* EventStore;
  const [first, last] = [covered[0], covered.at(-1)];

  if (first === undefined || last === undefined) return null;

  return yield* attributeTurns(
    store,
    { sessionId: session.id, firstTurnId: first.id, lastTurnId: last.id },
    // The session's directory names its files; a Review Checkout stands in once it's gone.
    interruptibleGitPromise(async () => (await findRepoRoot(session.cwd)) ?? cwd).pipe(
      Effect.map((root) => ({ root, ...ends }))
    )
  ).pipe(
    Effect.mapError((cause) => new GitError({ cwd: session.cwd, message: errorMessage(cause) }))
  );
});

const OTHERS_NOTE =
  "Covers only this session’s changes. Other files changed in the checkout meanwhile.";

/**
 * What names the change in the key. The session's own part can change after a summary is cached
 * (another's evidence arrives), so its key starts from that part, not from the checkpoint.
 */
const startOf = Effect.fn("startOf")(function* (own: Attribution, after: string) {
  const { shownFrom } = yield* Effect.promise(() => import("../git/attribution/trees.ts"));

  return yield* interruptibleGit({
    try: () => shownFrom(own.root, after, own),
    catch: (cause) => new GitError({ cwd: own.root, message: errorMessage(cause) }),
  });
});

const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const sessionRange = Effect.fn("sessionRange")(function* (
  subject: Extract<ReviewSubject, { _tag: "SessionTurns" }>,
  checkoutId: ReviewCheckoutId | null
) {
  const store = yield* EventStore;
  const model = yield* store.model;
  const record = model.sessions.get(subject.sessionId);
  const workspace = record && model.workspaces.get(record.session.workspaceId);

  if (record === undefined || workspace === undefined) {
    return yield* new NotFound({ what: "session", id: subject.sessionId });
  }

  const turns = yield* store
    .readTurns({ sessionId: subject.sessionId, beforeIndex: null, limit: null })
    .pipe(Effect.mapError(gitError(record.session.cwd)));

  const covered = inRange(turns, subject.firstTurnId, subject.lastTurnId).filter(
    (t) => t.status !== "working"
  );

  const before = covered[0]?.checkpointBefore ?? null;
  const after = covered.at(-1)?.checkpointAfter ?? null;

  if (before === null || after === null) {
    return yield* new NotFound({ what: "turn checkpoints", id: subject.sessionId });
  }

  const checkout = checkoutId === null ? undefined : model.reviewCheckouts.get(checkoutId);
  const cwd = checkout?.path ?? record.session.cwd;
  const first = yield* commitOf(cwd, before);
  const last = yield* commitOf(cwd, after);
  const commits: Array<TurnCommits> = [];

  for (const turn of covered) {
    if (turn.checkpointBefore === null || turn.checkpointAfter === null) continue;
    commits.push({
      before: yield* commitOf(cwd, turn.checkpointBefore),
      after: yield* commitOf(cwd, turn.checkpointAfter),
    });
  }

  const own = yield* ownChange(record.session, covered, cwd, { before: first, after: last });

  // The Turns' own changes, not first-before..last-after: commits between Turns stay out.
  const change =
    own ??
    (yield* interruptibleGit({
      try: () => composeTurns(cwd, commits),
      catch: (cause) => new GitError({ cwd, message: String(cause) }),
    }));

  const items = yield* store
    .readTurnItems({ turnIds: covered.map((turn) => turn.id), upTo: model.sequence })
    .pipe(Effect.mapError(gitError(cwd)));

  const promptViews = covered.map((turn) => {
    const files = new Set(
      (items.get(turn.id) ?? []).flatMap((item) =>
        Predicate.isTagged(item, "FileChange") ? item.changes.map((change) => change.path) : []
      )
    );

    return ReviewPrompt.make({ turnIndex: turn.index, prompt: turn.prompt, files: files.size });
  });

  const start = own === null ? first : yield* startOf(own, last);

  const range: ReviewRange = {
    key: RiskSummaryKey.make({ repo: workspace.path, mergeBase: start, head: last, since: null }),
    workspaceId: workspace.id,
    cwd,
    base: change.base,
    head: change.head,
    mergeBase: first,
    mode: "snapshot",
    checkoutId: checkout?.id ?? null,
    rulesAt: null,
    title: record.session.title,
    prompts: covered.map((t) => t.prompt),
    promptViews,
    note: own === null || own.others.length === 0 ? null : OTHERS_NOTE,
  };

  return range;
});

export const resolveRange = (
  subject: ReviewSubject,
  checkoutId: ReviewCheckoutId | null,
  since: string | null
): Effect.Effect<ReviewRange, NotFound | GitError, EventStore | ReviewCheckoutGit> =>
  ReviewSubject.match(subject, {
    PullRequest: (pr) => pullRequestRange(pr, checkoutId, since),
    SessionTurns: (turns) => sessionRange(turns, checkoutId),
  });

/** What a summary reviewed: its range again, or its key's trees once that range covers other files. */
export const reviewedRange = (summary: Pick<RiskSummary, "subject" | "checkoutId" | "key">) =>
  Effect.map(
    resolveRange(summary.subject, summary.checkoutId, summary.key.since),
    (range): ReviewRange =>
      range.key.head === summary.key.head && range.key.mergeBase !== summary.key.mergeBase
        ? { ...range, key: summary.key, base: summary.key.mergeBase, head: summary.key.head }
        : range
  );

/** The session a SessionTurns subject reviews, else null. */
export const reviewedSessionOf = (subject: ReviewSubject): SessionId | null =>
  ReviewSubject.match(subject, {
    PullRequest: () => null,
    SessionTurns: ({ sessionId }) => sessionId,
  });
