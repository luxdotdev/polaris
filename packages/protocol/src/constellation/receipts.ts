/** A Claim's or an Accept's checks: commands the Daemon recorded, or what was reported (ADR 0011). */
import { Schema } from "effect";
import { HostId, SessionId, TurnId } from "../ids.ts";
import { optionalNullable } from "../models.ts";

/** Verified receipts reference the persisted item; callers cannot supply its output as proof. */
export class ToolCallReference extends Schema.Class<ToolCallReference>("ToolCallReference")({
  hostId: HostId,
  sessionId: SessionId,
  turnId: TurnId,
  itemId: Schema.NonEmptyString,
}) {}

/**
 * The code a Constellation's passing command ran on (ADR 0011): the checkout, or the directory when
 * it is none of the Constellation's, and the git tree its files had from start to end; null when
 * they changed meanwhile. Absent when the Daemon couldn't tell.
 */
export const CommandCode = Schema.Struct({
  root: Schema.String,
  tree: Schema.NullOr(Schema.String),
});

export type CommandCode = typeof CommandCode.Type;

/**
 * How the code a recorded check ran on compares with the code reviewed (ADR 0011): the claimed or
 * the merged code, other code, files that changed while it ran, another directory, or not known.
 */
export const CheckedCode = Schema.Literals([
  "claimed",
  "merged",
  "other",
  "changed",
  "elsewhere",
  "unknown",
]);

export type CheckedCode = typeof CheckedCode.Type;

export const CheckReceipt = Schema.TaggedUnion({
  Verified: {
    label: Schema.NonEmptyString,
    item: ToolCallReference,
    /** The recorded command, cut to size; the deciding Host writes it, never the caller (V-92). */
    command: Schema.optionalKey(Schema.String),
    /** Whose command it was (V-103); like `command`, absent in older logs. */
    ranBy: Schema.optionalKey(Schema.Literals(["worker", "lead"])),
    /** The reviewed code it passed on; absent in older logs, which didn't compare it. */
    code: Schema.optionalKey(Schema.Literals(["claimed", "merged"])),
  },
  Reported: {
    label: Schema.NonEmptyString,
    text: Schema.NonEmptyString,
    command: optionalNullable(Schema.String),
    exitCode: optionalNullable(Schema.Int),
    /** Set by the deciding Host on a recorded pass that isn't known to be on the reviewed code. */
    ran: Schema.optionalKey(
      Schema.Struct({
        item: ToolCallReference,
        by: Schema.Literals(["worker", "lead"]),
        code: Schema.Literals(["other", "changed", "elsewhere", "unknown"]),
        directory: Schema.optionalKey(Schema.String),
      })
    ),
  },
});

export type CheckReceipt = typeof CheckReceipt.Type;

/** A recorded pass that verifies nothing: whose it was, and what it ran on instead. */
export type UnverifiedRun = NonNullable<
  Extract<CheckReceipt, { readonly _tag: "Reported" }>["ran"]
>;

const lastSegment = (path: string) => path.split(/[\\/]/).findLast((part) => part !== "") ?? path;

/** What an unverified run ran on, as a Client's caption: "earlier code", "in api". */
export const unverifiedCaption = ({
  by,
  code,
  directory,
}: Pick<UnverifiedRun, "by" | "code" | "directory">): string => {
  if (code === "other") return by === "lead" ? "different code" : "earlier code";

  if (code === "changed") return "files changed";

  if (code === "elsewhere" && directory !== undefined) return `in ${lastSegment(directory)}`;

  return code === "elsewhere" ? "elsewhere" : "code not recorded";
};
