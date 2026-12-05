/** Session actions from the authenticated MCP binding, always on this Host (ADR 0119). */
import {
  Command,
  CommandId,
  CommandRejected,
  DEFAULT_PERMISSION_MODE,
  type AgentSession,
  type HarnessKind,
  ModelId,
  PermissionMode,
  type ReasoningEffort,
  SessionStartInput,
  SessionId,
  SessionPlacement,
} from "@polaris/protocol";
import { Effect, Result, Schema, Struct } from "effect";
import type { Engine } from "../../engine/Engine.ts";
import type { EventStore } from "../../store/EventStore.ts";
import { placeStart, type PlacedStart } from "./placement.ts";

export const StartInput = Schema.Struct({
  ...SessionStartInput.fields,
  verb: Schema.Literal("start"),
});

export const SendInput = Schema.Struct({
  ...Struct.omit(Command.cases.SendTurn.fields, ["_tag"]),
  verb: Schema.Literal("send"),
  attachments: Schema.optionalKey(Command.cases.SendTurn.fields.attachments),
});

export const StopInput = Schema.Struct({
  ...Struct.omit(Command.cases.Interrupt.fields, ["_tag"]),
  verb: Schema.Literal("stop"),
});

export const SessionControlInput = Schema.Union([StartInput, SendInput, StopInput]);

export type SessionControlInput = typeof SessionControlInput.Type;

export interface SessionDefaults {
  readonly model: string | null;
  readonly effort: ReasoningEffort | null;
  readonly permissionMode: PermissionMode;
}

export type SessionDefaultsFor = (harness: HarnessKind) => SessionDefaults;

/** With no Host default saved: the Harness's model and effort, in the default mode (ENG-1062). */
export const safeSessionDefaults: SessionDefaultsFor = () => ({
  model: null,
  effort: null,
  permissionMode: DEFAULT_PERMISSION_MODE,
});

const rank = (mode: PermissionMode) => PermissionMode.literals.indexOf(mode);

/** A default never raises past the starting session's own mode, which would be refused. */
const cappedAt = (mode: PermissionMode, own: PermissionMode | undefined) =>
  own !== undefined && rank(mode) > rank(own) ? own : mode;

export const sessionStartCommand = (
  record: Pick<AgentSession, "workspaceId" | "harness"> & {
    /** The starting session's own mode; unset when a Client starts it. */
    readonly permissionMode?: PermissionMode;
  },
  input: Omit<typeof StartInput.Type, "verb">,
  defaults: SessionDefaultsFor
) => {
  const harness = input.harness ?? record.harness;
  const selected = defaults(harness);
  const model = input.model === undefined ? selected.model : input.model;

  return Command.cases.StartSession.make({
    sessionId: input.sessionId ?? SessionId.make(`session_${crypto.randomUUID()}`),
    workspaceId: input.workspaceId ?? record.workspaceId,
    harness,
    placement: input.placement ?? SessionPlacement.cases.InPlace.make({}),
    permissionMode:
      input.permissionMode ?? cappedAt(selected.permissionMode, record.permissionMode),
    model: model === null ? null : ModelId.make(model),
    effort: input.effort === undefined ? selected.effort : input.effort,
    serviceTier: input.serviceTier ?? null,
    prompt: input.prompt,
    attachments: input.attachments ?? [],
  });
};

type ControlEngine = Pick<Engine["Service"], "dispatch"> &
  Partial<Pick<Engine["Service"], "detectWorktrees">>;

/** Places a start; on a Worktree it doesn't know, records the Host's git worktrees and tries again. */
const placed = (
  store: EventStore["Service"],
  engine: ControlEngine,
  own: AgentSession,
  input: typeof StartInput.Type
) =>
  Effect.gen(function* () {
    const first = placeStart(yield* store.model, own, input);

    if (
      Result.isSuccess(first) ||
      !first.failure.undetected ||
      engine.detectWorktrees === undefined
    )
      return first;
    const detect = engine.detectWorktrees;
    const repos = [...(yield* store.model).workspaces.values()].filter((w) => w.isGitRepo);

    yield* Effect.forEach(repos, (workspace) => detect(workspace).pipe(Effect.ignore), {
      discard: true,
    });

    return placeStart(yield* store.model, own, input);
  });

export const sessionControl =
  (
    store: EventStore["Service"],
    engine: ControlEngine,
    defaults: SessionDefaultsFor = safeSessionDefaults
  ) =>
  (caller: SessionId, input: SessionControlInput) =>
    Effect.gen(function* () {
      const commandId = CommandId.make(crypto.randomUUID());
      const model = yield* store.model;
      const record = model.sessions.get(caller);

      if (record === undefined)
        return yield* new CommandRejected({
          commandId,
          reason: "This session is not on this Host.",
        });

      // A pair's worker of running paired Sweeps works alone (ENG-1102): another session
      // would carry its sibling pairs' work to it, or its own to them.
      const { pairingVisibility } = yield* Effect.promise(
        () => import("../../constellation/sweeps/visibility.ts")
      );

      const { sides, hidesSession } = pairingVisibility(model.constellations, caller);
      const reviews = sides.map((side) => side.review).join(", ");

      if (sides.length > 0 && (input.verb === "start" || hidesSession(input.sessionId)))
        return yield* new CommandRejected({
          commandId,
          reason: `This session is a pair of ${reviews}'s paired Sweeps and works alone until ${reviews} settles: it can't start, message or stop another session.`,
        });
      let command: Command;
      let start: PlacedStart | undefined;

      if (input.verb === "start") {
        const where = yield* placed(store, engine, record.session, input);

        if (Result.isFailure(where)) return yield* where.failure;
        start = where.success;
        command = sessionStartCommand(
          record.session,
          { ...input, workspaceId: start.workspaceId, placement: start.placement },
          defaults
        );
      } else if (input.verb === "send")
        command = Command.cases.SendTurn.make({
          sessionId: input.sessionId,
          prompt: input.prompt,
          attachments: input.attachments ?? [],
        });
      else command = Command.cases.Interrupt.make({ sessionId: input.sessionId });
      yield* engine.dispatch({
        commandId,
        command,
        deviceLabel: "Session tools",
        agentSessionId: caller,
      });

      const id = "sessionId" in command ? command.sessionId : "";

      return start === undefined
        ? `Session ${id}: ${input.verb} accepted.`
        : `Session ${id} is starting in ${start.where}.`;
    });
