import { Result } from "effect";
import { AgentSession, DomainEvent, normalizeDaybreak, type Command } from "@polaris/protocol";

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
