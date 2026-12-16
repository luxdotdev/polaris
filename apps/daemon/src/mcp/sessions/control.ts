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
import { Effect, Predicate, Schema, Struct } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import { admitSessionControl } from "../../sharedMemory/crossSession.ts";
import { type CheckoutProbe, gitCheckout } from "./checkout.ts";
import { type PreparedStart, prepareStart, type StartEngine } from "./start.ts";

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

const startFields = Struct.omit(SessionStartInput.fields, [
  "sessionId",
  "attachments",
  "serviceTier",
]);

/**
 * The agent's start: no field it can't fill. Polaris mints the session id from the call, and no
 * tool mints attachment ids (ENG-1237, M19).
 */
export const AgentStartInput = Schema.Struct({
  ...startFields,
  model: Schema.optionalKey(
    Command.cases.StartSession.fields.model.annotate({
      description:
        "A model the Harness offers, as the Desktop App names it (default: the Host's default).",
    })
  ),
  verb: Schema.Literal("start"),
});

/** What `session_control` decodes: a start without server-minted fields, a send, a stop. */
export const AgentControlInput = Schema.Union([AgentStartInput, SendInput, StopInput]);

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
    ...Struct.pick(input, ["daybreak"]),
    prompt: input.prompt,
    attachments: input.attachments ?? [],
  });
};

/** A start's session id from its command id, so a retried start names the session it started. */
const startedSessionId = (commandId: CommandId) => {
  const hex = new Bun.CryptoHasher("sha256").update(commandId).digest("hex");

  return SessionId.make(
    `session_${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  );
};

/** What a retry answers when its command already has a receipt: nothing acts again. */
const alreadyDone = (input: SessionControlInput, commandId: CommandId) =>
  input.verb === "start"
    ? `Session ${input.sessionId ?? startedSessionId(commandId)} was already started by this request; nothing new started.`
    : `Session ${input.sessionId}: ${input.verb} was already accepted for this request; nothing was sent again.`;

export const sessionControl =
  (
    store: EventStore["Service"],
    engine: StartEngine,
    defaults: SessionDefaultsFor = safeSessionDefaults,
    probe: CheckoutProbe = gitCheckout
  ) =>
  (
    caller: SessionId,
    input: SessionControlInput,
    /** The call's id: a retry passes the same one, and the store's receipt keeps it from acting twice. */
    commandId: CommandId = CommandId.make(crypto.randomUUID())
  ) =>
    Effect.gen(function* () {
      const recipient = input.sessionId ?? startedSessionId(commandId);
      const receipt = store.hasCommandReceipt(commandId).pipe(Effect.orElseSucceed(() => false));

      const done = yield* recipient === caller
        ? receipt
        : store.memoryPrivacy.serialize(
            admitSessionControl(store, caller, recipient).pipe(Effect.andThen(receipt))
          );

      if (done) return alreadyDone(input, commandId);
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

      const { sides, hidesSession } = pairingVisibility(model, caller);
      const reviews = sides.map((side) => side.review).join(", ");

      if (sides.length > 0 && (input.verb === "start" || hidesSession(input.sessionId)))
        return yield* new CommandRejected({
          commandId,
          reason: `This session is a pair of ${reviews}'s paired Sweeps and works alone until ${reviews} settles: it can't start, message or stop another session.`,
        });
      let command: Command;
      let start: PreparedStart | undefined;

      if (input.verb === "start") {
        start = yield* prepareStart(store, engine, probe, defaults, caller, record.session, {
          ...input,
          sessionId: recipient,
        });
        command = start.command;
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
        agentAuthorized: start?.authorized === true,
      });

      const id = "sessionId" in command ? command.sessionId : "";

      if (start !== undefined) return startedText(start, id);

      if (input.verb === "stop")
        return `Session ${id}: stop sent; its Turn ends.\nNext: Read where it stopped with read_history {session: "${id}"}.`;

      const target =
        input.verb === "send" ? model.sessions.get(input.sessionId)?.session.state : undefined;

      return BUSY.has(target)
        ? `Session ${id} is busy (${target}): your message is queued and starts its next Turn when this one ends.\nNext: Read its reply with read_history {session: "${id}"} once that Turn ends.`
        : `Session ${id}: your message started a Turn.\nNext: Read its reply with read_history {session: "${id}"} once its Turn ends.`;
    });

const BUSY = new Set<unknown>(["starting", "working", "needs-you"]);

const startedText = (start: PreparedStart, id: string) => {
  const command = start.command;

  const how = Predicate.isTagged(command, "StartSession")
    ? ` (${command.harness} · ${command.model ?? "default model"} · ${command.permissionMode})`
    : "";

  return [
    `Session ${id}${how} is starting in ${start.where}.`,
    `Next: Read its reply with read_history {session: "${id}"} once its Turn ends.`,
  ].join("\n");
};
