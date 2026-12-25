import {
  ConstellationCommand,
  ConstellationResult,
  type OpenQuestion,
  QuestionDraft,
  TaskId,
  type ConstellationRejected,
} from "@polaris/protocol";
import { Clock, Effect, Schema } from "effect";
import { AgentAskText, AgentMessageText } from "../../constellation/agentText.ts";
import type { McpBinding } from "../binding.ts";
import { type ClaimContext, ClaimInput, claimOf, claimSummary, nestedClaim } from "./claimInput.ts";
import { Summary, type toolFactory, type BoundTool } from "./shared.ts";

const C = ConstellationCommand.cases;

/** What the worker tools read beyond the command they submit. */
export interface WorkerContext extends Omit<ClaimContext, "attempt"> {
  readonly attempt: ClaimContext["attempt"];
  /** The graph's open questions, where a question just asked shows with its minted id. */
  readonly questions: Effect.Effect<ReadonlyArray<OpenQuestion>, ConstellationRejected>;
}

/** `ask`'s input: the server mints the id (M11). */
const AskInput = Schema.Struct({
  text: AgentAskText.annotate({
    description: "The question, answerable on its own, up to 4,000 characters.",
  }),
  to: Schema.optionalKey(
    Schema.Literals(["lead", "user"]).annotate({
      description: "lead (default) or user; only the user grants approvals.",
    })
  ),
  blocking: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "true when you can do nothing more until it is answered. Default false.",
    })
  ),
});

/** The id the deciding Host gave the question just asked; null until it has decided (remote). */
const askedId = (
  bound: Extract<McpBinding, { _tag: "Worker" }>,
  ctx: WorkerContext,
  text: string
) =>
  ctx.questions.pipe(
    Effect.map(
      (open) =>
        open.findLast((q) => q.attemptId === bound.attemptId && q.question.text === text)?.question
          .id ?? null
    ),
    Effect.orElseSucceed(() => null)
  );

const withSummary = (result: ConstellationResult, summary: string) =>
  new ConstellationResult({
    summary,
    next: result.next,
    revision: result.revision,
    sequence: result.sequence,
    leaderless: result.leaderless,
    constellation: result.constellation,
    projections: result.projections,
    proposals: result.proposals,
  });

/** `waiting_on`: what the worker waits on and about how long; `waiting.ts` caps it at 60 minutes. */
const WaitingOnInput = Schema.Struct({
  what: Schema.NonEmptyString,
  minutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
});

export const workerTools = (
  bound: Extract<McpBinding, { _tag: "Worker" }>,
  define: ReturnType<typeof toolFactory>,
  submit: (
    command: ConstellationCommand
  ) => Effect.Effect<ConstellationResult, ConstellationRejected>,
  status: BoundTool,
  logbook: ReadonlyArray<BoundTool>,
  ctx: WorkerContext
): ReadonlyArray<BoundTool> => [
  define(
    "block",
    "Pause this Attempt while waiting on other Tasks. It resumes when all on Tasks are accepted. Use on: [] to wait for the Lead; use ask for a decision or answer, and continue any unblocked work first.",
    Schema.Struct({
      on: C.WorkerBlock.fields.on,
      reason: AgentAskText.annotate({ description: "What you wait for, up to 4,000 characters." }),
    }),
    (input) =>
      submit(
        C.WorkerBlock.make({
          ...input,
          constellationId: bound.constellationId,
          attemptId: bound.attemptId,
        })
      ),
    {
      mutates: true,
      summary: new Summary((input) =>
        input.on.length === 0
          ? "Attempt blocked on the Lead; the Lead will hear why."
          : `Attempt blocked on ${input.on.join(", ")}; the Lead will hear why.`
      ),
      next: "End this Turn. Acceptance or a Lead message resumes the Attempt.",
    }
  ),
  define(
    "progress",
    "Record a progress note and optional completed/total count in the UI.",
    Schema.Struct({
      note: C.WorkerProgress.fields.note,
      completed: C.WorkerProgress.fields.completed,
      total: C.WorkerProgress.fields.total,
    }),
    (input) =>
      submit(
        C.WorkerProgress.make({
          ...input,
          constellationId: bound.constellationId,
          attemptId: bound.attemptId,
        })
      ),
    {
      mutates: true,
      summary: new Summary((input) =>
        input.completed === null || input.total === null
          ? "Progress recorded."
          : `Progress recorded: ${input.completed}/${input.total}.`
      ),
      next: "Continue the assignment; report the next useful milestone.",
    }
  ),
  define(
    "waiting_on",
    "Say this Attempt is waiting on background work you started (a background command, a Monitor, a background subagent, a long hook) before you end your Turn, so Polaris doesn't nudge you or tell the Lead you stopped. Give what you wait on and about how many minutes it takes (at most 60). It clears when your next Turn starts or you claim; if no Turn starts by then, you are nudged. Don't use block for this.",
    WaitingOnInput,
    (input) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        submit(
          C.WorkerProgress.make({
            constellationId: bound.constellationId,
            attemptId: bound.attemptId,
            note: `Waiting on ${input.what}`,
            completed: null,
            total: null,
            waiting: {
              on: input.what,
              until: new Date(now + input.minutes * 60_000).toISOString(),
            },
          })
        )
      ),
    {
      mutates: true,
      summary: "Waiting recorded; Polaris won't nudge you while it holds.",
      next: "End this Turn. Your Harness wakes you when the work reports, or Polaris nudges you after the time you gave.",
    }
  ),
  define(
    "ask",
    "Ask the Lead or the user a question; Polaris gives it the next id (q1, q2, …) and returns it. blocking: true says you can do nothing more until it is answered. Only the user grants approvals. Continue unblocked work; the answer arrives as a Turn.",
    AskInput,
    (input) =>
      Effect.gen(function* () {
        const question = new QuestionDraft({
          to: input.to ?? "lead",
          text: input.text,
          blocking: input.blocking ?? false,
        });

        const result = yield* submit(
          C.WorkerAsk.make({
            question,
            constellationId: bound.constellationId,
            attemptId: bound.attemptId,
          })
        );

        const id = yield* askedId(bound, ctx, input.text);
        const to = `the ${question.to === "lead" ? "Lead" : "user"}${question.blocking ? " (blocking)" : ""}`;

        return withSummary(
          result,
          id === null
            ? `Question recorded for ${to}; the Constellation's Host gives it its id.`
            : `Question ${id} recorded for ${to}.`
        );
      }),
    {
      mutates: true,
      next: "Continue unblocked work; the answer arrives through Polaris.",
    }
  ),
  define(
    "claim",
    "Submit your Attempt's report for review. Give head (the full SHA or an unambiguous prefix), receipts and summary; branch and commits are filled in from your Attempt, and notDone, followups, questions, outsideArea and decisions default to []. A receipt is { label, command } for a command you ran in this Agent Session and Attempt worktree (its newest finished run must have exited 0; it is verified when it ran on the files of the claimed head, so test, then commit without more edits), or { label, text } for one you report. In review, a clean changed head can be claimed again on the same Attempt; it supersedes the earlier Claim and needs a fresh review.",
    ClaimInput,
    (input) =>
      Effect.flatMap(claimOf(input, ctx), (claim) =>
        submit(
          C.WorkerClaim.make({
            claim,
            constellationId: bound.constellationId,
            attemptId: bound.attemptId,
          })
        ).pipe(
          Effect.map((result) => {
            const attempt = result.constellation?.attempts.find(({ id }) => id === bound.attemptId);

            return withSummary(result, claimSummary(claim, attempt?.claim ?? claim));
          })
        )
      ),
    {
      mutates: true,
      misuse: nestedClaim,
      next: "Await the Lead’s review; a send-back creates a new Attempt.",
    }
  ),
  define(
    "propose",
    "Propose a new Task for the Lead to accept or decline. task is { id, title, kind: task|gate, brief, deps? }; pick an id not in status.",
    Schema.Struct({ task: C.WorkerPropose.fields.task }),
    (input) =>
      submit(
        C.WorkerPropose.make({
          ...input,
          constellationId: bound.constellationId,
          attemptId: bound.attemptId,
        })
      ),
    {
      mutates: true,
      summary: new Summary((input) => `Proposal recorded: ${input.task.id} · ${input.task.title}.`),
      next: "Continue the assigned Task; the Lead will review the proposal.",
    }
  ),
  define(
    "message",
    "Message a peer in this Constellation by its short Task id.",
    Schema.Struct({
      to: TaskId,
      text: AgentMessageText.annotate({ description: "Up to 32,000 characters." }),
    }),
    (input) =>
      submit(
        C.WorkerMessage.make({
          ...input,
          constellationId: bound.constellationId,
          attemptId: bound.attemptId,
        })
      ),
    {
      mutates: true,
      summary: new Summary((input) => `Message queued for ${input.to}.`),
      next: "Continue the assignment; the peer receives a Polaris message.",
    }
  ),
  ...logbook,
  status,
];
