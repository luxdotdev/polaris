import { Effect, Result } from "effect";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { lastTurn, type SessionRecord } from "../store/model.ts";
import type { SessionInput } from "./session.inputs.ts";
import {
  AgentSession,
  DomainEvent,
  normalizeDaybreak,
  type Command,
  type TurnId,
} from "@polaris/protocol";

/** A settings change records no event when the next Turn would use the same settings. */
export const modelChanged = (
  session: AgentSession,
  settings: Pick<AgentSession, "model" | "effort" | "serviceTier" | "daybreak">
): DomainEvent | null => {
  if (
    session.model === settings.model &&
    session.effort === settings.effort &&
    session.daybreak === settings.daybreak &&
    session.serviceTier === settings.serviceTier
  )
    return null;

  const fields = {
    sessionId: session.id,
    model: settings.model,
    effort: settings.effort,
    serviceTier: settings.serviceTier,
  };

  return DomainEvent.cases.SessionModelChanged.make(
    session.daybreak === settings.daybreak ? fields : { ...fields, daybreak: settings.daybreak }
  );
};

export const sessionPick = (
  harness: string,
  model: string | null,
  daybreak: boolean | undefined
) => {
  const pick = normalizeDaybreak({ model, daybreak });

  if (Result.isFailure(pick)) return Result.fail(pick.failure.message);

  if (pick.success.daybreak && harness !== "codex")
    return Result.fail("Daybreak is only available for Codex");

  return Result.succeed(pick.success);
};

// Continue can reopen a Turn whose Model differs from the one used to open the Harness.
const deliveryRefusal = (
  session: AgentSession,
  turn?: Pick<AgentSession, "model" | "daybreak">
) => {
  const pick = sessionPick(session.harness, session.model, session.daybreak);

  if (Result.isFailure(pick)) return pick.failure;

  if (turn === undefined) return null;
  const resumed = sessionPick(session.harness, turn.model, turn.daybreak);

  return Result.isFailure(resumed) ? resumed.failure : null;
};

export const turnPickRefusal = (record: SessionRecord | undefined, input: SessionInput) => {
  if (record === undefined) return null;

  switch (input.type) {
    case "turn.send":
    case "turn.retry":
      return deliveryRefusal(record.session);
    case "turn.continue":
      return deliveryRefusal(record.session, lastTurn(record));
    default:
      return null;
  }
};

// A queued Turn or a Harness opened outside dispatch can also come from an older log.
export const checkDelivery = (
  session: AgentSession,
  turn?: Pick<AgentSession, "model" | "daybreak">
) => {
  const invalid = deliveryRefusal(session, turn);

  return invalid === null
    ? Effect.void
    : Effect.fail(
        new HarnessError({ harness: session.harness, message: invalid, notSubmitted: true })
      );
};

export const turnForDelivery = (record: SessionRecord | undefined, turnId: TurnId) => {
  if (record === undefined) return Effect.succeed(undefined);
  const turn = record.turns.find((t) => t.id === turnId);

  if (turn?.status !== "working") return Effect.succeed(undefined);

  return Effect.as(checkDelivery(record.session, turn), turn);
};

export const forkPick = (
  parent: AgentSession,
  command: Extract<Command, { _tag: "ForkSession" }>
) => {
  const inherits = parent.harness === command.harness;
  const model = command.model ?? (inherits ? parent.model : null);
  const daybreak = command.daybreak ?? (inherits && model === parent.model && parent.daybreak);

  return Result.map(sessionPick(command.harness, model, daybreak), (pick) => ({
    ...pick,
    effort: command.effort ?? (command.model === null && inherits ? parent.effort : null),
    serviceTier:
      command.harness === "codex"
        ? (command.serviceTier ?? (inherits ? parent.serviceTier : null))
        : null,
  }));
};
