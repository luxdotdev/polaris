/**
 * The lines and buttons setup's agent actions show (15-5, ADR 0145), from the machine's snapshot
 * and how an ask would route now, so "still starting" lasts only while the session starts.
 */
import type { SessionId } from "@polaris/protocol";
import { Data } from "effect";
import type { askRoute } from "../../model/agentSetup.ts";
import type { AskOutcome, LastAction, SetUpOutcome } from "./agentActions.ts";

export type AskLine = Data.TaggedEnum<{
  None: Record<never, never>;
  Outcome: { readonly outcome: AskOutcome };
}>;

export const AskLine = Data.taggedEnum<AskLine>();

export type SetUpLine = Data.TaggedEnum<{
  None: Record<never, never>;
  Installing: Record<never, never>;
  Starting: Record<never, never>;
  Ended: { readonly outcome: SetUpOutcome };
}>;

export const SetUpLine = Data.taggedEnum<SetUpLine>();

export interface SetupAgentInput {
  readonly phase: "idle" | "asking" | "installing" | "starting";
  readonly last: LastAction | null;
  /** The agent session a setup started, which no later action clears. */
  readonly tracing: SessionId | null;
  /** Where an ask would go now; a "wait" outcome stays only while this is still "wait". */
  readonly route: ReturnType<typeof askRoute>;
}

export interface SetupAgentView {
  /** An action runs: both buttons wait. */
  readonly busy: boolean;
  /** "Set up tracing" is offered: nothing runs and no setup has started a session yet. */
  readonly canSetUp: boolean;
  readonly ask: AskLine;
  readonly setUp: SetUpLine;
}

const askLineOf = ({ phase, last, route }: SetupAgentInput): AskLine => {
  if (phase !== "idle" || last === null || last.by !== "ask") return AskLine.None();

  return last.outcome.kind === "waiting" && route !== "wait"
    ? AskLine.None()
    : AskLine.Outcome({ outcome: last.outcome });
};

const setUpLineOf = ({ phase, last }: SetupAgentInput): SetUpLine => {
  if (phase === "installing") return SetUpLine.Installing();

  if (phase === "starting") return SetUpLine.Starting();

  return phase === "idle" && last !== null && last.by === "setUp"
    ? SetUpLine.Ended({ outcome: last.outcome })
    : SetUpLine.None();
};

export const setupAgentViewOf = (input: SetupAgentInput): SetupAgentView => ({
  busy: input.phase !== "idle",
  canSetUp: input.phase === "idle" && input.tracing === null,
  ask: askLineOf(input),
  setUp: setUpLineOf(input),
});

/** Requests' no-spans line (08-3): setup's own line, or the started session after a later ask. */
export const noSpansLineOf = (input: SetupAgentInput): SetUpLine => {
  const line = setUpLineOf(input);

  return SetUpLine.$is("None")(line) && input.phase === "idle" && input.tracing !== null
    ? SetUpLine.Ended({ outcome: { kind: "started", sessionId: input.tracing } })
    : line;
};
