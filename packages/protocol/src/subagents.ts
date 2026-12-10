import { Schema } from "effect";
import { HarnessKind } from "./harnesses.ts";
import { SessionId, TurnId } from "./ids.ts";

/** The Polaris Subagent's own Agent Session and its name under its parent. */
export const PolarisSubagentRef = Schema.Struct({
  sessionId: SessionId,
  name: Schema.NonEmptyString,
});

/** A spawn link, not a Fork. Its presence marks a session that lists leave out. */
export const SessionSubagent = Schema.Struct({
  /** The Harness has not confirmed the child's native work stopped (ADR 0143). */
  stopPending: Schema.optionalKey(Schema.Boolean),
  parentSessionId: SessionId,
  parentTurnId: TurnId,
  parentItemId: Schema.optionalKey(Schema.String),
  name: Schema.NonEmptyString,
  /** How the spawn call initially waits; a foreground call can hand off to background delivery. */
  background: Schema.Boolean,
});

export type SessionSubagent = typeof SessionSubagent.Type;

/** Absent on old Subagent records, which all came from the Harness. */
export const SubagentSource = Schema.TaggedUnion({
  Harness: {},
  Polaris: {
    ...PolarisSubagentRef.fields,
    harness: HarnessKind,
    /** The child's Turn may have ended, but its Harness has not confirmed all prior work stopped. */
    stopPending: Schema.optionalKey(Schema.Boolean),
  },
});

export type SubagentSource = typeof SubagentSource.Type;

/** The specific Turn that produced the report, for history and repeat sends to the same name. */
export const SubagentReportRef = Schema.Struct({ ...PolarisSubagentRef.fields, turnId: TurnId });
