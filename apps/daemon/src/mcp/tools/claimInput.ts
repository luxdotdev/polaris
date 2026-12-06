import { CheckReceipt, Claim, ToolCallReference } from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import { describeInputError } from "../inputIssues.ts";
import { rejection } from "./shared.ts";

const R = CheckReceipt.cases;

/** A receipt for a command the Daemon recorded: its label and the item's four ids, side by side. */
export const VerifiedReceipt = Schema.Struct({
  label: R.Verified.fields.label,
  ...ToolCallReference.fields,
});

/** A receipt the worker reports in words. */
export const ReportedReceipt = Schema.Struct({
  label: R.Reported.fields.label,
  text: R.Reported.fields.text,
  command: R.Reported.fields.command,
  exitCode: R.Reported.fields.exitCode,
});

const F = Claim.fields;

/** `claim`'s input: the Claim's fields at the top level and flat receipts, no nested objects to encode. */
export const ClaimInput = Schema.Struct({
  branch: F.branch,
  head: F.head,
  commits: F.commits,
  receipts: Schema.Array(Schema.Union([VerifiedReceipt, ReportedReceipt])),
  notDone: F.notDone,
  followups: F.followups,
  questions: F.questions,
  outsideArea: F.outsideArea,
  decisions: F.decisions,
  summary: F.summary,
});

export type ClaimInput = typeof ClaimInput.Type;

/** A flat receipt as the protocol's tagged one. */
export const receiptOf = (
  receipt: typeof VerifiedReceipt.Type | typeof ReportedReceipt.Type
): CheckReceipt =>
  "itemId" in receipt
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

export const claimOf = ({ receipts, ...fields }: ClaimInput) =>
  new Claim({ ...fields, receipts: receipts.map(receiptOf) });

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
    "Send its fields at the top level: { branch, head, commits, receipts, notDone, followups, questions, outsideArea, decisions, summary }. A Verified receipt is { label, hostId, sessionId, turnId, itemId }; a Reported one is { label, text }."
  );
};
