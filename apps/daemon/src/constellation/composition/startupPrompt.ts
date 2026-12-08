import type {
  Attempt,
  Claim,
  Constellation,
  LogbookEntry,
  SessionId,
  Task,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { workerBrief } from "../../harness/constellation/index.ts";
import type { AssignmentClaim, WorkerSelection } from "../../harness/constellation/worker.ts";
import { EventStore, type ProtectTransfer } from "../../store/EventStore.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { admitAttributedText } from "../../store/attributedText.ts";
import { localWorkerSources } from "../taskSources.ts";
import { claimCommitIds, hasClaimText } from "../claimText.ts";
import { projectTaskText } from "../taskText.ts";
import { logbookEntrySources, reviewSources, settlementSources } from "../logbookSources.ts";
import { firstTurnDigest } from "../delivery/logbook.ts";
import { PRIVATE_RESULT_WITHHELD, withholdTransfer } from "../delivery/privateResults.ts";
import type { LogbookEvent } from "../logbook/fold.ts";
import { acceptedDependencyClaims, effectiveDeps } from "../parents.ts";
import { sessionRestartNote } from "../restartNote.ts";
import { mergeFirst, reviewFeedback } from "./feedback.ts";

type Sources = ReadonlyArray<SessionId>;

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
          rows.set(row.id, logbookEntrySources(record, event, row));

      if (Predicate.isTagged(event, "AttemptRejected") && event.attemptId === previousId)
        feedback.review = reviewSources(record, event);

      if (Predicate.isTagged(event, "AttemptSettled") && event.attemptId === previousId)
        feedback.settlement = settlementSources(record.graph, event);
    },
  };
};

type Admit = (sources: Sources | undefined, nonempty: boolean) => Effect.Effect<boolean>;

export const claimForStartup = Effect.fnUntraced(function* (
  graph: Constellation,
  attempt: Attempt,
  claim: Claim,
  admit: Admit
): Effect.fn.Return<AssignmentClaim> {
  if (yield* admit(localWorkerSources(graph, attempt), hasClaimText(claim))) return claim;

  const { branch, head } = claim;

  return {
    branch,
    head,
    commits: claimCommitIds(claim),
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
    owner: ConstellationRecord | undefined,
    fallback: Task,
    session: WorkerSelection & {
      readonly permissionMode: Parameters<typeof workerBrief>[0]["permissionMode"];
    },
    protect: ProtectTransfer = withholdTransfer
  ) {
    const local = graph.hostId === attempt.hostId;
    const current = owner?.graph ?? graph;
    const task = current.tasks.find((t) => t.id === attempt.taskId) ?? fallback;

    const visibleTask = local
      ? yield* projectTaskText(owner, task, attempt.sessionId, protect)
      : task;

    const prior = previousAttempt(current, attempt);

    const admit: Admit = (ids, nonempty) =>
      local ? admitAttributedText(ids, attempt.sessionId, protect, nonempty) : Effect.succeed(true);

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
      (yield* admit(feedbackSources(attempt, prior, sources.feedback), feedback.trim() !== ""))
        ? feedback
        : PRIVATE_RESULT_WITHHELD;

    const brief = workerBrief({
      constellationId: current.id,
      workspaceId: current.workspaceId,
      task: visibleTask,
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

        return (yield* admit([id], note.trim() !== "")) ? note : PRIVATE_RESULT_WITHHELD;
      })
    );

    const history = Predicate.isString(digest)
      ? digest
      : [
          digest.top,
          ...(yield* Effect.forEach(digest.rows, (row) =>
            admit(sources.rows.get(row.entry.id), row.hasBody).pipe(
              Effect.map((visible) => (visible ? row.text : row.label))
            )
          )),
          ...digest.tail,
        ].join("\n");

    const prompt = [mergeFirst(attempt), ...notes, brief, history]
      .filter((text) => text !== "")
      .join("\n\n");

    return { prompt, title: `${task.id} · ${visibleTask.title}` };
  });
});
