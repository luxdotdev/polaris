import type {
  Attempt,
  Claim,
  Constellation,
  LogbookEntry,
  SessionId,
  TaskDefinition,
} from "@polaris/protocol";
import { Effect, Match, Predicate } from "effect";
import { workerBrief } from "../../harness/constellation/index.ts";
import type { AssignmentClaim, WorkerSelection } from "../../harness/constellation/worker.ts";
import { EventStore, type ProtectTransfer } from "../../store/EventStore.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { firstTurnDigest } from "../delivery/logbook.ts";
import { PRIVATE_RESULT_WITHHELD, withholdTransfer } from "../delivery/privateResults.ts";
import type { LogbookEvent } from "../logbook/fold.ts";
import { acceptedDependencyClaims, effectiveDeps } from "../parents.ts";
import { sessionRestartNote } from "../restartNote.ts";
import { mergeFirst, reviewFeedback } from "./feedback.ts";

type Sources = ReadonlyArray<SessionId>;

const localWorker = (graph: Constellation, attempt: Attempt | undefined): Sources =>
  attempt?.hostId === graph.hostId ? [attempt.sessionId] : [];

type GraphEvent<Tag extends LogbookEvent["event"]["_tag"]> = Extract<
  LogbookEvent["event"],
  { _tag: Tag }
>;

const reviewSources = (record: ConstellationRecord, e: GraphEvent<"AttemptRejected">) => {
  if (e.by === "user" || e.actor != null) return [];

  if (e.by !== "inspector") return [record.graph.leadSessionId];
  const inspector = record.graph.attempts.find((a) => a.id === e.attemptId)?.inspection;

  return inspector == null ? undefined : [inspector.sessionId];
};

const settlementSources = (graph: Constellation, e: GraphEvent<"AttemptSettled">): Sources => {
  const worker = localWorker(
    graph,
    graph.attempts.find((a) => a.id === e.attemptId)
  );

  return e.outcome === "failed" ? worker : [...worker, graph.leadSessionId];
};

const entrySources = (
  record: ConstellationRecord,
  event: LogbookEvent["event"],
  row: LogbookEntry
) => {
  const { graph } = record;

  const worker = (id: Attempt["id"] | null) =>
    localWorker(
      graph,
      graph.attempts.find((a) => a.id === id)
    );

  const inspector = (id: Attempt["id"]) => graph.attempts.find((a) => a.id === id)?.inspection;

  return Match.value(event).pipe(
    Match.tag("OperatorMessageSent", (e) => {
      if (e.by === "user" || e.actor != null) return [];

      if (e.by === "lead") return [graph.leadSessionId];
      const navigator = graph.navigatorSessionId;

      if (e.by === "navigator") return navigator == null ? undefined : [navigator];

      return navigator == null ? [graph.leadSessionId] : [graph.leadSessionId, navigator];
    }),
    Match.tag("LogbookNoted", (e) => {
      if (e.author === "lead") return [graph.leadSessionId];

      return e.author === "worker" ? worker(e.attemptId) : [];
    }),
    Match.tag("AttemptRejected", (e) => reviewSources(record, e)),
    Match.tag("ClaimHandedUp", () => [graph.leadSessionId]),
    Match.tag("InspectionRecorded", (e) => {
      const source = inspector(e.attemptId);

      return source == null ? undefined : [source.sessionId];
    }),
    Match.tag("AttemptSettled", (e) => settlementSources(graph, e)),
    Match.tag("NotificationQueued", () => worker(row.attemptId)),
    Match.orElse(() => [])
  );
};

interface FeedbackSources {
  review?: Sources | undefined;
  settlement?: Sources | undefined;
}

const attribution = (taskId: Attempt["taskId"], previousId: Attempt["id"] | undefined) => {
  const rows = new Map<LogbookEntry["id"], Sources | undefined>();
  const feedback: FeedbackSources = {};

  return {
    rows,
    feedback,
    observe: (
      record: ConstellationRecord,
      { event }: LogbookEvent,
      entries: ReadonlyArray<LogbookEntry>
    ) => {
      for (const row of entries)
        if (row.taskId === taskId && row.text.trim() !== "")
          rows.set(row.id, entrySources(record, event, row));

      if (Predicate.isTagged(event, "AttemptRejected") && event.attemptId === previousId)
        feedback.review = reviewSources(record, event);

      if (Predicate.isTagged(event, "AttemptSettled") && event.attemptId === previousId)
        feedback.settlement = settlementSources(record.graph, event);
    },
  };
};

const claimCommitIsMetadata = (commit: string, head: string) =>
  commit === head || /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit);

const hasClaimText = (claim: Claim) =>
  claim.summary.trim() !== "" ||
  claim.commits.some((commit) => !claimCommitIsMetadata(commit, claim.head)) ||
  claim.receipts.length > 0 ||
  claim.questions.length > 0 ||
  claim.outsideArea.length > 0 ||
  [...claim.notDone, ...claim.followups, ...claim.decisions].some((text) => text.trim() !== "");

type Admit = (sources: Sources | undefined) => Effect.Effect<boolean>;

const admitLocal = Effect.fnUntraced(function* (
  ids: Sources | undefined,
  recipient: SessionId,
  protect: ProtectTransfer
) {
  if (ids === undefined) return false;

  for (const source of ids) if (!(yield* protect(source, recipient))) return false;

  return true;
});

const claimForStartup = Effect.fnUntraced(function* (
  graph: Constellation,
  attempt: Attempt,
  claim: Claim,
  admit: Admit
): Effect.fn.Return<AssignmentClaim> {
  if (!hasClaimText(claim) || (yield* admit(localWorker(graph, attempt)))) return claim;

  const { branch, head, commits } = claim;

  return {
    branch,
    head,
    commits: commits.filter((commit) => claimCommitIsMetadata(commit, head)),
    attemptId: attempt.id,
    detailsWithheld: true,
  };
});

const previousAttempt = (graph: Constellation, attempt: Attempt) =>
  graph.attempts.find((a) => "ref" in attempt.cause && a.id === attempt.cause.ref);

const feedbackSources = (
  attempt: Attempt,
  previous: Attempt,
  sources: ReturnType<typeof attribution>["feedback"]
) => {
  if (
    Predicate.isTagged(attempt.cause, "SentBack") ||
    Predicate.isTagged(attempt.cause, "MergeConflict") ||
    (Predicate.isTagged(attempt.cause, "Followup") && previous.state === "rejected")
  )
    return previous.rejectionReason?.trim() ? sources.review : [];

  return previous.settleReason?.trim() ? sources.settlement : [];
};

/** Prepare any history reads outside the writer; render and admit only inside startup commit. */
export const prepareStartupPrompt = Effect.fnUntraced(function* (
  graph: Constellation,
  attempt: Attempt
) {
  const store = yield* EventStore;
  const previous = previousAttempt(graph, attempt);
  const sources = attribution(attempt.taskId, previous?.id);
  const digest = yield* firstTurnDigest(graph, attempt, sources.observe);
  const sessions = [...new Set([attempt.sessionId, ...(previous ? [previous.sessionId] : [])])];

  const restart = yield* Effect.forEach(sessions, (id) =>
    sessionRestartNote(store, id).pipe(Effect.map((note) => ({ id, note })))
  );

  return Effect.fnUntraced(function* (
    local: Constellation | undefined,
    task: TaskDefinition,
    session: WorkerSelection & {
      readonly permissionMode: Parameters<typeof workerBrief>[0]["permissionMode"];
    },
    protect: ProtectTransfer = withholdTransfer
  ) {
    const current = local ?? graph;
    const prior = previousAttempt(current, attempt);

    const admit: Admit = (ids) =>
      local === undefined ? Effect.succeed(true) : admitLocal(ids, attempt.sessionId, protect);

    const deps = acceptedDependencyClaims(current, effectiveDeps(current.tasks, task.id));

    const acceptedDeps = yield* Effect.forEach(deps, (dep) =>
      claimForStartup(current, dep.attempt, dep.claim, admit).pipe(
        Effect.map((claim) => ({
          taskId: dep.taskId,
          mergedHead: dep.attempt.mergedHead ?? null,
          claim,
        }))
      )
    );

    const { rejectedClaim, feedback, feedbackFrom } = reviewFeedback(current, attempt);

    const visibleClaim =
      rejectedClaim === undefined || prior === undefined
        ? undefined
        : yield* claimForStartup(current, prior, rejectedClaim, admit);

    const visibleFeedback =
      feedback === undefined ||
      prior === undefined ||
      (yield* admit(feedbackSources(attempt, prior, sources.feedback)))
        ? feedback
        : PRIVATE_RESULT_WITHHELD;

    const brief = workerBrief({
      constellationId: current.id,
      workspaceId: current.workspaceId,
      task,
      attempt,
      selection: session,
      permissionMode: session.permissionMode,
      rejectedClaim: visibleClaim,
      feedback: visibleFeedback,
      feedbackFrom,
      acceptedDeps,
    });

    const notes = yield* Effect.forEach(restart, ({ id, note }) =>
      Effect.gen(function* () {
        if (note === null) return "";

        return (yield* admit([id])) ? note : PRIVATE_RESULT_WITHHELD;
      })
    );

    const history = Predicate.isString(digest)
      ? digest
      : [
          digest.top,
          ...(yield* Effect.forEach(digest.rows, (row) =>
            Effect.gen(function* () {
              return !row.hasBody || (yield* admit(sources.rows.get(row.entry.id)))
                ? row.text
                : row.label;
            })
          )),
          ...digest.tail,
        ].join("\n");

    return [mergeFirst(attempt), ...notes, brief, history]
      .filter((text) => text !== "")
      .join("\n\n");
  });
});
