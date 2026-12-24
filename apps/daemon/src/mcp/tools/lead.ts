import {
  AnswerAction,
  ConstellationCommand,
  MessageTarget,
  ReviewAction,
  SetConstellationStateAction,
  TaskId,
  type ConstellationResult,
  ConstellationSettings,
  WorkerPlacement,
  type ConstellationRejected,
} from "@polaris/protocol";
import { Effect, Match, Predicate, Schema } from "effect";
import { AgentMessageText } from "../../constellation/agentText.ts";
import type { McpBinding } from "../binding.ts";
import {
  type ConstellationCommands,
  rejection,
  type toolFactory,
  type BoundTool,
  type StartTarget,
} from "./shared.ts";
import type { resolvers } from "./resolve.ts";
import { FriendlyWorker, FriendlyReview, FriendlyAnswer } from "./inputs.ts";
import { flatReceiptOf } from "./claimInput.ts";
import { reviewRevision, type ReviewSnapshot } from "./reviewRevision.ts";
import {
  answered,
  dispatched,
  looped,
  messaged,
  planned,
  reviewed,
  stated,
  withLeadDismissals,
} from "./outcomes.ts";
import { restated } from "../../constellation/statusView.ts";

const C = ConstellationCommand.cases;

const PlanStart = C.Plan.fields.start.schema;

/** The keys a start's settings give, over the Host's defaults; a key left out keeps its default. */
const overDefaults = (
  defaults: ConstellationSettings,
  given: typeof ConstellationSettings.Encoded
) =>
  Schema.decodeUnknownEffect(ConstellationSettings)({
    ...Schema.encodeSync(ConstellationSettings)(defaults),
    ...given,
  }).pipe(
    Effect.mapError(() =>
      rejection(
        "E-INPUT",
        "Invalid input for plan: start.settings don't combine with the Host's defaults.",
        "Send start.settings with only the keys you change."
      )
    )
  );

/** A send-back's reason, given as `reason` or its alias `feedback`. */
const sendBackReason = (reason: string | undefined, feedback: string | undefined) => {
  if (reason !== undefined && feedback !== undefined && reason !== feedback)
    return Effect.fail(
      rejection(
        "E-INPUT",
        "Invalid input for review: action.reason and action.feedback differ; feedback is an alias of reason.",
        "Send the send-back's reason once, as action.reason."
      )
    );
  const text = reason ?? feedback;

  return text === undefined
    ? Effect.fail(
        rejection(
          "E-INPUT",
          "Invalid input for review: action.reason is missing; expected a string with a length of at least 1.",
          "Add action.reason: what the worker must change (feedback is accepted as its alias)."
        )
      )
    : Effect.succeed(text);
};

const R = ReviewAction.cases;

const A = AnswerAction.cases;

const missingAttempt = (id: string) =>
  rejection(
    "E-REFERENCE",
    `Attempt ${id} is not in this Constellation`,
    "Use a short Task id from status."
  );

const claimedHead = ({ attempt }: ReviewSnapshot) => {
  const head = attempt.claim?.head;

  return head === undefined
    ? Effect.fail(
        rejection(
          "E-REVIEW",
          `Attempt ${attempt.id} has no Claim to review`,
          "Wait for a Claim or stop the Attempt."
        )
      )
    : Effect.succeed(head);
};

/** The retarget's answer in words: where Accepts merge now. */
const retargeted = (result: ConstellationResult): ConstellationResult => {
  const graph = result.constellation;
  const where = graph?.leadCheckout === undefined ? "" : ` (lead checkout ${graph.leadCheckout})`;

  return restated(
    result,
    `Retargeted. Accepts now merge into ${graph?.leadBranch ?? "the lead branch"}${where}.`
  );
};

export const leadTools = (
  binding: McpBinding,
  define: ReturnType<typeof toolFactory>,
  submit: (
    command: ConstellationCommand
  ) => Effect.Effect<ConstellationResult, ConstellationRejected>,
  resolve: ReturnType<typeof resolvers>,
  status: BoundTool,
  start: StartTarget,
  logbook: ReadonlyArray<BoundTool>,
  leadDismissals?: ConstellationCommands["leadDismissals"]
): ReadonlyArray<BoundTool> => [
  define(
    "plan",
    "Start a Constellation, or add, edit or cancel its Tasks. start { name } begins one in your Workspace. When the Host's Navigator setting is on (or start.settings.navigator is true) you don't lead it: a new Lead session starts with start.brief as its first Turn and owns the graph, so send operations [] and put the Tasks you want in brief; send start.settings { navigator: false } to lead it yourself. Batch add, edit or cancel Tasks with short ids; edit and cancel need the current Task revision. Edit changes only the fields you give; null or [] clears one. For Daybreak on Codex, set daybreak: true with a supported model such as gpt-6-sol in suggested or a Sweep pair. Plan warns when parallel Tasks list the same README or test file. Nest Tasks with parent (F1–F3 under fix round F), to any depth; group names the broad area. Parents are containers: dispatch their children and keep Gates separate. A parent with loop is a Loop (see the loop field). Mark one top-level Task final: true to end the Constellation once it is accepted: it waits on every other Task; set_state Complete ends it at any time. Accepting a Gate or the final Task removes the worker worktrees Polaris created that are merged, clean and idle (branches kept); its result lists removed and kept worktrees.",
    Schema.Struct({
      start: Schema.optionalKey(
        Schema.Struct({
          name: Schema.NonEmptyString,
          workspaceId: Schema.optionalKey(
            PlanStart.fields.workspaceId.annotate({ description: "Omit to use your Workspace." })
          ),
          settings: Schema.optionalKey(
            Schema.toEncoded(ConstellationSettings).annotate({
              description:
                "Only what differs from the Host's Constellation defaults; the rest keep them, and null clears one. navigator: false leads it yourself.",
            })
          ),
          brief: PlanStart.fields.brief.annotate({
            description:
              "The new Lead's first Turn when this start makes you its Navigator: the goal and the Tasks you want. Ignored when you lead.",
          }),
        })
      ),
      operations: C.Plan.fields.operations,
      resources: C.Plan.fields.resources,
    }),
    Effect.fnUntraced(function* (input) {
      const fields = {
        operations: input.operations,
        resources: input.resources,
        constellationId: binding.constellationId,
      };

      if (input.start === undefined)
        return planned(yield* submit(C.Plan.make(fields)), input.operations, null);

      const { settings: given, ...rest } = input.start;
      const workspaceId = rest.workspaceId ?? (yield* start.workspaceId);

      const base = { ...rest, workspaceId, leadSessionId: binding.sessionId };

      const planStart =
        given === undefined
          ? base
          : { ...base, settings: yield* overDefaults(yield* start.defaults, given) };

      return yield* submit(
        C.Plan.make({ ...fields, constellationId: start.constellationId, start: planStart })
      ).pipe(
        Effect.tap(() => start.started),
        Effect.map((result) =>
          planned(result, input.operations, { name: rest.name, lead: binding.sessionId })
        )
      );
    }),
    { mutates: true }
  ),
  define(
    "dispatch",
    "Start workers on named Tasks, or on every ready Task with defaultWorker. A worker is { selection?, host? } for a new session on this Host (host defaults to local), or { session } to reuse one. Answers which Task started in which session and branch; their Claims arrive later as Turns.",
    Schema.Struct({
      tasks: Schema.optionalKey(
        Schema.Array(Schema.Struct({ taskId: TaskId, worker: FriendlyWorker }))
      ),
      defaultWorker: Schema.optionalKey(FriendlyWorker),
    }),
    Effect.fnUntraced(function* (input) {
      const tasks = yield* Effect.forEach(
        input.tasks ?? [],
        Effect.fnUntraced(function* (task) {
          return { taskId: task.taskId, worker: yield* resolve.worker(task.worker) };
        })
      );

      const defaultWorker =
        input.defaultWorker === undefined ? null : yield* resolve.worker(input.defaultWorker);

      const before = yield* resolve.attemptIds;

      return dispatched(
        yield* submit(
          C.Dispatch.make({ constellationId: binding.constellationId, tasks, defaultWorker })
        ),
        before
      );
    }),
    { mutates: true }
  ),
  define(
    "review",
    "Accept a Claim (Polaris merges into its integration worktree by default; the Claim's receipts already count), send it back with a reason (to the same worker unless you name one), stop it, or hand it to the user. Use the Revision line from status after reading the Claim, or the Attempt revision if it identifies the same Claim. If a revision could refer to a different Claim, read the current Claim and use its Revision line. Only the user grants approval.",
    Schema.Struct({
      task: Schema.NonEmptyString,
      revision: C.Review.fields.revision,
      action: FriendlyReview,
    }),
    Effect.fnUntraced(function* (input) {
      const attemptId = yield* resolve.attempt(input.task);
      const snapshot = yield* resolve.attemptRecord(attemptId);
      const revision = yield* reviewRevision(snapshot, input.task, input.revision);

      const current = () =>
        snapshot === undefined ? Effect.fail(missingAttempt(attemptId)) : Effect.succeed(snapshot);

      const action = yield* FriendlyReview.match(input.action, {
        Accept: Effect.fnUntraced(function* (value): Effect.fn.Return<
          ReviewAction,
          ConstellationRejected
        > {
          return R.Accept.make({
            mergedHead: value.mergedHead ?? (yield* claimedHead(yield* current())),
            receipts: (value.receipts ?? []).map((receipt) =>
              "_tag" in receipt ? receipt : flatReceiptOf(receipt)
            ),
          });
        }),
        Stop: (value) => Effect.succeed(R.Stop.make(value)),
        HandUp: (value) => Effect.succeed(R.HandUp.make(value)),
        SendBack: Effect.fnUntraced(function* ({ feedback, reason, worker, ...value }) {
          return R.SendBack.make({
            ...value,
            reason: yield* sendBackReason(reason, feedback),
            worker:
              worker === undefined
                ? WorkerPlacement.cases.Existing.make({
                    sessionId: (yield* current()).attempt.sessionId,
                  })
                : yield* resolve.worker(worker),
          });
        }),
      });

      const result = yield* submit(
        C.Review.make({
          constellationId: binding.constellationId,
          attemptId,
          revision,
          action,
        })
      );

      // Accepting the final Task completes the Constellation: the completion lists them too.
      const dismissed =
        result.constellation?.state === "completed" && leadDismissals !== undefined
          ? yield* leadDismissals(
              { kind: "session", sessionId: binding.sessionId },
              binding.constellationId
            )
          : [];

      return withLeadDismissals(reviewed(result, input.task, attemptId, action), dismissed);
    }),
    { mutates: true }
  ),
  define(
    "answer",
    "Answer a worker question using its short Task id or worker name and questionId, or accept or decline a proposal by proposalId. User questions and approvals stay with the user.",
    Schema.Struct({ action: FriendlyAnswer }),
    Effect.fnUntraced(function* (input) {
      const action = yield* FriendlyAnswer.match(input.action, {
        Proposal: (value): Effect.Effect<AnswerAction, ConstellationRejected> =>
          Effect.succeed(A.Proposal.make({ ...value, reason: value.reason ?? "" })),
        Question: Effect.fnUntraced(function* (value) {
          return A.Question.make({
            attemptId: yield* resolve.attempt(value.task),
            questionId: value.questionId,
            text: value.text,
          });
        }),
      });

      return answered(
        yield* submit(C.Answer.make({ constellationId: binding.constellationId, action })),
        Predicate.isTagged(input.action, "Question") ? input.action.task : null,
        action
      );
    }),
    { mutates: true }
  ),
  define(
    "ask",
    "Ask the user for a decision through Polaris when a Navigator is attached. The Navigator can answer from the user's instructions or pass the question to the user. Do not put lettered or numbered choices in Turn text; put the question and its choices here. The answer arrives in a later Turn. Only the user grants permission approvals.",
    Schema.Struct({
      text: C.LeadAsk.fields.text.annotate({
        description: "The question and any choices, answerable on their own.",
      }),
      blocking: Schema.optionalKey(
        C.LeadAsk.fields.blocking.annotate({
          description: "True when no further work is possible until the answer. Default false.",
        })
      ),
    }),
    ({ text, blocking }) =>
      submit(
        C.LeadAsk.make({
          constellationId: binding.constellationId,
          text,
          blocking: blocking ?? false,
        })
      ),
    {
      mutates: true,
      summary: "Question recorded for the user.",
      next: "Continue any unblocked work. The answer arrives through Polaris.",
    }
  ),
  define(
    "message",
    "Steer one worker by short Task id or worker session name, send a note to all workers with to: all, or wake the attached Navigator with to: navigator. For user decisions, use ask instead.",
    Schema.Struct({
      to: Schema.NonEmptyString,
      text: AgentMessageText.annotate({ description: "Up to 32,000 characters." }),
    }),
    Effect.fnUntraced(function* (input) {
      const target = yield* Match.value(input.to).pipe(
        Match.when("all", () => Effect.succeed(MessageTarget.cases.All.make({}))),
        Match.whenOr("navigator", "@navigator", () =>
          Effect.succeed(MessageTarget.cases.Navigator.make({}))
        ),
        Match.orElse((to) =>
          Effect.map(resolve.attempt(to), (attemptId) =>
            MessageTarget.cases.Worker.make({ attemptId })
          )
        )
      );

      return messaged(
        yield* submit(
          C.Message.make({ constellationId: binding.constellationId, target, text: input.text })
        ),
        input.to
      );
    }),
    { mutates: true }
  ),
  define(
    "amend_attempt",
    "Correct the brief of a working or blocked Attempt without waiting for a Claim. Records the amendment in the Task's Logbook and queues it for the worker's next Turn. It is conversation, not an approval. For a Claim already in review, use review instead.",
    Schema.Struct({
      task: Schema.NonEmptyString.annotate({
        description: "The worker's short Task id or session name.",
      }),
      text: Schema.NonEmptyString.check(Schema.isMaxLength(4000)).annotate({
        description:
          "What the worker should change about its current assignment, up to 4,000 characters.",
      }),
    }),
    Effect.fnUntraced(function* ({ task, text }) {
      const attemptId = yield* resolve.attempt(task);

      return yield* submit(
        C.Message.make({
          constellationId: binding.constellationId,
          target: MessageTarget.cases.Worker.make({ attemptId }),
          text,
          amend: true,
        })
      );
    }),
    {
      mutates: true,
      summary: "Amendment recorded in the Logbook and queued for the worker's next Turn.",
      next: "Continue without waiting for a Claim; use status to check delivery.",
    }
  ),
  define(
    "loop",
    "Act on a Loop by its Task id: { _tag: End, reason? } stops it starting rounds, { _tag: RaiseCap, cap } lets a capped Loop run more rounds, { _tag: Tighten, until } makes a started Loop's Count stricter (lower severity or atMost, never looser) for the checks still to come, { _tag: Recheck } reads the exit condition again after a check that did not run, { _tag: HandUp, reason } gives a stopped Loop to the user.",
    Schema.Struct({ task: TaskId, action: C.Loop.fields.action }),
    (input) =>
      submit(
        C.Loop.make({
          constellationId: binding.constellationId,
          taskId: input.task,
          action: input.action,
        })
      ).pipe(Effect.map((result) => looped(result, input.task, input.action))),
    { mutates: true }
  ),
  define(
    "retarget",
    "Change where later Accepts merge: branch (an existing branch; Polaris merges in its own worktree when no checkout of yours holds it), checkout (only the checkout you started in, as an absolute path; another checkout is the user's to name), or both; a checkout alone takes the branch it is on. Use it when the Constellation started on the wrong branch, or to get past E-LEAD-DIRTY or E-LEAD-BRANCH-BUSY without touching another's work. Work accepted before stays on the old branch; the result names any the new branch lacks. Never moves, stashes or commits anything itself.",
    Schema.Struct({
      branch: Schema.optionalKey(Schema.NonEmptyString),
      checkout: Schema.optionalKey(Schema.NonEmptyString),
    }),
    (input) =>
      submit(
        C.Retarget.make({
          constellationId: binding.constellationId,
          branch: input.branch ?? null,
          checkout: input.checkout ?? null,
        })
      ).pipe(Effect.map(retargeted)),
    { mutates: true }
  ),
  ...logbook,
  status,
  define(
    "set_state",
    "Pause, resume, complete, archive or hand over the Constellation. Only the user resumes or completes one the user paused (accepting its final Task included); you end your own pause. Complete ends it once the goal is met (accepting a final Task completes it too); your Lead tools then start the next one through plan. Archive closes every worker's tools. HandOver gives the graph to a new Lead session with your summary, and your Lead tools close; selection takes Harness and model names.",
    Schema.Struct({
      action: C.SetState.fields.action.annotate({
        description:
          "{ _tag: Pause | Resume | Complete | Archive }, or HandOver { summary, interrupt, selection? }.",
      }),
    }),
    Effect.fnUntraced(function* (input) {
      const action = yield* SetConstellationStateAction.match(input.action, {
        Pause: (value): Effect.Effect<SetConstellationStateAction, ConstellationRejected> =>
          Effect.succeed(value),
        Resume: (value) => Effect.succeed(value),
        Complete: (value) => Effect.succeed(value),
        Archive: (value) => Effect.succeed(value),
        HandOver: Effect.fnUntraced(function* (value) {
          return SetConstellationStateAction.cases.HandOver.make({
            ...value,
            selection: yield* resolve.selection(value.selection),
          });
        }),
      });

      const result = yield* submit(
        C.SetState.make({ constellationId: binding.constellationId, action })
      );

      const dismissed =
        SetConstellationStateAction.guards.Complete(action) && leadDismissals !== undefined
          ? yield* leadDismissals(
              { kind: "session", sessionId: binding.sessionId },
              binding.constellationId
            )
          : [];

      return stated(result, action, dismissed);
    }),
    { mutates: true }
  ),
];
