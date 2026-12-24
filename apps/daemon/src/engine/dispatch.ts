/**
 * `dispatch`: resolve what the decider needs from outside (attachments, a path
 * probe, Harness capabilities, an old Turn), decide and commit, ack, then fork
 * the command's reactor, serialized per session.
 */
import {
  Actor,
  type AttemptId,
  Command,
  type CommandId,
  CommandRejected,
  DomainEvent,
  NotFound,
  normalizeDaybreak,
  type NotGranted,
  type Grant,
  type SessionId,
  type Starter,
  type ShareRole,
  RiskSummaryRef,
  type Sequence,
  type SteerRecall,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import {
  Clock,
  Context,
  Effect,
  Fiber,
  Layer,
  Match,
  Option,
  Predicate,
  Result,
  Semaphore,
} from "effect";
import { daybreakRefusal } from "../harness/codex/daybreakRefusal.ts";
import { sharedRevertRefusal } from "../accept/reactor.ts";
import { ShareBook } from "../shares/identities.ts";
import { isSessionShared } from "../shares/shared.ts";
import { PairingBook, queueAccess, teammateApproves } from "./queueAccess.ts";
import { admitAttributedText } from "../store/attributedText.ts";
import { CommitResult, type ProtectTransfer } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { reservedReceiptNamespace } from "../store/receipts.ts";
import { liveRedaction } from "../secrets/liveRedaction.ts";
import { decide, type DecideContext } from "./decider.ts";
import { SessionGrants } from "./sessionGrants.ts";
import { Reactors } from "./reactors.ts";
import { EngineRuntime } from "./runtime.ts";
import { RecallAnswers, recallWithin } from "./steerRecall.ts";
import { authorizeMemoryDecision, isMemoryDecision } from "../sharedMemory/decisionAuthority.ts";
import { withSessionInput } from "./sessionBoundary.ts";
import { subagentDecisionRefusal } from "./approvals/subagents.ts";
import { loadPairConfinement, pairConfinementRefusal } from "./pairConfinement.ts";
import { admitSessionControl } from "../sharedMemory/crossSession.ts";
import {
  loadSubagentPairing,
  sessionActionGrant,
  type SubagentDispatch,
} from "./sessionGrantPolicy.ts";
import { resetAdmissionOf, withWorkerAdmission } from "../resources/workerAdmission.ts";
import { resumeDue } from "../constellation/liveness/resume.ts";
import { endedAssignment } from "./retryAssignment.ts";
import { startsTrusted, WorkspaceStartTrust } from "../workspaces/startTrust.ts";
import { subagentSendTurnId } from "../subagents/delivery/attribution.ts";
import {
  childStopAdmission,
  needsStopPreflight,
  requireChildStopsConfirmed,
} from "./workspaceRemoval.ts";

/** Only the Daemon's own commands may use a reserved receipt: a reset, or a Schedule's firing. */
const receiptNamespaceOf = (starter: Starter | undefined, reset: boolean) => {
  if (reset) return "reset" as const;

  return Predicate.isTagged(starter, "Schedule") ? ("schedule" as const) : undefined;
};

export interface DispatchInput {
  readonly commandId: CommandId;
  readonly command: Command;
  /** Label of the sending Client device, from its `hello`. */
  readonly deviceLabel: string;
  /** Who sent it (ENG-398); a token-less Client when left out. */
  readonly actor?: Actor;
  readonly extensionGrant?: Grant | null;
  readonly agentSessionId?: SessionId | undefined;
  readonly subagentAction?: SubagentDispatch;
  readonly starter?: Starter;
  /** Set only by the transport handler after its authenticated Actor passed the Grant gate. */
  readonly agentAuthorized?: boolean;
  /** A Teammate's Share role on the session (`DecideContext.shareRole`). */
  readonly shareRole?: ShareRole | null;
  /** Trusted, live enrolled Desktop authority; never decoded from an RPC payload. */
  readonly memoryOwner?: (() => boolean) | undefined;
  /**
   * Checked inside the commit against the model it decides on; a reason refuses the command
   * without a receipt, so the same id may be tried again. A Schedule's firing uses it.
   */
  readonly admit?: ((model: ReadModel) => string | null) | undefined;
  /** Events committed with the command's own, read from them: a Schedule's handoff (ADR 0145). */
  readonly also?:
    | ((model: ReadModel, events: ReadonlyArray<DomainEvent>) => ReadonlyArray<DomainEvent>)
    | undefined;
}

interface PreparedInput extends DispatchInput {
  readonly reset?: Pick<ResetContinue, "key" | "onSubmit">;
}

interface ResetContinue {
  readonly commandId: CommandId;
  readonly sessionId: SessionId;
  readonly key: string;
  readonly onSubmit: () => void;
}

export type Dispatch = (
  input: DispatchInput
) => Effect.Effect<
  { readonly sequence: Sequence | null; readonly recall?: SteerRecall; readonly queued?: boolean },
  CommandRejected | NotFound | NotGranted
>;

/** What is at `path`; the probe is loaded on first use. */
const probed = (path: string) =>
  Effect.promise(async () => (await import("./pathProbe.ts")).probePath(path));

/** Commands that start a Turn: they wait at the session's boundary and need worker admission. */
const TURN_COMMANDS = [
  "SendTurn",
  "Continue",
  "Retry",
  "SendFeedback",
  "RunShellCommand",
  "CompactSession",
] as const;

const sessionOfCommand = (command: Command) => ("sessionId" in command ? command.sessionId : null);

/** A user's shell command as the log keeps it: a live secret typed into it is redacted (ADR 0089). */
const recordedCommand = (command: Command): Command => {
  const live = Predicate.isTagged(command, "RunShellCommand") ? liveRedaction() : null;

  return live === null || !Predicate.isTagged(command, "RunShellCommand")
    ? command
    : Command.cases.RunShellCommand.make({ ...command, command: live.text(command.command) });
};

type PromptControl = Extract<
  Command,
  { readonly sessionId: SessionId } & ({ readonly prompt: string } | { readonly text: string })
>;

const carriesPrompt = (command: PromptControl, edited: () => boolean) =>
  Match.valueTags(command, {
    StartSession: (c) => c.prompt.length > 0 || c.attachments.length > 0,
    SendTurn: (c) => c.prompt.length > 0 || c.attachments.length > 0,
    Steer: (c) => c.text.length > 0 || (c.attachments?.length ?? 0) > 0,
    EditQueuedTurn: edited,
  });

const controlDelivery = (
  caller: SessionId | null | undefined,
  command: Command,
  edited: () => boolean
) => {
  if (
    caller == null ||
    !("sessionId" in command && ("prompt" in command || "text" in command)) ||
    caller === command.sessionId
  )
    return undefined;

  return (protect: ProtectTransfer) =>
    admitAttributedText([caller], command.sessionId, protect, carriesPrompt(command, edited)).pipe(
      Effect.flatMap((admitted) =>
        admitted
          ? Effect.void
          : Effect.fail(new NotFound({ what: "session", id: command.sessionId }))
      )
    );
};

const make = Effect.gen(function* () {
  const rt = yield* EngineRuntime;
  const grants = yield* SessionGrants;
  const { react, stopChild } = yield* Reactors;
  const { store } = rt;
  const withChildStops = yield* childStopAdmission(rt, stopChild);

  const approvalAuthority = (
    model: ReadModel,
    command: Extract<Command, { _tag: "RespondToApproval" }>,
    ctx: DecideContext,
    memoryOwner: DispatchInput["memoryOwner"]
  ) => {
    const refused = subagentDecisionRefusal(
      model.sessions.get(command.sessionId)?.session,
      ctx.actor,
      ctx.agentSessionId !== undefined
    );

    if (refused !== null) return refused;

    return isMemoryDecision(command.requestId) &&
      !authorizeMemoryDecision(store, model, command.requestId, command.sessionId, memoryOwner)
      ? "Only an enrolled desktop app can answer this pending Shared Memory approval."
      : null;
  };

  const book = yield* Effect.serviceOption(ShareBook);
  const pairings = yield* Effect.serviceOption(PairingBook);
  const startTrust = yield* Effect.serviceOption(WorkspaceStartTrust);

  /**
   * A Workspace the user's Client created or cloned is trusted before its ack (ADR 0124). A
   * retried command (Duplicate) runs it again, so a failed write is repaired; it is idempotent.
   */
  const trustAtStart = (input: DispatchInput, actor: Actor, result: CommitResult) =>
    Effect.gen(function* () {
      const { command } = input;

      if (Option.isNone(startTrust) || !Predicate.isTagged(command, "RegisterWorkspace")) return;

      const earns = startsTrusted({
        origin: command.origin,
        actor,
        agentSessionId: input.agentSessionId,
      });

      if (!earns) return;

      const registered = CommitResult.$is("Committed")(result)
        ? result.envelopes.map((e) => e.event).find(DomainEvent.isAnyOf(["WorkspaceRegistered"]))
            ?.workspace
        : [...(yield* store.model).workspaces.values()].find((w) => w.path === command.path);

      if (registered !== undefined) yield* startTrust.value.record(registered);
    });

  const recalls = new RecallAnswers();
  /** Steers whose reaction hasn't handed them to the Harness yet, by their `commandId`. */
  const steering = new Map<CommandId, Fiber.Fiber<void>>();

  const resolveAttachments = (commandId: CommandId, command: Command) =>
    Effect.gen(function* () {
      if (
        !Predicate.isTagged(command, "StartSession") &&
        !Predicate.isTagged(command, "SendTurn") &&
        !Predicate.isTagged(command, "SendFeedback") &&
        !Predicate.isTagged(command, "Steer")
      )
        return [];
      const ids = command.attachments ?? [];

      if (ids.length === 0) return [];

      const found = yield* rt.attachmentStore
        .get(ids)
        .pipe(
          Effect.mapError(
            (error) => new CommandRejected({ commandId, reason: `attachments: ${error.message}` })
          )
        );

      const byId = new Map(found.map((attachment) => [attachment.id, attachment]));
      const missing = ids.filter((id) => !byId.has(id));

      if (missing.length > 0) {
        return yield* new CommandRejected({
          commandId,
          reason: `unknown attachments: ${missing.join(", ")}`,
        });
      }

      return ids.flatMap((id) => byId.get(id) ?? []);
    });

  /** What the session's Harness driver declares, for the commands that depend on it. */
  const driverCan = (
    command: Command,
    tag:
      | "Steer"
      | "SetModel"
      | "StopBackgroundTasks"
      | "BackgroundCommand"
      | "StopSubagent"
      | "RunShellCommand"
      | "CompactSession",
    can:
      | "steer"
      | "steerAttachments"
      | "switchModel"
      | "stopBackground"
      | "backgroundCommand"
      | "stopSubagent"
      | "shellCommand"
      | "compact"
  ) =>
    Effect.gen(function* () {
      if (!Predicate.isTagged(command, tag)) return false;
      const model = yield* store.model;
      const record = model.sessions.get(command.sessionId);

      if (record === undefined) return false;
      const driver = yield* rt.registry.get(record.session.harness).pipe(Effect.option);

      return Option.isSome(driver) && driver.value.capabilities[can] === true;
    });

  const daybreakCheck = Effect.fnUntraced(function* (command: Command) {
    if (!Command.guards.SetModel(command)) return;
    const session = (yield* store.model).sessions.get(command.sessionId)?.session;

    if (session?.harness !== "codex") return;

    const pick = normalizeDaybreak({
      model: command.model,
      daybreak: command.daybreak ?? session.daybreak,
    });

    if (Result.isFailure(pick) || !pick.success.daybreak) return;
    const driver = yield* rt.registry.get(session.harness).pipe(Effect.option);
    const listing = Option.getOrUndefined(driver)?.listModels;

    if (!listing) return;

    return yield* listing.pipe(
      Effect.match({
        onFailure: (error) => ({ refusal: error.message }),
        onSuccess: (models) => ({
          refusal: daybreakRefusal(models, pick.success.model)?.message ?? null,
        }),
      })
    );
  });

  const permissionSettings = (command: Command) =>
    Effect.gen(function* () {
      if (
        !Predicate.isTagged(command, "StartSession") &&
        !Predicate.isTagged(command, "SetPermissionMode")
      )
        return null;

      const harness = Predicate.isTagged(command, "StartSession")
        ? command.harness
        : (yield* store.model).sessions.get(command.sessionId)?.session.harness;

      if (harness === undefined) return null;
      const driver = yield* rt.registry.get(harness).pipe(Effect.option);

      const capabilities = Option.getOrUndefined(driver)?.capabilities;

      return {
        refusal: capabilities?.refusedModes?.[command.permissionMode] ?? null,
        argvSession:
          capabilities?.modeOnArgv && Predicate.isTagged(command, "SetPermissionMode")
            ? command.sessionId
            : null,
      };
    });

  const forkRefusedModes = (command: Command) =>
    Predicate.isTagged(command, "ForkSession")
      ? rt.registry.get(command.harness).pipe(
          Effect.option,
          Effect.map((driver) => Option.getOrUndefined(driver)?.capabilities.refusedModes)
        )
      : Effect.succeed(undefined);

  /** For BackgroundCommand: the ids of the session's commands running now. */
  const runningCommands = (command: Command): ReadonlyArray<string> =>
    Predicate.isTagged(command, "BackgroundCommand")
      ? [...(rt.progress.get(command.sessionId)?.values() ?? [])].flatMap(({ item }) =>
          Predicate.isTagged(item, "CommandExecution") && item.status === "running" ? [item.id] : []
        )
      : [];

  const namedTurn = (command: Command) => {
    if (Predicate.isTagged(command, "ForkSession"))
      return rt.findTurn(command.fromSessionId, command.fromTurnId).pipe(Effect.orDie);

    if (Predicate.isTagged(command, "AcceptTurns"))
      return rt.findTurn(command.sessionId, command.throughTurnId).pipe(Effect.orDie);

    if (Predicate.isTagged(command, "AddComment"))
      return rt.findTurn(command.sessionId, command.anchor.turnId).pipe(Effect.orDie);

    return Effect.succeed(null);
  };

  /** A revert that would clobber another Agent Session's files is refused before deciding. */
  const refuseSharedRevert = (commandId: CommandId, command: Command) =>
    Effect.gen(function* () {
      if (!Predicate.isTagged(command, "AcceptTurns")) return;

      const reason = yield* sharedRevertRefusal(store, command).pipe(
        Effect.catch((error) =>
          Effect.succeed(`couldn't check the other Agent Sessions here: ${error.message}`)
        )
      );

      if (reason !== null) return yield* new CommandRejected({ commandId, reason });
    });

  const judgedSummary = (command: Command) =>
    Predicate.isTagged(command, "RecordVerdict")
      ? store.review.riskSummary(RiskSummaryRef.cases.ById.make({ summaryId: command.summaryId }))
      : Effect.succeed(null);

  /** For SendTurn: whether a live Share covers the session, so the Turn may queue. */
  const isShared = (command: Command) =>
    Effect.gen(function* () {
      if (!Predicate.isTagged(command, "SendTurn") || Option.isNone(book)) return false;
      const shares = yield* book.value.all;

      if (shares.length === 0) return false;

      return isSessionShared(
        yield* store.model,
        shares,
        command.sessionId,
        yield* Clock.currentTimeMillis
      );
    });

  /** For a Teammate's SendTurn: whether their live Share holds `approve`, as it may queue. */
  const approvesNow = (command: Command, actor: Actor | undefined) =>
    Effect.gen(function* () {
      if (!Predicate.isTagged(command, "SendTurn") || actor === undefined) return null;

      return teammateApproves(
        yield* store.model,
        command.sessionId,
        Option.isSome(book) ? yield* book.value.all : null,
        yield* Clock.currentTimeMillis,
        actor
      );
    });

  // Bound concurrent automatic Continues through the Harness handoff (ADR 0130).
  const resetStarts = yield* Semaphore.make(2);

  const ownsReset = (
    model: ReadModel,
    sessionId: SessionId,
    assigned: AttemptId | null | undefined,
    key: string
  ) =>
    assigned !== undefined &&
    resumeDue(model, sessionId, resetAdmissionOf(store, sessionId), assigned)?.key === key;

  const refuseReset = (commandId: CommandId) =>
    Effect.fail(
      new CommandRejected({ commandId, reason: "The quota hold no longer owns this seat" })
    );

  const reactAfterCommit = Effect.fnUntraced(function* (
    input: Parameters<typeof react>[0],
    waitForHandoff: boolean
  ) {
    const { commandId, command, result } = input;
    const sessionId = sessionOfCommand(command);

    if (sessionId !== null && result.envelopes.length > 0)
      yield* rt.touchIdle(sessionId) ?? Effect.void;

    const reaction = react(input).pipe(
      Effect.catchCause((cause) => Effect.logError(`reacting to ${command._tag} failed`, cause)),
      Effect.ensuring(Effect.sync(() => steering.delete(commandId)))
    );

    const handoff = sessionId === null ? reaction : rt.serially(sessionId)(reaction);

    if (waitForHandoff && sessionId !== null) {
      const { awaitResetHandoff } = yield* Effect.promise(() => import("./resetHandoff.ts"));

      return yield* awaitResetHandoff(rt, sessionId, result.envelopes, handoff);
    }

    const fiber = yield* Effect.forkIn(handoff, rt.engineScope);

    if (Predicate.isTagged(command, "Steer")) steering.set(commandId, fiber);
  });

  const commitPrepared = Effect.fnUntraced(function* (
    input: PreparedInput,
    ctx: DecideContext,
    argvSession: SessionId | null,
    childStopsConfirmed: boolean
  ) {
    const { commandId, command, agentSessionId } = input;
    const target = sessionOfCommand(command);

    const caller = Predicate.isTagged(ctx.actor, "RemoteAgent") ? null : agentSessionId;

    const guarded =
      caller !== undefined &&
      target !== null &&
      caller !== target &&
      (sessionActionGrant({ rpc: "dispatch", command }) === "turn" ||
        Predicate.isTagged(command, "StartSession"));

    let before: ReadModel | null = null;
    let editedQueue = false;
    const admitDelivery = controlDelivery(caller, command, () => editedQueue);

    const reset =
      input.reset !== undefined && Predicate.isTagged(command, "Continue")
        ? { ...input.reset, sessionId: command.sessionId }
        : undefined;

    const retried = Predicate.isTagged(command, "Retry") ? command.sessionId : undefined;

    reset?.onSubmit();

    // The decider records this form; the reactor runs the command as the user typed it.
    const recorded = recordedCommand(command);

    const decideCommand = (model: ReadModel, assigned: AttemptId | null | undefined) => {
      before = model;
      const unadmitted = input.admit?.(model) ?? null;

      if (unadmitted !== null)
        return Effect.fail(new CommandRejected({ commandId, reason: unadmitted }));

      if (reset !== undefined && !ownsReset(model, reset.sessionId, assigned, reset.key))
        return refuseReset(commandId);

      const ended = retried === undefined ? null : endedAssignment(model, retried, assigned);

      if (ended !== null) return Effect.fail(new CommandRejected({ commandId, reason: ended }));

      const approvalRefusal = Predicate.isTagged(command, "RespondToApproval")
        ? approvalAuthority(model, command, ctx, input.memoryOwner)
        : null;

      if (approvalRefusal !== null)
        return Effect.fail(new CommandRejected({ commandId, reason: approvalRefusal }));

      if (argvSession !== null) {
        const running =
          rt.launchingArgvMode.get(argvSession) ??
          rt.live.get(argvSession)?.session.runningPermissionMode?.();

        return decide(model, recorded, { ...ctx, argvMode: { running: running ?? null } });
      }

      const decision = decide(model, recorded, ctx);

      if (needsStopPreflight(command))
        return decision.pipe(
          Effect.tap(() =>
            requireChildStopsConfirmed(model, command, commandId, childStopsConfirmed)
          )
        );

      if (admitDelivery === undefined || !Predicate.isTagged(command, "EditQueuedTurn"))
        return decision;

      return decision.pipe(
        Effect.map((events) => {
          editedQueue = events.some(DomainEvent.guards.QueuedTurnEdited);

          return events;
        })
      );
    };

    const result = yield* store
      .commit({
        commandId,
        internalReceipt: receiptNamespaceOf(input.starter, reset !== undefined),
        readTurnAssignment: reset?.sessionId ?? retried,
        recordRejection: reset === undefined && input.admit === undefined,
        authorize: guarded ? admitSessionControl(store, caller, target) : undefined,
        admitDelivery,
        decide: (model, _protect, _staged, assigned) =>
          decideCommand(model, assigned).pipe(
            Effect.map((events) => [...events, ...(input.also?.(model, events) ?? [])])
          ),
      })
      .pipe(Effect.catchTag("ServiceError", (error) => Effect.die(error)));

    yield* trustAtStart(input, ctx.actor, result);

    if (CommitResult.$is("Committed")(result))
      yield* reactAfterCommit(
        {
          commandId,
          command,
          result,
          before: before ?? result.model,
          attachments: ctx.attachments,
        },
        reset !== undefined
      );

    if (!Predicate.isTagged(command, "RecallSteer"))
      return input.subagentAction !== undefined && CommitResult.$is("Committed")(result)
        ? {
            sequence: result.sequence,
            queued: result.envelopes.some(({ event }) => DomainEvent.guards.TurnQueued(event)),
          }
        : { sequence: result.sequence };

    if (CommitResult.$is("Committed")(result))
      recalls.set(commandId, yield* recallWithin(rt, steering.get(command.steerId), command));

    const recall = recalls.get(commandId);

    return recall === undefined
      ? { sequence: result.sequence }
      : { sequence: result.sequence, recall };
  });

  const commitCommand = Effect.fn("Engine.dispatch")(function* (input: PreparedInput) {
    const { commandId, command } = input;
    yield* refuseSharedRevert(commandId, command);

    const modes = yield* permissionSettings(command);

    const ctx = {
      commandId,
      agentSessionId: input.agentSessionId,
      subagentAction: input.subagentAction,
      subagentPairing: input.subagentAction === undefined ? undefined : yield* loadSubagentPairing,
      pairConfinement: input.agentSessionId === undefined ? undefined : yield* loadPairConfinement,
      starter: input.starter,
      now: yield* rt.now,
      deviceLabel: input.deviceLabel,
      actor: input.actor ?? Actor.cases.Client.make({}),
      extensionGrant: input.extensionGrant ?? null,
      shareRole: input.shareRole ?? null,
      shared: yield* isShared(command),
      teammateApproves: yield* approvesNow(command, input.actor),
      barred: Predicate.isTagged(command, "ResumeQueue")
        ? yield* queueAccess(store, book, pairings, command.sessionId)
        : [],
      newTurnId:
        input.subagentAction !== undefined &&
        "control" in input.subagentAction &&
        Command.guards.SendTurn(command)
          ? subagentSendTurnId()
          : TurnId.make(`turn_${crypto.randomUUID()}`),
      newWorkspaceId: WorkspaceId.make(`ws_${crypto.randomUUID()}`),
      attachments: yield* resolveAttachments(commandId, command),
      pathProbe: Predicate.isTagged(command, "RegisterWorkspace")
        ? yield* probed(command.path)
        : null,
      canSteer: yield* driverCan(command, "Steer", "steer"),
      canSteerAttachments: yield* driverCan(command, "Steer", "steerAttachments"),
      daybreakCheck: yield* daybreakCheck(command),
      canSwitchModel: yield* driverCan(command, "SetModel", "switchModel"),
      canStopBackground: yield* driverCan(command, "StopBackgroundTasks", "stopBackground"),
      canBackgroundCommand: yield* driverCan(command, "BackgroundCommand", "backgroundCommand"),
      canStopSubagent: yield* driverCan(command, "StopSubagent", "stopSubagent"),
      runningCommands: runningCommands(command),
      canRunShellCommand: yield* driverCan(command, "RunShellCommand", "shellCommand"),
      canCompact: yield* driverCan(command, "CompactSession", "compact"),
      modeRefusal: modes?.refusal ?? null,
      forkRefusedModes: yield* forkRefusedModes(command),
      namedTurn: yield* namedTurn(command),
      judgedSummary: yield* judgedSummary(command),
    };

    const submit = (confirmed: boolean) =>
      commitPrepared(input, ctx, modes?.argvSession ?? null, confirmed);

    const destructive = needsStopPreflight(command);

    const prepared = destructive ? withChildStops(command, ctx, submit) : submit(true);

    if (
      !destructive &&
      !Predicate.isTagged(command, "Interrupt") &&
      !Predicate.isTagged(command, "SetPermissionMode")
    )
      return yield* prepared;

    // Once submitted, the commit and Stop handoff belong to the Engine.
    const owned = yield* Effect.forkIn(prepared, rt.engineScope, { startImmediately: true });

    return yield* Fiber.join(owned);
  });

  const dispatchAuthorized = (input: PreparedInput): ReturnType<Dispatch> => {
    const command = input.command;
    const commit = commitCommand(input);

    const committed = Command.isAnyOf(TURN_COMMANDS)(command)
      ? withSessionInput(
          store,
          command.sessionId,
          commit,
          Predicate.isTagged(command, "SendTurn")
            ? Effect.map(
                store.model,
                (model) =>
                  !model.sessions
                    .get(command.sessionId)
                    ?.turns.some((turn) => turn.status === "working")
              )
            : undefined
        )
      : commit;

    if (!Command.isAnyOf(TURN_COMMANDS)(command)) return committed;

    return admitTurn(input.commandId, command.sessionId, committed);
  };

  const admitTurn = <A, E, R>(
    commandId: CommandId,
    sessionId: SessionId,
    effect: Effect.Effect<A, E, R>
  ) =>
    withWorkerAdmission(store, sessionId, effect).pipe(
      Effect.flatMap((result) =>
        result === undefined
          ? Effect.fail(
              new CommandRejected({
                commandId,
                reason: "Worker admission closed while input was queued",
              })
            )
          : Effect.succeed(result)
      )
    );

  /** Before any session-input wait, so a hidden session answers as fast as an absent one. */
  const confinedRefusal = (caller: SessionId, command: Command) =>
    Effect.gen(function* () {
      const refusal = pairConfinementRefusal(
        yield* store.model,
        caller,
        command,
        yield* loadPairConfinement
      );

      if (refusal !== null) return yield* refusal;
    });

  const dispatch: Dispatch = (input) => {
    const reserved = reservedReceiptNamespace(input.commandId);

    if (reserved !== undefined && reserved !== receiptNamespaceOf(input.starter, false))
      return Effect.fail(
        new CommandRejected({ commandId: input.commandId, reason: "This command id is reserved" })
      );

    if (input.agentSessionId !== undefined)
      return Effect.andThen(
        confinedRefusal(input.agentSessionId, input.command),
        input.subagentAction !== undefined || input.agentAuthorized === true
          ? dispatchAuthorized(input)
          : grants
              .authorize(input.agentSessionId, { rpc: "dispatch", command: input.command })
              .pipe(Effect.flatMap(() => dispatchAuthorized(input)))
      );

    return dispatchAuthorized(input);
  };

  const waitForResetPermit = resetStarts.withPermit(Effect.void);

  const dispatchReset = Effect.fnUntraced(function* ({
    commandId,
    sessionId,
    key,
    onSubmit,
  }: ResetContinue) {
    const submit = commitCommand({
      commandId,
      command: Command.cases.Continue.make({ sessionId }),
      deviceLabel: "Polaris (resume at reset)",
      reset: { key, onSubmit },
    });

    const attempt = admitTurn(
      commandId,
      sessionId,
      withSessionInput(store, sessionId, resetStarts.withPermitsIfAvailable(1)(submit))
    );

    while (true) {
      // Never wait for the permit with admission pinned or for admission with a permit held.
      yield* waitForResetPermit;
      const model = yield* store.model;

      if (resumeDue(model, sessionId, resetAdmissionOf(store, sessionId))?.key !== key)
        return yield* refuseReset(commandId);
      const result = yield* attempt;

      if (Option.isSome(result)) return result.value;
    }
  });

  return Dispatcher.of({ dispatch, dispatchReset });
});

export class Dispatcher extends Context.Service<
  Dispatcher,
  {
    readonly dispatch: Dispatch;
    readonly dispatchReset: (input: ResetContinue) => ReturnType<Dispatch>;
  }
>()("polaris/daemon/engine/Dispatcher") {
  static readonly layer = Layer.effect(Dispatcher, make);
}
