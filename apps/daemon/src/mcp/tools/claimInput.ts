import {
  type Attempt,
  CheckReceipt,
  Claim,
  type ConstellationRejected,
  ToolCallReference,
} from "@polaris/protocol";
import { Effect, Predicate, Schema } from "effect";
import { foreignReceipt, receiptBelongsTo } from "../../constellation/claimDraft.ts";
import { refusal } from "../../constellation/decision.ts";
import { ranWords } from "../../constellation/receipts/code.ts";
import type { SessionBinding } from "../binding.ts";
import { describeInputError } from "../inputIssues.ts";
import { type ConstellationCommands, rejection } from "./shared.ts";

const R = CheckReceipt.cases;

const Label = R.Verified.fields.label.annotate({
  description: "What the check proves, e.g. tests.",
});

/** A receipt for a command the Daemon recorded, by the four ids of its item. */
export const VerifiedReceipt = Schema.Struct({
  label: Label,
  ...ToolCallReference.fields,
});

/** A command you ran in this session, by its text: the newest finished run is the proof. */
const CommandReceipt = Schema.Struct({
  label: Label,
  command: Schema.NonEmptyString.annotate({
    description: "The command exactly as you ran it in this Agent Session and Attempt worktree.",
  }),
});

/** A command item of this session, by its id. */
const ItemReceipt = Schema.Struct({ label: Label, itemId: Schema.NonEmptyString });

/** A receipt the worker reports in words. */
export const ReportedReceipt = Schema.Struct({
  label: Label,
  text: R.Reported.fields.text,
  command: R.Reported.fields.command,
  exitCode: R.Reported.fields.exitCode,
});

const F = Claim.fields;

const none = <S extends Schema.Top>(field: S, description: string) =>
  Schema.optionalKey(field.annotate({ description: `${description} Default [].` }));

/**
 * `claim`'s input: the Claim's fields at the top level and flat receipts. What the server knows
 * (branch, commits) and the usually empty lists may be left out (ENG-1234).
 */
export const ClaimInput = Schema.Struct({
  branch: Schema.optionalKey(
    F.branch.annotate({ description: "Your Attempt's branch; filled in when left out." })
  ),
  head: F.head,
  commits: Schema.optionalKey(
    F.commits.annotate({ description: "Left out, the commits from your base to head." })
  ),
  receipts: Schema.Array(
    Schema.Union([VerifiedReceipt, ItemReceipt, ReportedReceipt, CommandReceipt])
  ),
  notDone: none(F.notDone, "What the brief asked for that you didn't do or run."),
  followups: none(F.followups, "Work for later."),
  questions: none(F.questions, "Questions for the reviewer; an id is q and a number, such as q1."),
  outsideArea: none(F.outsideArea, "Paths you changed outside your Area, each with a reason."),
  decisions: none(F.decisions, "Choices the reviewer should know."),
  summary: F.summary,
});

export type ClaimInput = typeof ClaimInput.Type;

type FlatReceipt = ClaimInput["receipts"][number];

/** What `claim` reads to fill in what the worker left out. */
export interface ClaimContext {
  readonly attempt: Effect.Effect<Attempt, ConstellationRejected>;
  readonly draft: ConstellationCommands["claimDraft"];
  readonly caller: SessionBinding;
}

const noDraft = (what: string, fix: string) =>
  rejection("E-CLAIM-DRAFT", `This Host can't work out ${what}`, fix);

/** A flat receipt that needs no lookup, as the protocol's tagged one; a Lead's Accept takes these. */
export const flatReceiptOf = (
  receipt: typeof VerifiedReceipt.Type | typeof ReportedReceipt.Type
): CheckReceipt =>
  "hostId" in receipt
    ? R.Verified.make({
        label: receipt.label,
        item: new ToolCallReference({
          hostId: receipt.hostId,
          sessionId: receipt.sessionId,
          turnId: receipt.turnId,
          itemId: receipt.itemId,
        }),
      })
    : R.Reported.make(receipt);

const receiptOf = Effect.fnUntraced(function* (receipt: FlatReceipt, ctx: ClaimContext) {
  if ("text" in receipt) return flatReceiptOf(receipt);
  const attempt = yield* ctx.attempt;

  if (ctx.caller.sessionId !== attempt.sessionId)
    return yield* refusal(undefined, [foreignReceipt()]);

  if ("hostId" in receipt) {
    if (!receiptBelongsTo(receipt, attempt)) return yield* refusal(undefined, [foreignReceipt()]);

    return flatReceiptOf(receipt);
  }

  if (ctx.draft === undefined)
    return yield* noDraft(
      "a receipt's command item",
      "Report it as { label, text, command, exitCode }."
    );

  const match = "itemId" in receipt ? { itemId: receipt.itemId } : { command: receipt.command };
  const item = yield* ctx.draft.receipt(ctx.caller, match, attempt);

  if (!receiptBelongsTo(item, attempt)) return yield* refusal(undefined, [foreignReceipt()]);

  return R.Verified.make({ label: receipt.label, item });
});

/** The branch and commits, from the Attempt where the input leaves them out. */
const branchAndCommits = (input: ClaimInput, ctx: ClaimContext) => {
  const { branch, commits } = input;

  if (branch !== undefined && commits !== undefined) return Effect.succeed({ branch, commits });

  return Effect.flatMap(ctx.attempt, (attempt) =>
    Effect.map(
      commits !== undefined
        ? Effect.succeed(commits)
        : ctx.draft === undefined
          ? Effect.fail(noDraft("your commits", "Pass commits."))
          : ctx.draft.commits(attempt.worktree, attempt.base, input.head),
      (listed) => ({ branch: branch ?? attempt.branch, commits: listed })
    )
  );
};

/** The Claim the worker meant: its branch, commits and receipts' items filled in. */
export const claimOf = (input: ClaimInput, context: ClaimContext) =>
  Effect.gen(function* () {
    const ctx = { ...context, attempt: yield* Effect.cached(context.attempt) };
    const { branch, commits } = yield* branchAndCommits(input, ctx);

    return new Claim({
      branch,
      head: input.head,
      commits,
      receipts: yield* Effect.forEach(input.receipts, (receipt) => receiptOf(receipt, ctx)),
      notDone: input.notDone ?? [],
      followups: input.followups ?? [],
      questions: input.questions ?? [],
      outsideArea: input.outsideArea ?? [],
      decisions: input.decisions ?? [],
      summary: input.summary,
    });
  });

/**
 * `Claim recorded for review: abc1234 on b, 2 commits, 1 of 2 receipts verified. Not verified:
 * "tests" on earlier code.` `recorded` holds the receipts as decided; until then none is judged.
 */
export const claimSummary = (claim: Claim, recorded: Pick<Claim, "receipts"> = claim) => {
  const verified = recorded.receipts.filter((r) => Predicate.isTagged(r, "Verified")).length;

  const unverified = recorded.receipts.flatMap((r) =>
    CheckReceipt.guards.Reported(r) && r.ran !== undefined
      ? [`${JSON.stringify(r.label)} ${ranWords(r.ran)}`]
      : []
  );

  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

  return `Claim recorded for review: ${claim.head.slice(0, 9)} on ${claim.branch}, ${count(claim.commits.length, "commit")}, ${verified} of ${count(recorded.receipts.length, "receipt")} verified.${unverified.length === 0 ? "" : ` Not verified: ${unverified.join(", ")}.`}`;
};

/**
 * The retired `{ claim: { … } }` shape, refused through the shared input formatter (values
 * redacted) with how to send the same report now.
 */
export const nestedClaim = (input: typeof Schema.Json.Type, error: Schema.SchemaError) => {
  if (!Predicate.isObject(input) || !("claim" in input)) return null;
  const described = describeInputError("claim", error, input);

  return rejection(
    "E-CLAIM-SHAPE",
    `claim no longer takes a nested claim object. ${described.message}`,
    "Send its fields at the top level: { head, receipts, summary } and any of branch, commits, notDone, followups, questions, outsideArea, decisions. A receipt is { label, command } for a command you ran, or { label, text } for one you report."
  );
};
