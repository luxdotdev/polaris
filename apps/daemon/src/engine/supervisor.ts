/**
 * Supervises each Agent Session's Harness: opens it, hands it Turns, and maps
 * the `HarnessEvent`s it (or a followed terminal UI) reports to domain events
 * and session machine inputs.
 */
import { markDelivery, markReportedStart, recordSend } from "./scheduleDelivery.ts";
import {
  ApprovalRequest,
  type Attachment,
  BackgroundTask,
  Compaction,
  DomainEvent,
  NotFound,
  type SessionId,
  Subagent,
  type TurnId,
  TurnItem,
} from "@polaris/protocol";
import { Context, Effect, Exit, Layer, Option, Predicate, Scope, Stream } from "effect";
import { SecretRequests } from "./secretRequests.ts";
import { redactAsked } from "./session.approvals.ts";
import { checkDelivery, turnForDelivery } from "./session.model.ts";
import { type HarnessError, HarnessEvent, type TurnDelivery } from "../harness/HarnessDriver.ts";
import type { AcpOpenOptions } from "../harness/acp/AcpDriver.ts";
import { ApprovalPolicy, type ServiceError } from "../services.ts";
import {
  ConstellationHarness,
  type ConstellationHarnessService,
} from "../constellation/composition/attachments.ts";
import {
  ConstellationLiveness,
  type ConstellationLivenessService,
} from "../constellation/liveness.ts";
import {
  foldNavigatorReply,
  hasNavigatorChannel,
  isWatchOutput,
} from "../constellation/navigator/channel.ts";
import { CommitIdentities } from "../coAuthors/identities.ts";
import { logRedactedError, logRedactedWarning, shownSoFar } from "../secrets/liveRedaction.ts";
import { LiveItem } from "../store/EventStore.ts";
import { type ReadModel, workingTurn } from "../store/model.ts";
import { suggestReply } from "./suggestedReplies.ts";
import { emptyQuota, readQuota, UsageIndex } from "../usage/service.ts";
import { Availability } from "../harness/availability/Availability.ts";
import { namesUsageLimit, usageLimitOf, usableLimitHint } from "./limits.ts";
import { contextChanged, contextUsageOf } from "./context.ts";
import { withForkContext } from "./fork.ts";
import { SharedMemoryEligibility } from "../sharedMemory/eligibility.ts";
import { SharedMemory } from "../sharedMemory/service.ts";
import { sharedMemoryAtStartup } from "../sharedMemory/startup.ts";
import {
  EngineRuntime,
  type EventSource,
  type LiveHarness,
  type Progress,
  type SignalResult,
} from "./runtime.ts";
import {
  prepareSubagentMode,
  deferredUserTurns,
  queuedTurnToRun,
  refuseUserTurn,
  turnDelivery,
} from "./supervisor.turns.ts";
import { ShareBook } from "../shares/identities.ts";
import { PairingBook, queueAccess } from "./queueAccess.ts";
import { resetSeatAtLimit } from "../constellation/liveness/resume.ts";
import { withWorkerAdmission } from "../resources/workerAdmission.ts";
import { nativeTurnStarted } from "./supervisor.native.ts";
import { HarnessTurnAliases } from "./supervisor.aliases.ts";
import type { ShellTurn } from "./supervisor.shell.ts";
import { DEFAULT_HARNESS_START_TIMEOUT, timedStart } from "./supervisor.start.ts";
import { TurnPatchBudgets } from "./patchBudget.ts";
import { attachmentLost } from "./supervisor.exit.ts";
import { commandCodes, withRealCwd, worktreeCreated } from "./supervisor.worktrees.ts";
import { harnessRecordedError } from "./supervisor.errors.ts";
import { inspectorDenial, inspectorRefusal, isInspector } from "./supervisor.inspector.ts";
import { shortHostName } from "../service/hostName.ts";
import {
  blocksDelivery,
  deliveryOwner,
  failDelivery,
  sendPrompt,
  stopUndelivered,
} from "./supervisor.delivery.ts";

type HarnessEventOf<Tag extends HarnessEvent["_tag"]> = Extract<HarnessEvent, { _tag: Tag }>;

export interface TurnToRun {
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly prompt: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly steerExisting?: boolean;
  readonly fresh?: boolean;
  /** The user's shell command the Turn runs before the Harness reads it (`RunShellCommand`). */
  readonly shellCommand?: string | null;
}

const make = (
  rt: EngineRuntime["Service"],
  policy: Option.Option<ApprovalPolicy["Service"]>,
  attachments: ConstellationHarnessService,
  liveness: ConstellationLivenessService,
  limitSources: {
    usage: Option.Option<UsageIndex["Service"]>;
    availability: Option.Option<Availability["Service"]>;
  },
  secrets: SecretRequests["Service"],
  shares: Option.Option<ShareBook["Service"]>,
  pairings: Option.Option<PairingBook["Service"]>,
  memory: SharedMemory["Service"] | undefined,
  eligibility: SharedMemoryEligibility["Service"] | undefined
): Supervisor["Service"] => {
  const { store, live, progress } = rt;
  const patchBudgets = new TurnPatchBudgets();
  const codes = commandCodes(rt);
  // A live secret printed by a command never reaches the log or a Client (ADR 0089).
  const redact = secrets.files.redact;
  const redactText = secrets.files.redactText;
  const deltas = secrets.files.deltas;
  const redactNullable = (text: string | null) => (text === null ? null : redactText(text));

  const onExited = (sessionId: SessionId, entry: EventSource, error: string | null, at: string) =>
    attachmentLost(rt, sessionId, entry, redactNullable(error), at, () => deltas.end([sessionId]));

  const recordApproval = (
    sessionId: SessionId,
    e: HarnessEventOf<"ApprovalRequested">,
    openedAt: string
  ) => {
    const { exact, ...shown } = redactAsked(e, redactText);

    if (exact !== null) live.get(sessionId)?.exactAnswers.set(e.requestId, exact);

    return rt.signal(sessionId, {
      type: "harness.approvalRequested",
      request: new ApprovalRequest({
        id: e.requestId,
        sessionId,
        turnId: e.turnId,
        kind: e.kind,
        subagentId: e.subagentId ?? null,
        ...shown,
        openedAt,
      }),
    });
  };

  /** True when the policy answered the request itself, on the session's live Harness. */
  const answeredByPolicy = (
    sessionId: SessionId,
    entry: EventSource,
    e: HarnessEventOf<"ApprovalRequested">
  ) =>
    Effect.gen(function* () {
      const harness = live.get(sessionId);

      if (harness === undefined || harness !== entry) return false;
      const record = (yield* store.model).sessions.get(sessionId);

      if (record === undefined) return false;

      // An Inspector is denied whatever the policy says; other sessions ask the policy, if any.
      const decision = isInspector(record.session)
        ? inspectorDenial
        : Option.isNone(policy)
          ? null
          : yield* policy.value.decide({
              sessionId,
              harness: record.session.harness,
              kind: e.kind,
              title: e.title,
              detail: e.detail,
            });

      if (decision === null) return false;
      yield* harness.session
        .respond(e.requestId, decision)
        .pipe(Effect.catchCause(logRedactedWarning("answering an approval by policy failed")));

      return true;
    });

  const openHarness = (sessionId: SessionId, delivery?: TurnDelivery, startupTurn?: TurnId) =>
    Effect.gen(function* () {
      const existing = live.get(sessionId);

      if (existing !== undefined && existing.subagentMode === undefined) return existing;
      const model = yield* store.model;
      const record = model.sessions.get(sessionId);

      if (record === undefined) {
        return yield* new NotFound({ what: "session", id: sessionId });
      }

      yield* checkDelivery(record.session);
      const driver = existing?.driver ?? (yield* rt.registry.get(record.session.harness));
      yield* prepareSubagentMode(driver, model, record, existing);

      if (existing !== undefined) return existing;
      const inspector = isInspector(record.session);
      const refusal = inspector ? inspectorRefusal(driver.capabilities, driver.kind) : null;

      if (refusal !== null) return yield* refusal;

      const readOnly = inspector || (Option.isSome(policy) && policy.value.readOnly(sessionId));

      // Read-only drops the Polaris tools, but for an Inspector: its verdict server stays.
      const attachment = yield* attachments.open(
        sessionId,
        readOnly && !inspector,
        inspector || driver.capabilities.constellations === true
          ? "all"
          : driver.capabilities.constellationWorker === true
            ? "worker"
            : "plain"
      );

      const startup =
        startupTurn !== undefined && record.session.subagent === undefined && delivery !== undefined
          ? yield* sharedMemoryAtStartup({
              turnId: startupTurn,
              canDeliver: delivery.canDeliver,
              readOnly,
              session: record.session,
              memory,
              eligibility,
              canAttach: driver.canAttachSharedMemory,
            })
          : undefined;

      const scope = yield* Scope.make();

      const options = {
        sessionId,
        ...attachment,
        cwd: record.session.cwd,
        permissionMode: record.session.permissionMode,
        model: record.session.model,
        effort: record.session.effort,
        serviceTier: record.session.serviceTier,
        daybreak: record.session.daybreak,
        resumeCursor: record.session.harnessCursor,
        delivery,
        readOnly,
        requireNativePermissionMode: record.session.subagent !== undefined,
      } satisfies AcpOpenOptions;

      const session = yield* driver
        .open(startup === undefined ? options : { ...options, sharedMemoryStartup: startup })
        .pipe(
          Scope.provide(scope),
          Effect.onError(() => Scope.close(scope, Exit.void))
        );

      const entry: LiveHarness = {
        driver,
        session,
        scope,
        consumer: null,
        exactAnswers: new Map(),
        stopping: false,
        ...(record.session.subagent !== undefined && { subagentMode: options.permissionMode }),
      };

      rt.detachedOwners.attached(sessionId);
      live.set(sessionId, entry);
      entry.consumer = yield* Effect.forkIn(consume(sessionId, entry), rt.engineScope);

      return entry;
    });

  const consume = (sessionId: SessionId, entry: LiveHarness): Effect.Effect<void> =>
    entry.session.events.pipe(
      Stream.runForEach((event) =>
        observed(sessionId, entry, event).pipe(
          Effect.catchCause(logRedactedError(`handling ${event._tag} for ${sessionId} failed`))
        )
      ),
      // EOF ends the attachment, not necessarily the native work.
      Effect.andThen(
        Effect.suspend(() =>
          entry.stopping
            ? Effect.void
            : recorded(sessionId, entry, (at) => onExited(sessionId, entry, null, at)).pipe(
                Effect.catchCause(logRedactedError("handling exit failed"))
              )
        )
      )
    );

  const turnAliases = new HarnessTurnAliases<EventSource>();

  const startsTurn = HarnessEvent.$is("TurnStarted");
  const isDelta = HarnessEvent.$is("ItemDelta");
  const endsTurn = HarnessEvent.$is("TurnEnded");
  const endsSubagent = HarnessEvent.$is("SubagentEnded");

  const publishDelta = Effect.fnUntraced(function* (
    sessionId: SessionId,
    event: HarnessEventOf<"ItemDelta">
  ) {
    // Drivers can emit text deltas before they identify their item (including assistant prose).
    if (event.field === "text") {
      const model = yield* store.model;

      if (
        hasNavigatorChannel(model, sessionId) ||
        (yield* isWatchOutput(store, model, sessionId, event.turnId))
      )
        return;
    }

    const stream = [sessionId, event.turnId, event.itemId, event.field, event.subagentId ?? ""];
    const text = deltas.push(stream, event.text);

    if (text === "") return;

    yield* store.publishEphemeral(
      LiveItem.Delta({
        sessionId,
        turnId: event.turnId,
        itemId: event.itemId,
        field: event.field,
        text,
        subagentId: event.subagentId ?? null,
      })
    );
  });

  const onHarnessEvent = (
    sessionId: SessionId,
    entry: EventSource,
    event: HarnessEvent
  ): Effect.Effect<void, ServiceError> =>
    isDelta(event)
      ? Effect.suspend(() => (entry.stopping ? Effect.void : publishDelta(sessionId, event)))
      : recorded(sessionId, entry, (at) => onHarnessRecord(sessionId, entry, event, at));

  const observed = (sessionId: SessionId, entry: EventSource, event: HarnessEvent) => {
    const canonical = turnAliases.resolve(entry, event);

    const activity = rt.touchIdle(sessionId);

    const handled = onHarnessEvent(sessionId, entry, canonical);

    // A native run merged into this Turn is not a receipt for the scheduled prompt.
    const processing = (
      startsTurn(event) && !entry.stopping
        ? markReportedStart(rt, sessionId, event).pipe(Effect.andThen(handled))
        : handled
    ).pipe(Effect.andThen(liveness.observe(sessionId, canonical, Date.now())));

    const completed =
      endsTurn(canonical) || endsSubagent(canonical)
        ? processing.pipe(Effect.tap(() => Effect.sync(() => turnAliases.ended(entry, canonical))))
        : processing;

    return activity === null ? completed : completed.pipe(Effect.andThen(activity));
  };

  /** Runs `handle` with the time, unless the source is being stopped on purpose. */
  const recorded = (
    sessionId: SessionId,
    entry: EventSource,
    handle: (at: string) => Effect.Effect<void, ServiceError>
  ) =>
    Effect.gen(function* () {
      if (entry.stopping) return;
      yield* handle(yield* rt.now);
    });

  const onHarnessRecord = (
    sessionId: SessionId,
    entry: EventSource,
    event: HarnessEvent,
    at: string
  ): Effect.Effect<void, ServiceError> =>
    HarnessEvent.$match(event, {
      CursorAssigned: (e) =>
        rt.recordFor(sessionId, (record) =>
          record.session.harnessCursor === e.cursor
            ? []
            : [
                DomainEvent.cases.SessionCursorUpdated.make({
                  sessionId,
                  harnessCursor: e.cursor,
                }),
              ]
        ),
      TurnStarted: (e) => nativeTurnStarted(rt, turnAliases, sessionId, entry, e, at),
      ItemDelta: () => Effect.void, // handled by onHarnessEvent
      ItemUpdated: (e) => onItemUpdated(sessionId, e),
      ItemCompleted: (e) => onItemCompleted(sessionId, e),
      ApprovalRequested: (e) =>
        answeredByPolicy(sessionId, entry, e).pipe(
          Effect.flatMap((answered) => (answered ? Effect.void : recordApproval(sessionId, e, at)))
        ),
      ApprovalWithdrawn: (e) => {
        live.get(sessionId)?.exactAnswers.delete(e.requestId);

        return rt.signal(sessionId, {
          type: "harness.approvalWithdrawn",
          requestId: e.requestId,
        });
      },
      TurnEnded: (e) => onTurnEnded(sessionId, e, at),
      BackgroundTasksChanged: (e) =>
        rt.signal(sessionId, {
          type: "harness.backgroundTasksChanged",
          tasks: e.tasks.map(
            ({ id, kind, description }) =>
              new BackgroundTask({ id, kind, description: redactText(description) })
          ),
          reportsPending: e.reportsPending ?? false,
        }),
      SubagentStarted: (e) =>
        rt.signal(sessionId, {
          type: "harness.subagentStarted",
          subagent: new Subagent({
            id: e.subagentId,
            sessionId,
            turnId: e.turnId,
            parentItemId: e.parentItemId,
            title: redactText(e.title),
            agent: e.agent,
            model: e.model,
            background: e.background ?? null,
            status: "working",
            startedAt: at,
            endedAt: null,
          }),
        }),
      SubagentEnded: (e) =>
        rt.signal(sessionId, {
          type: "harness.subagentEnded",
          subagentId: e.subagentId,
          status: e.status,
          report: redactNullable(e.report ?? null),
          at,
        }),
      TitleSuggested: (e) => {
        const title = redactText(e.title);

        return rt.recordFor(sessionId, (record) =>
          record.titleLocked ||
          record.session.subagent !== undefined ||
          record.session.title === title
            ? []
            : [DomainEvent.cases.SessionRenamed.make({ sessionId, title })]
        );
      },
      ReplySuggested: (e) =>
        rt.recordFor(sessionId, (record) =>
          suggestReply(record, e.turnId, redactText(e.text), "harness")
        ),
      ContextUsed: (e) =>
        rt.recordFor(sessionId, (record) => {
          const usage = contextUsageOf(e, record.session.contextUsage);

          const compacted =
            e.compacted === undefined
              ? []
              : [
                  DomainEvent.cases.SessionCompacted.make({
                    sessionId,
                    compaction: new Compaction({
                      turnId: workingTurn(record)?.id ?? null,
                      trigger: e.compacted.trigger,
                      beforeTokens: e.compacted.beforeTokens,
                      afterTokens: e.compacted.afterTokens,
                      at,
                    }),
                  }),
                ];

          return compacted.length > 0 || contextChanged(record.session.contextUsage, usage)
            ? [...compacted, DomainEvent.cases.SessionContextUsed.make({ sessionId, usage })]
            : [];
        }),
      WorktreeCreated: (e) => worktreeCreated(rt, sessionId, e.path),
      Exited: (e) => onExited(sessionId, entry, e.error, at),
    }).pipe(Effect.asVoid);

  // A running command's output may end inside a live secret; that tail waits for the next update.
  const heldOutput = (item: TurnItem) =>
    TurnItem.guards.CommandExecution(item)
      ? TurnItem.cases.CommandExecution.make({ ...item, output: shownSoFar(item.output) })
      : item;

  const repliesToWatch = (
    model: ReadModel,
    sessionId: SessionId,
    { item, turnId }: HarnessEventOf<"ItemUpdated" | "ItemCompleted">
  ) =>
    TurnItem.guards.AssistantMessage(item)
      ? isWatchOutput(store, model, sessionId, turnId)
      : Effect.succeed(false);

  const onItemUpdated = Effect.fnUntraced(function* (
    sessionId: SessionId,
    event: HarnessEventOf<"ItemUpdated">
  ) {
    const items = progress.get(sessionId) ?? new Map<string, Progress>();
    const subagentId = event.subagentId ?? null;
    const model = yield* store.model;

    const fromWatch = yield* repliesToWatch(model, sessionId, event);

    const located = yield* withRealCwd(event.item, items.get(event.item.id)?.item);
    yield* codes.seen(model, { sessionId, turnId: event.turnId, item: located });
    const item = heldOutput(foldNavigatorReply(redact(located), model, sessionId, fromWatch));
    items.set(item.id, { turnId: event.turnId, item, subagentId });
    progress.set(sessionId, items);

    yield* store.publishEphemeral(
      LiveItem.ItemProgress({ sessionId, turnId: event.turnId, item, subagentId })
    );
  });

  const onItemCompleted = Effect.fnUntraced(function* (
    sessionId: SessionId,
    event: HarnessEventOf<"ItemCompleted">
  ) {
    const located = yield* withRealCwd(
      event.item,
      progress.get(sessionId)?.get(event.item.id)?.item
    );

    progress.get(sessionId)?.delete(event.item.id);
    // Its held delta tail is dropped: the completed item carries the full, redacted text.
    deltas.end([sessionId, event.turnId, event.item.id]);

    const model = yield* store.model;

    const fromWatch = yield* repliesToWatch(model, sessionId, event);

    const { turnId, subagentId = null } = event;

    const stored = redact(patchBudgets.take(`${sessionId}:${turnId}`, located));
    const kept = { item: stored, redactText: secrets.files.redactorNow() };

    const record = (completed: TurnItem) =>
      rt.recordFor(sessionId, (_record, current) => {
        // An item with its code may come after a wait: what became secret since is redacted too.
        const shown = completed === stored ? stored : redact(completed);
        const item = foldNavigatorReply(shown, current, sessionId, fromWatch);

        return [DomainEvent.cases.TurnItemCompleted.make({ sessionId, turnId, item, subagentId })];
      });

    yield* codes.complete(model, { sessionId, turnId, item: located }, kept, record);
  });

  /** All seats go through the Session machine when a Plan Limit interrupts a Turn. */
  const limitOf = (sessionId: SessionId, event: HarnessEventOf<"TurnEnded">, at: string) =>
    Effect.gen(function* () {
      if (event.status !== "failed" || (event.limit === undefined && !namesUsageLimit(event.error)))
        return null;
      const model = yield* store.model;
      const record = model.sessions.get(sessionId);

      if (record === undefined) return null;

      const hint = usableLimitHint(event.limit, Date.parse(at));

      if (hint !== null) return hint;
      const { usage, availability } = limitSources;

      const connectedProviders =
        record.session.harness === "fx" && Option.isSome(availability)
          ? ((yield* availability.value.get("cache-only")).harnesses.find(
              (row) => row.harness === "fx"
            )?.connectedProviders ?? null)
          : null;

      const snapshot = Option.isSome(usage) ? yield* readQuota(usage.value) : emptyQuota;

      return usageLimitOf({
        error: event.error,
        hint: event.limit,
        harness: record.session.harness,
        model: record.session.model,
        connectedProviders,
        ...snapshot,
        now: at,
      });
    });

  /** The machine started the head of the queue: hand it to the Harness, after this event's work. */
  const runQueued = (sessionId: SessionId, ended: SignalResult) =>
    Effect.gen(function* () {
      const queued = queuedTurnToRun(sessionId, ended);

      if (queued === null) return;
      const owner = deliveryOwner(rt, sessionId);

      yield* withWorkerAdmission(
        store,
        sessionId,
        rt.serially(sessionId)(deliverTurn(queued))
      ).pipe(
        Effect.flatMap((delivered) =>
          delivered === undefined
            ? failDelivery(rt, queued, "The queued Turn's worker admission was retired", owner)
            : Effect.void
        ),
        Effect.catchCause(logRedactedError("running a queued Turn failed")),
        Effect.forkIn(rt.engineScope)
      );
    });

  const onTurnEnded = (sessionId: SessionId, event: HarnessEventOf<"TurnEnded">, at: string) =>
    Effect.gen(function* () {
      rt.dropProgress(sessionId, event.turnId);
      patchBudgets.end(`${sessionId}:${event.turnId}`);
      deltas.end([sessionId, event.turnId]);
      const after = yield* rt.capture(sessionId, event.turnId, "after");

      const limit = yield* limitOf(sessionId, event, at);
      const access = yield* queueAccess(store, shares, pairings, sessionId);

      const errorRecorded =
        event.status === "failed" && (yield* harnessRecordedError(store, event.turnId));

      const ended = yield* rt.signalWith(
        sessionId,
        (record, model, _assigned, barred) => {
          const turn = record?.turns.find((candidate) => candidate.id === event.turnId);

          return {
            type: "harness.turnEnded",
            turnId: event.turnId,
            status: event.status,
            error: redactNullable(event.error),
            checkpoint: after,
            limit:
              limit === null || turn === undefined
                ? null
                : {
                    ...limit,
                    resetSeat: resetSeatAtLimit(model, turn),
                  },
            barred,
            errorRecorded,
            at,
          };
        },
        { barred: access }
      );

      yield* runQueued(sessionId, ended);
    });

  const deliverTurn = (input: TurnToRun): Effect.Effect<boolean, ServiceError> =>
    Effect.suspend(() => {
      const wasLive = live.has(input.sessionId);
      let refusalReported = false;
      let currentOwner = deliveryOwner(rt, input.sessionId);

      return Effect.scoped(
        Effect.gen(function* () {
          const { sessionId, turnId, prompt, attachments } = input;
          const turn = yield* turnForDelivery((yield* store.model).sessions.get(sessionId), turnId);

          if (turn === undefined) return false;

          if (turn.checkpointBefore === null) yield* recordBefore(sessionId, turnId);

          if (input.steerExisting === true) {
            const current = (yield* store.model).sessions
              .get(sessionId)
              ?.turns.find((t) => t.id === turnId);

            if (current?.status !== "working" || !live.has(sessionId)) return false;
          }

          yield* rt.cancelIdle(sessionId);
          // Before opening: a Harness may report its cursor as soon as it opens.
          const session = (yield* store.model).sessions.get(sessionId)?.session;

          const basePrompt =
            session !== undefined &&
            session.parentSessionId !== null &&
            session.forkedFromTurnId !== null &&
            session.harnessCursor === null
              ? yield* withForkContext(store, session, session.parentSessionId, prompt)
              : prompt;

          // Co-author trailers load once the Host has had a Share; until then nobody is credited.
          const coAuthors = (yield* (yield* CommitIdentities).any)
            ? yield* Effect.promise(() => import("../coAuthors/index.ts"))
            : null;

          const trailers =
            coAuthors === null
              ? []
              : yield* coAuthors
                  .sessionTrailers(store, sessionId, null)
                  .pipe(Effect.orElseSucceed(() => []));

          const promptInput =
            coAuthors === null || trailers.length === 0
              ? basePrompt
              : `${basePrompt}\n\n${coAuthors.coAuthorNote(trailers)}`;

          const delivery = turnDelivery(rt, sessionId, turnId);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              if (rt.launchingArgvMode.get(sessionId)?.turnId === turnId)
                rt.launchingArgvMode.delete(sessionId);
            })
          );

          yield* markDelivery(rt, turn, "opening");

          const entry = yield* timedStart(
            openHarness(sessionId, delivery, input.fresh === true ? turnId : undefined),
            session?.harness ?? "harness",
            rt.config.harnessStartTimeout ?? DEFAULT_HARNESS_START_TIMEOUT,
            shortHostName(),
            sessionId
          );

          currentOwner = deliveryOwner(rt, sessionId, entry);
          yield* rt.signal(sessionId, { type: "harness.opened" });

          const turnInput = {
            turnId,
            admitsStartupMemory: input.fresh === true,
            prompt: promptInput,
            attachments,
            model: turn.model,
            effort: turn.effort,
            serviceTier: turn.serviceTier,
            daybreak: turn.daybreak,
          };

          if (yield* blocksDelivery(rt, entry, input, delivery, wasLive)) return true;

          if (input.shellCommand != null) {
            yield* startShellTurn({ sessionId, command: input.shellCommand, turnInput });

            return true;
          }

          if (input.steerExisting === true)
            return yield* (entry.session.steerTurn?.(turnInput) ?? Effect.succeed(false)).pipe(
              Effect.tapError((error) =>
                Effect.sync(() => {
                  refusalReported = error.recorded === true;
                })
              )
            );
          const keepHarness = wasLive && entry.driver.kind === "codex";
          yield* recordSend(
            rt,
            turn,
            sendPrompt(rt, sessionId, entry, turnInput, delivery, keepHarness)
          );

          return true;
        })
      ).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            if (Predicate.isTagged(error, "HarnessError") && error.reconnectStopped) {
              const keepHarness = wasLive && live.get(input.sessionId)?.driver.kind === "codex";

              return yield* stopUndelivered(rt, input, keepHarness, currentOwner);
            }

            if (input.steerExisting === true) {
              if (!refusalReported) yield* refuseUserTurn(rt, input, error.message);
            } else if (!(yield* stopUndelivered(rt, input, wasLive, currentOwner))) {
              yield* failDelivery(rt, input, error.message, currentOwner);
            }

            return true;
          })
        )
      );
    });

  const endInterrupted = (sessionId: SessionId, turnId: TurnId) =>
    Effect.flatMap(rt.now, (at) =>
      onTurnEnded(
        sessionId,
        HarnessEvent.TurnEnded({ turnId, status: "interrupted", error: null }),
        at
      )
    );

  // Loaded on a session's first shell command, so the Daemon's start-up never pays for it.
  const startShellTurn = (turn: ShellTurn) =>
    Effect.promise(() => import("./supervisor.shell.ts")).pipe(
      Effect.flatMap(({ shellTurns }) => shellTurns(rt, endInterrupted).start(turn))
    );

  const enqueue = deferredUserTurns(rt, deliverTurn);

  const runTurn = (input: TurnToRun): Effect.Effect<void, ServiceError> =>
    input.steerExisting === true ? enqueue(input) : deliverTurn(input).pipe(Effect.asVoid);

  const recordBefore = (sessionId: SessionId, turnId: TurnId) =>
    Effect.gen(function* () {
      const before = yield* rt.capture(sessionId, turnId, "before");

      if (before === null) return;
      yield* rt.recordFor(sessionId, () => [
        DomainEvent.cases.CheckpointRecorded.make({
          sessionId,
          turnId,
          ref: before.ref,
          commit: before.commit,
        }),
      ]);
    });

  return { openHarness, onHarnessEvent: observed, runTurn };
};

export class Supervisor extends Context.Service<
  Supervisor,
  {
    /** The session's running Harness, opened (resuming its cursor) if needed. */
    readonly openHarness: (
      sessionId: SessionId
    ) => Effect.Effect<LiveHarness, NotFound | ServiceError | HarnessError>;
    /** Handle one event a Harness or a followed terminal UI reported. */
    readonly onHarnessEvent: (
      sessionId: SessionId,
      entry: EventSource,
      event: HarnessEvent
    ) => Effect.Effect<void, ServiceError>;
    /** Capture the before-checkpoint, make sure the Harness runs, and hand it the Turn. */
    readonly runTurn: (turn: TurnToRun) => Effect.Effect<void, ServiceError>;
  }
>()("polaris/daemon/engine/Supervisor") {
  static readonly layer = Layer.effect(
    Supervisor,
    Effect.gen(function* () {
      return make(
        yield* EngineRuntime,
        yield* Effect.serviceOption(ApprovalPolicy),
        yield* ConstellationHarness,
        yield* ConstellationLiveness,
        {
          usage: yield* Effect.serviceOption(UsageIndex),
          availability: yield* Effect.serviceOption(Availability),
        },
        yield* SecretRequests,
        yield* Effect.serviceOption(ShareBook),
        yield* Effect.serviceOption(PairingBook),
        Option.getOrUndefined(yield* Effect.serviceOption(SharedMemory)),
        Option.getOrUndefined(yield* Effect.serviceOption(SharedMemoryEligibility))
      );
    })
  );
}
