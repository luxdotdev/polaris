import { ConstellationFinding } from "@polaris/protocol";
import { Match, Schema } from "effect";
import { findingRows } from "../constellation/delivery/framing.ts";
import type { McpToolResult } from "./tools/shared.ts";

/** Why a binding's tools closed, kept beside it so a late call says which (ENG-1149). */
export const Revocation = Schema.Literals([
  "accepted",
  "sent-back",
  "settled",
  "session-archived",
  "lead-changed",
  "constellation-archived",
  "revoked",
]);

export type Revocation = typeof Revocation.Type;

/** How an Attempt's own binding ends. */
export type AttemptRevocation = Extract<Revocation, "accepted" | "sent-back" | "settled">;

/** How a session's bindings end. */
export type SessionRevocation = Extract<Revocation, "session-archived" | "lead-changed">;

const make = (code: string, message: string, fix: string) =>
  new ConstellationFinding({ code, message, fix });

/** The coded finding a call on a closed binding returns. */
export const revokedFinding = (reason: Revocation): ConstellationFinding =>
  Match.value(reason).pipe(
    Match.when("sent-back", () =>
      make(
        "E-SENT-BACK",
        "This Attempt was sent back, so its Polaris tools closed",
        "End this Turn. If the next Attempt runs in this session, its assignment arrives as a new Turn and its tools work again: claim your committed work from it. Otherwise another session continues the Task."
      )
    ),
    Match.when("accepted", () =>
      make(
        "E-ACCEPTED",
        "This Attempt was accepted, so its Polaris tools closed",
        "Nothing more is needed for this Task: end this Turn."
      )
    ),
    Match.when("settled", () =>
      make(
        "E-SETTLED",
        "This Attempt ended as lost or failed, so its Polaris tools closed",
        "End this Turn; the Lead decides whether the Task runs again."
      )
    ),
    Match.when("session-archived", () =>
      make(
        "E-SESSION-ARCHIVED",
        "This session was archived, so its Polaris tools closed",
        "End this Turn."
      )
    ),
    Match.when("lead-changed", () =>
      make(
        "E-LEAD-CHANGED",
        "The Lead moved to another session, so this session's Polaris tools closed",
        "End this Turn; the new Lead continues from the handover."
      )
    ),
    Match.when("constellation-archived", () =>
      make(
        "E-ARCHIVED",
        "The Constellation was archived, so this session's Polaris tools closed",
        "End this Turn."
      )
    ),
    Match.when("revoked", () =>
      make(
        "E-REVOKED",
        "This session's Polaris tools were revoked",
        "Continue in the current Attempt or Lead session."
      )
    ),
    Match.exhaustive
  );

/** The coded finding for a tool this binding doesn't offer now, naming the ones it does. */
export const missingToolFinding = (name: string, available: ReadonlyArray<string>) =>
  available.length === 0
    ? make(
        "E-NO-TOOLS",
        `${name} isn't available: this session has no Polaris tools now`,
        "End this Turn; a new assignment brings its own tools."
      )
    : make(
        "E-NO-TOOL",
        `${name} isn't among this session's Polaris tools now; its role or Attempt changed`,
        `Use one of: ${available.join(", ")}.`
      );

/** A closed or missing tool's result: an MCP error whose fix is the next step, not a retry. */
export const closedResult = (finding: ConstellationFinding): McpToolResult => ({
  isError: true,
  structuredContent: { findings: [finding], graph: null, revision: 0 },
  content: [{ type: "text", text: findingRows(finding).join("\n") }],
});
