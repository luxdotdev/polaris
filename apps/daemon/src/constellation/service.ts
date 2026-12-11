import { taskRef } from "./plan.ts";
import {
  type Attempt,
  type Capability,
  type CommandId,
  ConstellationCommand,
  type ConstellationId,
  ConstellationResult,
  ConstellationProposal,
  type ConstellationRejected,
  type CheckReceipt,
  type Sequence,
  type SessionId,
  type TaskProjection,
  inspecting,
} from "@polaris/protocol";
import { completedDismissals, leadDismissalsIn } from "./loop/leadDismissals.ts";
import { Context, Effect, Layer, Option, Predicate, Result } from "effect";
import { decideConstellation } from "../engine/constellation.ts";
import type {
  ConstellationBinding,
  ConstellationContext,
  RecordedCheck,
} from "../engine/constellation.inputs.ts";
import { type ConstellationRecord, graphEvent, stampKey } from "../store/constellation.ts";
import { EventStore } from "../store/EventStore.ts";
import { eventCapability, type ReadModel, workingTurn } from "../store/model.ts";
import { resolveHeads } from "./heads.ts";
import { IDLE_NEXT } from "./nextStep.ts";
import { finding, refusal } from "./decision.ts";
import { checkPlacedWorkerModes } from "./permissionCeiling.ts";
import { navigatorStateOf } from "./messages.ts";
import { ConstellationBranchStatus } from "./transfers/branches.ts";
import { ConstellationLiveness } from "./liveness.ts";
import { activeAttempt, projectTasks, enrichProjections } from "./projections.ts";
import { ConstellationOwner, ConstellationRuntime } from "./runtime.ts";
import { emptyResources } from "../resources/model.ts";
import { HostResources } from "../resources/service.ts";
import { type HostSlots } from "./slots.ts";
import { statusOutline, statusSince } from "./status.ts";
import { statusRetries } from "./statusRetries.ts";
import { projectRejection, projectStatus, withWorkerText } from "./statusPrivacy.ts";
import { ignoredTierNotes } from "./serviceTier.ts";
import { selfDispatchNotes } from "./selfDispatch.ts";
import { scopedResult, statusScope, type StatusView } from "./statusView.ts";
import { type LogbookScope, readBoundLogbook, subscribeLogbook } from "./logbook/index.ts";
import { subscribeConstellation } from "./streams.ts";
import { dispatchCommandId } from "./dispatchIdentity.ts";
import {
  constellationAgreements,
  loopReadingsHeld,
  pairingVisibility,
  SEES_EVERYTHING,
  seenLoopEvent,
  seenProjections,
  seenRecord,
  seenRejection,
  withheldEvent,
  withheldTasks,
} from "./sweeps/index.ts";
import {
  graphFree,
  prepareVerdict,
  verdictResult,
  type VerdictPreparation,
} from "./inspection/verdict.ts";
import { fenced, reviewStep } from "./inspection/fence.ts";
import { conflictNote, conflictSendBack, mergeConflictOf } from "./conflictSendBack.ts";
import { recordedChecks } from "./recordedChecks.ts";
import { CleanupReports, cleanupText } from "./cleanup/reports.ts";
import { claimCommits, type ReceiptMatch, receiptItem } from "./claimDraft.ts";
import { ConstellationSessionEffects } from "./delivery/inputs.ts";
import {
  admitNavigatorStart,
  decideNavigatorStart,
  navigatorLeadId,
  navigatorStarts,
  runLeadBrief,
  withNavigatorRelease,
} from "./navigator/index.ts";

import { Availability } from "../harness/availability/Availability.ts";
import { HarnessRegistry } from "../services.ts";
import { navigatorStartSettings, validateGraphSession } from "./navigator/startCheck.ts";

export const canRead = (binding: ConstellationBinding, record: ConstellationRecord) =>
  binding.kind === "user" ||
  binding.sessionId === record.graph.leadSessionId ||
  binding.sessionId === record.graph.navigatorSessionId ||
  record.graph.attempts.some((a) => a.sessionId === binding.sessionId && activeAttempt(a));

/** A worker's next step, by its own Attempt's state; it never dispatches or reviews (ENG-1234). */
const workerNext = (state: string) => {
  if (state === "review")
    return "Your Claim is in review. Wait for the Lead; claim again only if your branch head changes.";

  if (state === "blocked")
    return "You are blocked. End this Turn; acceptance or a Lead message resumes you.";

  return "Continue your Task; claim when your branch holds the work.";
};

const nextAction = (record: ConstellationRecord, reader?: SessionId) => {
  const own =
    reader === undefined || reader === record.graph.leadSessionId
      ? undefined
      : record.graph.attempts.findLast((a) => a.sessionId === reader && activeAttempt(a));

  if (own !== undefined) return workerNext(own.state);

  if (record.graph.attempts.some((a) => a.state === "review" && !inspecting(a)))
    return "Review the pending claims.";

  if (record.graph.openQuestions.length > 0) return "Answer the open questions.";

  return IDLE_NEXT;
};

export const graphResult = (
  record: ConstellationRecord,
  sequence: Sequence | null,
  json: boolean,
  projections: ReadonlyArray<TaskProjection> = projectTasks(record),
  sessions?: ReadModel["sessions"],
  host?: HostSlots,
  view: StatusView = {}
) =>
  scopedResult(
    record,
    graphFullResult(record, sequence, json, projections, sessions, host, view),
    statusScope(record, view)
  );

const graphFullResult = (
  record: ConstellationRecord,
  sequence: Sequence | null,
  json: boolean,
  projections: ReadonlyArray<TaskProjection>,
  sessions: ReadModel["sessions"] | undefined,
  host: HostSlots | undefined,
  view: StatusView
) =>
  new ConstellationResult({
    summary: statusOutline(record, sessions, host, view),
    next: nextAction(record, view.reader),
    revision: record.graph.revision,
    sequence,
    constellation: json ? record.graph : null,
    projections: json ? [...projections] : [],
    proposals: json
      ? [...record.proposals].map(
          ([proposalId, p]) =>
            new ConstellationProposal({
              proposalId,
              by: p.by,
              task: p.task,
              at: record.stamps.get(stampKey("proposal", proposalId)) ?? record.graph.updatedAt,
            })
        )
      : [],
  });

const references = (command: ConstellationCommand): ReadonlyArray<CheckReceipt> => {
  if (Predicate.isTagged(command, "Review") && Predicate.isTagged(command.action, "Accept"))
    return command.action.receipts;

  return [];
};

const occupied = (model: ReadModel, id: ConstellationId) =>
  new Set(
    [...model.constellations.values()]
      .filter((r) => r.graph.id !== id)
      .flatMap((r) => r.graph.attempts.filter(activeAttempt).map((a) => a.sessionId))
  );

/** What `binding` may not see of running paired Sweeps: nothing is kept from the user or the Lead. */
export const visibilityOf = (model: ReadModel, binding: ConstellationBinding) =>
  binding.kind === "session" ? pairingVisibility(model, binding.sessionId) : SEES_EVERYTHING;

const authorize = (model: ReadModel, id: ConstellationId, binding: ConstellationBinding) => {
  const record = model.constellations.get(id);

  if (record === undefined)
    return Effect.fail(
      refusal(undefined, [
        finding("E-NOT-FOUND", "The constellation does not exist", "Start it with plan."),
      ])
    );

  return canRead(binding, record)
    ? Effect.succeed(record)
    : Effect.fail(
        refusal(record, [
          finding(
            "E-AUTHORITY",
            "This session is not the current lead or an active worker",
            "This session no longer holds these tools for this Constellation; end this Turn."
          ),
        ])
      );
};

const make = Effect.gen(function* () {
  const store = yield* EventStore;
  const hostId = yield* ConstellationOwner;
  const runtime = yield* ConstellationRuntime;
  const liveness = yield* ConstellationLiveness;
  const branches = yield* ConstellationBranchStatus;

  // MCP commands run outside this Layer. Keep the services, not a snapshot of their data.
  const seatServices = {
    availability: Option.getOrUndefined(yield* Effect.serviceOption(Availability)),
    registry: Option.getOrUndefined(yield* Effect.serviceOption(HarnessRegistry)),
  };

  // Absent only where no Harness runs Turns; the Lead's first Turn is then committed, not run.
  const sessionEffects = yield* Effect.serviceOption(ConstellationSessionEffects);
  // Absent where no worktrees are placed: no worktree cleanup runs, so none is reported.
  const cleanupReports = yield* Effect.serviceOption(CleanupReports);
  // Absent in tests without Host resources; status then shows the configured cap only.
  const hostResources = yield* Effect.serviceOption(HostResources);

  /** The worktree cleanup a commit triggered (`sequence`), or the last one; as result lines. */
  const cleanupLines = Effect.fnUntraced(function* (
    id: ConstellationId,
    sequence?: Sequence | null
  ) {
    if (Option.isNone(cleanupReports)) return [];

    const results =
      sequence === undefined
        ? yield* cleanupReports.value.last(id)
        : yield* cleanupReports.value.forCommit(id, sequence);

    return results === null ? [] : [cleanupText(results)];
  });

  const readStatus = Effect.fn("Constellations.status")(function* (
    binding: ConstellationBinding,
    id: ConstellationId,
    json: boolean,
    input: StatusView = {}
  ) {
    const model = yield* store.model;
    const full = yield* authorize(model, id, binding);
    // A pair's worker reads the graph without its sibling pairs' work (ENG-1102).
    const visibility = visibilityOf(model, binding);
    const withheld = withheldTasks(visibility, full);
    const record = seenRecord(visibility, full);
    const { since, task } = input;

    const reader = binding.kind === "session" ? binding.sessionId : undefined;

    const leadDismissed = visibility.hidesLoopReadings(full.graph, true)
      ? undefined
      : completedDismissals(model, full.graph);

    const view: StatusView =
      withheld.size === 0 && visibility.sides.length === 0
        ? { ...input, reader, leadDismissed }
        : {
            ...input,
            reader,
            leadDismissed,
            held: {
              tasks: withheld,
              agreement: (review) => visibility.hidesAgreement(id, review),
              readings: (loop) => loopReadingsHeld(visibility, full.graph, loop),
            },
          };

    if (task !== undefined && !record.graph.tasks.some((t) => t.id === task))
      return yield* refusal(record, [
        finding(
          "E-TASK-UNKNOWN",
          `Task ${taskRef(task)} does not exist`,
          "Read status for the Task ids."
        ),
      ]);
    const observed = yield* liveness.read(record);

    const workerCap = Option.isSome(hostResources)
      ? yield* hostResources.value.get.pipe(
          Effect.map((snapshot) => snapshot.workerCap),
          Effect.option
        )
      : Option.none();

    const host: HostSlots = {
      hostId,
      resources: model.hostResources ?? emptyResources(),
      constellations: model.constellations,
      sessions: model.sessions,
      now: Date.now(),
      liveness: observed,
      providerRetries: yield* statusRetries(store, model, record, hostId, view).pipe(
        Effect.orElseSucceed(() => new Map())
      ),
      agreements: constellationAgreements(model.vulnerabilities, record.graph).filter(
        (agreement) => !visibility.hidesAgreement(id, agreement.taskId)
      ),
      workerCap: Option.getOrUndefined(workerCap),
    };

    const result = graphResult(
      record,
      null,
      json,
      seenProjections(
        withheld,
        enrichProjections(record, observed, {
          fetchedAttempts: yield* branches.read(record.graph),
        })
      ),
      model.sessions,
      host,
      since === undefined ? view : { ...view, workerText: undefined }
    );

    const projected = projectStatus(result, full, view.workerText);

    const cleaned = yield* cleanupLines(id);

    if (since === undefined)
      return cleaned.length === 0
        ? projected
        : new ConstellationResult({
            summary: [projected.summary, ...cleaned].join("\n"),
            next: projected.next,
            revision: projected.revision,
            sequence: projected.sequence,
            constellation: projected.constellation,
            projections: projected.projections,
            proposals: projected.proposals,
          });

    // A read of this graph's own stream; the Lead asks for it, no timer does.
    const events = yield* store
      .readConstellationEvents({ constellationId: id, after: 0, upTo: model.sequence })
      .pipe(
        Effect.mapError((error) =>
          refusal(record, [finding("E-STORE", error.message, "Retry status without since.")])
        )
      );

    const shown = events.filter((envelope) => {
      const event = graphEvent(envelope.event);

      return (
        event === null ||
        (!withheldEvent(full, withheld, event) &&
          seenLoopEvent(visibility, full.graph, event) !== null)
      );
    });

    return new ConstellationResult({
      summary: [
        statusSince(record, shown, since, model.sessions, host, view, full),
        ...cleaned,
      ].join("\n"),
      next: projected.next,
      revision: projected.revision,
      sequence: projected.sequence,
      constellation: projected.constellation,
      projections: projected.projections,
      proposals: projected.proposals,
    });
  });

  const heldRejection = (
    binding: ConstellationBinding,
    id: ConstellationId,
    error: ConstellationRejected,
    allow: Parameters<typeof projectRejection>[1],
    command?: ConstellationCommand
  ) =>
    Effect.map(store.model, (model) => {
      const record = model.constellations.get(id);

      return projectRejection(
        seenRejection(visibilityOf(model, binding), record, error),
        allow,
        record,
        command
      );
    });

  const status = (
    binding: ConstellationBinding,
    id: ConstellationId,
    json: boolean,
    view: StatusView = {}
  ) =>
    withWorkerText(
      store,
      binding,
      (allow) =>
        readStatus(binding, id, json, { ...view, workerText: allow }).pipe(
          Effect.matchEffect({
            onFailure: (error) => Effect.map(heldRejection(binding, id, error, allow), Result.fail),
            onSuccess: (value) => Effect.succeed(Result.succeed(value)),
          })
        ),
      view.metadataOnly === true ? "lookup" : "explicit"
    ).pipe(Effect.flatMap(Effect.fromResult));

  const resolveReference = Effect.fn("Constellations.resolve")(function* (
    binding: ConstellationBinding,
    id: ConstellationId,
    kind: "attempt" | "session" | "host" | "model",
    name: string
  ) {
    const model = yield* store.model;
    const record = yield* authorize(model, id, binding);
    let matches: ReadonlyArray<string> = [];

    if (kind === "attempt")
      matches = record.graph.attempts
        .filter(
          (a) =>
            a.id === name ||
            (a.taskId === name &&
              record.graph.attempts.findLast((other) => other.taskId === a.taskId)?.id === a.id)
        )
        .map((a) => a.id);

    if (kind === "session")
      matches = [
        ...new Set([
          ...[...model.sessions.values()].flatMap((r) =>
            r.session.id === name || r.session.title === name ? [r.session.id] : []
          ),
          ...record.graph.attempts.filter((a) => a.sessionId === name).map((a) => a.sessionId),
        ]),
      ];

    if (kind === "host" && (name === hostId || name === "local")) matches = [hostId];

    if (kind === "model") return name;

    if (matches.length !== 1)
      return yield* refusal(record, [
        finding(
          "E-REFERENCE",
          `${kind} ${name} is unknown or ambiguous`,
          kind === "host" ? "Use local (this Host), or omit host." : "Use an exact id from status."
        ),
      ]);

    return matches[0]!;
  });

  const resolve = (...args: Parameters<typeof resolveReference>) =>
    resolveReference(...args).pipe(
      Effect.catchTag("ConstellationRejected", (error) =>
        withWorkerText(store, args[0], (allow) =>
          heldRejection(args[0], args[1], error, allow)
        ).pipe(Effect.flatMap(Effect.fail))
      )
    );

  /** A reference this Host can't read is left out; the decider refuses the receipt. */
  const checksOf = (model: ReadModel, receipts: ReadonlyArray<CheckReceipt>) =>
    recordedChecks(
      store,
      hostId,
      model,
      receipts.flatMap((r) => (Predicate.isTagged(r, "Verified") ? [r.item] : []))
    );

  const nothingPrepared: VerdictPreparation = {
    attempts: [],
    newLeadSessionId: null,
    claimProbe: null,
    recordedChecks: [],
  };

  /** A Dispatch whose id already committed is a duplicate: preparing it again could only refuse. */
  const dispatchedBefore = (input: ConstellationCommand, commandId: CommandId) =>
    Predicate.isTagged(input, "Dispatch")
      ? store.hasCommandReceipt(commandId).pipe(Effect.orElseSucceed(() => false))
      : Effect.succeed(false);

  /** Prepare against the model as it stands, then commit; a review step runs this fenced. */
  const committed = Effect.fnUntraced(function* (
    binding: ConstellationBinding,
    commandId: CommandId,
    given: ConstellationCommand
  ) {
    const before = yield* store.model;

    const storeRefused = (error: { readonly message: string }) =>
      refusal(before.constellations.get(given.constellationId), [
        finding("E-STORE", error.message, "Retry the same call with the same requestId."),
      ]);

    // A verdict names its own writer; the decider checks the Inspector's binding itself.
    if (before.constellations.has(given.constellationId) && !Predicate.isTagged(given, "Inspect"))
      yield* authorize(before, given.constellationId, binding);

    yield* validateGraphSession(before, binding, given);
    const input = yield* resolveHeads(before, hostId, given);

    const { defaults, navigatorOn, navigatorLead } = yield* navigatorStartSettings(
      seatServices,
      before,
      binding,
      input
    );

    const decide = (
      model: ReadModel,
      prepared: VerdictPreparation,
      recorded: ReadonlyArray<RecordedCheck>
    ) => {
      const record = model.constellations.get(input.constellationId);

      const resourceHolders = [...(model.hostResources?.resources.values() ?? [])].map(
        (resource) => ({
          hostId: resource.hostId,
          name: resource.name,
          holders: [...(model.hostResources?.leases.values() ?? [])].filter(
            (lease) => lease.resource === resource.name
          ).length,
        })
      );

      const askingLead =
        Predicate.isTagged(input, "LeadAsk") && record !== undefined
          ? model.sessions.get(record.graph.leadSessionId)
          : undefined;

      const ctx: ConstellationContext = {
        ...prepared,
        binding,
        hostId,
        now: new Date().toISOString(),
        recordedChecks: recorded,
        resourceHolders,
        defaults,
        occupiedSessions: occupied(model, input.constellationId),
        offlineSessionIds: new Set(),
        navigatorState: navigatorStateOf(model.sessions, record?.graph),
        leadTurnId: askingLead === undefined ? undefined : workingTurn(askingLead)?.id,
        commanded: true,
      };

      return record === undefined && navigatorStarts(input, navigatorOn)
        ? decideNavigatorStart(model, input, ctx, navigatorLead)
        : withNavigatorRelease(record, decideConstellation(record, input, ctx));
    };

    // Validate a new graph before preparing its integration worktree outside the store batch.
    if (
      Predicate.isTagged(input, "Plan") &&
      input.start !== undefined &&
      !before.constellations.has(input.constellationId)
    ) {
      const preflight = decide(before, nothingPrepared, []);

      if (preflight.rejection !== null) return yield* preflight.rejection;
    }

    const prepared: VerdictPreparation = Predicate.isTagged(input, "Inspect")
      ? yield* prepareVerdict(
          runtime,
          (attempt) =>
            Effect.zipWith(
              Effect.mapError(checksOf(before, attempt.claim?.receipts ?? []), storeRefused),
              runtime.relayedChecks?.(attempt) ?? Effect.succeed([]),
              (local, relayed) => [...local, ...relayed]
            ),
          { binding, input, model: before, commandId }
        )
      : (yield* dispatchedBefore(input, commandId))
        ? nothingPrepared
        : yield* runtime.prepare(binding, input, before, commandId);

    const navigatorStart = navigatorStarts(input, navigatorOn) ? input : null;
    let admitStart: ReturnType<typeof admitNavigatorStart>;

    const commit = yield* store
      .commit({
        commandId,
        admitDelivery:
          navigatorStart === null ? undefined : (protect) => admitStart?.(protect) ?? Effect.void,
        decide: Effect.fnUntraced(
          function* (model: ReadModel) {
            const record = model.constellations.get(input.constellationId);

            yield* validateGraphSession(model, binding, input);

            // Derive admission from the same title snapshot as the generated brief.
            if (navigatorStart !== null) {
              const lead = model.sessions.get(navigatorStart.start.leadSessionId);

              if (lead !== undefined)
                admitStart = admitNavigatorStart(binding, navigatorStart, lead.session.title);
            }

            yield* checkPlacedWorkerModes(record, model, hostId, prepared.attempts);

            // A verdict's Accept stands on the Claim's own receipts, as a Lead's Accept does.
            const claimReceipts =
              Predicate.isTagged(input, "Review") || Predicate.isTagged(input, "Inspect")
                ? (record?.graph.attempts.find((a) => a.id === input.attemptId)?.claim?.receipts ??
                  [])
                : [];

            const recorded: ReadonlyArray<RecordedCheck> = [
              ...prepared.recordedChecks,
              ...(yield* checksOf(model, [...references(input), ...claimReceipts])),
            ];

            const decision = decide(model, prepared, recorded);

            if (decision.rejection !== null) return yield* decision.rejection;

            return decision.events;
          },
          Effect.catchTag("ServiceError", (error) =>
            Effect.fail(
              refusal(before.constellations.get(input.constellationId), [
                finding("E-STORE", error.message, "Retry the same call with the same requestId."),
              ])
            )
          )
        ),
      })
      .pipe(Effect.catchTag("ServiceError", (error) => Effect.fail(storeRefused(error))));

    return {
      commit,
      prepared,
      input,
      navigatorStart,
    };
  });

  /** Accepted work a retarget's new branch lacks: said in its result, so the Lead carries it over. */
  const unmergedNote = (target: import("./runtime.ts").ConstellationPreparation["leadTarget"]) =>
    target === undefined || target.unmerged.length === 0
      ? []
      : [
          `${target.branch} does not contain accepted ${target.unmerged.join(", ")}: merge their branches into it yourself, or the work stays on the old lead branch.`,
        ];

  const noConflict: string | null = null;

  /** An Accept whose merge conflicted is sent back with the conflict's code instead (ENG-1149). */
  const sendBackOnConflict = Effect.fnUntraced(function* <A extends object, R>(
    input: ConstellationCommand,
    commandId: CommandId,
    rejection: ConstellationRejected,
    run: (id: CommandId, given: ConstellationCommand) => Effect.Effect<A, ConstellationRejected, R>
  ) {
    const found = mergeConflictOf(input, rejection);

    if (found === undefined) return yield* rejection;

    const sendBack = yield* conflictSendBack(yield* store.model, input, commandId, found);

    if (sendBack === null) return yield* rejection;

    const outcome = yield* run(sendBack.commandId, sendBack.command).pipe(
      Effect.catchTag("ConstellationRejected", () => Effect.fail(rejection))
    );

    return { ...outcome, conflict: conflictNote(sendBack.taskId, sendBack.base, found) };
  });

  const decided = Effect.fn("Constellations.command")(function* (
    binding: ConstellationBinding,
    callerId: CommandId,
    input: ConstellationCommand
  ) {
    const graph = (yield* store.model).constellations.get(input.constellationId)?.graph;
    const commandId = dispatchCommandId(graph, callerId, input);
    const verdict = Predicate.isTagged(input, "Inspect");

    // Preparing a verdict merges: nothing that could end its Inspection runs beside it.
    const run = (id: CommandId, given: ConstellationCommand) =>
      reviewStep(given)
        ? fenced(store, given.constellationId, committed(binding, id, given))
        : committed(binding, id, given);

    const {
      commit,
      prepared,
      input: resolved,
      navigatorStart,
      conflict,
    } = yield* run(commandId, input).pipe(
      Effect.map((outcome) => ({ ...outcome, conflict: noConflict })),
      Effect.catchTag("ConstellationRejected", (rejection) =>
        sendBackOnConflict(input, commandId, rejection, run)
      )
    );

    let cleanup: ReadonlyArray<string> = [];

    if (Predicate.isTagged(commit, "Committed")) {
      yield* runtime.afterCommit(binding, resolved, commit.envelopes);
      cleanup = yield* cleanupLines(input.constellationId, commit.sequence);

      if (navigatorStart !== null)
        yield* runLeadBrief(sessionEffects, navigatorStart, commit.envelopes);
    }

    const model = Predicate.isTagged(commit, "Committed") ? commit.model : yield* store.model;
    const record = model.constellations.get(input.constellationId);

    if (record === undefined)
      return yield* refusal(undefined, [
        finding("E-NOT-FOUND", "The constellation does not exist", "Start it with plan."),
      ]);

    if (verdict) return verdictResult(record.graph.revision, commit.sequence);

    const visibility = visibilityOf(model, binding);

    const visible = seenRecord(visibility, record);

    const projections = seenProjections(
      withheldTasks(visibility, record),
      enrichProjections(record, yield* liveness.read(record), {
        fetchedAttempts: yield* branches.read(record.graph),
      })
    );

    const leadDismissed = visibility.hidesLoopReadings(record.graph, true)
      ? undefined
      : completedDismissals(model, record.graph);

    const result = yield* withWorkerText(
      store,
      binding,
      (allow) =>
        Effect.sync(() =>
          projectStatus(
            graphResult(visible, commit.sequence, true, projections, model.sessions, undefined, {
              workerText: allow,
              leadDismissed,
            }),
            record,
            allow
          )
        ),
      "implicit"
    );

    const notes = [
      ...(Predicate.isTagged(commit, "Committed")
        ? [
            ...selfDispatchNotes(binding, prepared.attempts),
            ...ignoredTierNotes(input, record, prepared.attempts, model.sessions),
            ...(navigatorStart === null
              ? []
              : [
                  `You are this Constellation's Navigator. Its Lead, session ${navigatorLeadId(input.constellationId)}, has its brief and owns the graph: steer it with messages, don't plan or dispatch.`,
                ]),
          ]
        : []),
      ...unmergedNote(prepared.leadTarget),
      ...(conflict === null ? [] : [conflict]),
    ];

    return notes.length === 0 && cleanup.length === 0
      ? result
      : new ConstellationResult({
          summary: [result.summary, ...cleanup].join("\n"),
          next: [...notes, result.next].join(" "),
          revision: result.revision,
          sequence: result.sequence,
          constellation: result.constellation,
          projections: result.projections,
          proposals: result.proposals,
        });
  });

  const command = (
    binding: ConstellationBinding,
    commandId: CommandId,
    input: ConstellationCommand
  ) =>
    Predicate.isTagged(input, "Inspect")
      ? decided(binding, commandId, input).pipe(Effect.mapError(graphFree))
      : decided(binding, commandId, input).pipe(
          // A refusal's graph slice shows a sibling pair no more than status would.
          Effect.catchTag("ConstellationRejected", (error) =>
            withWorkerText(store, binding, (allow) =>
              heldRejection(binding, input.constellationId, error, allow, input)
            ).pipe(Effect.flatMap(Effect.fail))
          )
        );

  return {
    command,
    status,
    resolve,
    /** `capabilities`: what the Client announced; absent sends every event. */
    subscribe: (
      binding: ConstellationBinding,
      id: ConstellationId,
      after: Sequence | null,
      capabilities?: ReadonlyArray<Capability>
    ) =>
      subscribeConstellation(
        store,
        binding,
        id,
        after,
        liveness,
        branches,
        capabilities === undefined
          ? undefined
          : (event) => {
              const needed = eventCapability(event);

              return needed === null || capabilities.includes(needed);
            }
      ),
    leadDismissals: (id: ConstellationId) => Effect.map(store.model, leadDismissalsIn(id)),
    /**
     * A Task's Logbook, with its access check. A note goes through `command` as a `Note`: the
     * decider applies the write rule.
     */
    /** What a worker's claim may leave out: a receipt's item in its own session, its commits. */
    claimDraft: {
      receipt: (binding: ConstellationBinding, match: ReceiptMatch, attempt: Attempt) =>
        binding.kind === "session" &&
        binding.sessionId === attempt.sessionId &&
        hostId === attempt.hostId
          ? receiptItem(store, hostId, binding.sessionId, match, attempt.worktree)
          : Effect.fail(
              refusal(undefined, [
                finding("E-AUTHORITY", "Only a worker's session claims", "Claim as the worker."),
              ])
            ),
      commits: claimCommits,
    },
    logbook: {
      read: (binding: ConstellationBinding, scope: LogbookScope) =>
        readBoundLogbook(store, binding, scope),
      subscribe: (binding: ConstellationBinding, scope: LogbookScope) =>
        subscribeLogbook(store, binding, scope),
    },
  };
});

export class Constellations extends Context.Service<Constellations, Effect.Success<typeof make>>()(
  "polaris/daemon/constellation/Constellations"
) {
  static readonly layer = Layer.effect(Constellations, make);
}
