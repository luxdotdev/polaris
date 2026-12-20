import {
  type AttemptId,
  AttemptProgress,
  type TaskId,
  ConstellationProposal,
  type WorkerLiveness,
  Constellation,
  ConstellationEvent,
  type ConstellationId,
  ConstellationStreamItem,
  type EventEnvelope,
  type Sequence,
  Sequence as Seq,
} from "@polaris/protocol";
import { Effect, Predicate, Stream } from "effect";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";
import {
  type ConstellationRecord,
  graphEvent,
  pendingMessage,
  stampKey,
} from "../store/constellation.ts";
import type { EventStore } from "../store/EventStore.ts";
import { graphData } from "./data.ts";
import type { ReadModel } from "../store/model.ts";
import { finding, refusal } from "./decision.ts";
import type { BranchStatusService } from "./transfers/branches.ts";
import type { ConstellationLivenessService } from "./liveness.ts";
import { canReadLogbook } from "./logbook/access.ts";
import { enrichProjections } from "./projections.ts";
import { canRead, visibilityOf } from "./service.ts";
import {
  seenLoopEvent,
  seenProjections,
  seenRecord,
  withheldAttempts,
  withheldEvent,
  withheldTasks,
} from "./sweeps/index.ts";

/** The owner's journal a fresh subscriber needs besides the graph. */
const journalOf = (record: ConstellationRecord) => ({
  proposals: [...record.proposals].map(
    ([proposalId, p]) =>
      new ConstellationProposal({
        proposalId,
        by: p.by,
        task: p.task,
        at: record.stamps.get(stampKey("proposal", proposalId)) ?? record.graph.updatedAt,
      })
  ),
  progress: [...record.progress.values()].map(
    (e) =>
      new AttemptProgress({
        attemptId: e.attemptId,
        note: e.note,
        completed: e.completed,
        total: e.total,
        at: record.stamps.get(stampKey("progress", e.attemptId)) ?? record.graph.updatedAt,
      })
  ),
  messages: [...record.messages.values()].map((m) => pendingMessage(record, m)),
  digests: record.digests,
  handovers: record.handovers,
});

/** A note reaches only a binding the Logbook's read rule lets read its Task, as the graph stands. */
const mayReceive = (
  binding: ConstellationBinding,
  record: ConstellationRecord | undefined,
  event: ConstellationEvent,
  sessions?: ReadModel["sessions"]
) =>
  !Predicate.isTagged(event, "LogbookNoted") ||
  (record !== undefined && canReadLogbook(binding, record, event.taskId, sessions));

/** The graph as this Client decodes it: a pending notification it has no tag for is left out. */
const decodable = (graph: Constellation, decodes: (event: ConstellationEvent) => boolean) => {
  const pendingNotifications = graph.pendingNotifications.filter((notification) =>
    decodes(
      ConstellationEvent.cases.NotificationQueued.make({
        constellationId: graph.id,
        revision: graph.revision,
        notification,
      })
    )
  );

  return pendingNotifications.length === graph.pendingNotifications.length
    ? graph
    : new Constellation({ ...graphData(graph), pendingNotifications });
};

/**
 * What `binding` is not sent of the graph as `model` has it: a pair's worker of running paired
 * Sweeps gets nothing of its sibling pairs (ENG-1102), nor a Loop's readings (ENG-1089). Nothing
 * is held from the user or the Lead.
 */
const heldFrom = (model: ReadModel, binding: ConstellationBinding, id: ConstellationId) => {
  const record = model.constellations.get(id);
  const visibility = visibilityOf(model, binding);

  const tasks = record === undefined ? new Set<TaskId>() : withheldTasks(visibility, record);

  return {
    visibility,
    tasks,
    attempts: record === undefined ? new Set<AttemptId>() : withheldAttempts(record, tasks),
    /** The event as `binding` is sent it: null when held, a held Loop's without its reasons. */
    seen: (event: ConstellationEvent) =>
      record === undefined
        ? event
        : withheldEvent(record, tasks, event)
          ? null
          : seenLoopEvent(visibility, record.graph, event),
  };
};

/** Liveness and branch updates, without a sibling pair's for a session's binding. */
const unheld = <A extends { readonly attemptId: AttemptId }>(
  store: EventStore["Service"],
  binding: ConstellationBinding,
  id: ConstellationId,
  updates: Stream.Stream<A>
): Stream.Stream<A> =>
  binding.kind === "session"
    ? updates.pipe(
        Stream.mapEffect((update) =>
          Effect.map(store.model, (model) =>
            heldFrom(model, binding, id).attempts.has(update.attemptId) ? [] : [update]
          )
        ),
        Stream.flatMap((items) => Stream.fromIterable(items))
      )
    : updates;

/** Each Attempt's liveness and fetched branch as a subscriber starts, without the held ones. */
const current = (
  facts: ReadonlyMap<AttemptId, WorkerLiveness>,
  fetched: ReadonlySet<AttemptId>,
  held: ReadonlySet<AttemptId>
): ReadonlyArray<ConstellationStreamItem> => [
  ...[...facts].flatMap(([attemptId, value]) =>
    held.has(attemptId)
      ? []
      : [ConstellationStreamItem.cases.LivenessChanged.make({ attemptId, liveness: value })]
  ),
  ...[...fetched].flatMap((attemptId) =>
    held.has(attemptId)
      ? []
      : [ConstellationStreamItem.cases.BranchFetched.make({ attemptId, branchFetched: true })]
  ),
];

/** A committed event as `binding` is sent it, replayed or live; nothing when it is not. */
const sent = (
  binding: ConstellationBinding,
  record: ConstellationRecord | undefined,
  held: ReturnType<typeof heldFrom>,
  decodes: (event: ConstellationEvent) => boolean,
  envelope: EventEnvelope,
  sessions?: ReadModel["sessions"]
): ReadonlyArray<ConstellationStreamItem> => {
  const event = graphEvent(envelope.event);

  if (event === null || !decodes(event) || !mayReceive(binding, record, event, sessions)) return [];

  const seen = held.seen(event);

  return seen === null
    ? []
    : [
        ConstellationStreamItem.cases.Event.make({
          envelope: {
            sequence: envelope.sequence,
            occurredAt: envelope.occurredAt,
            commandId: envelope.commandId,
            event: seen,
          },
        }),
      ];
};

/** Subscribe before the cut, replay at the cut, then send only committed events beyond it. */
export const subscribeConstellation = (
  store: EventStore["Service"],
  binding: ConstellationBinding,
  id: ConstellationId,
  after: Sequence | null,
  liveness?: ConstellationLivenessService,
  branches?: BranchStatusService,
  /** Whether the Client decodes an event (`eventCapability`); one it can't is left out. */
  decodes: (event: ConstellationEvent) => boolean = () => true
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const liveLiveness = liveness === undefined ? Stream.empty : yield* liveness.subscribe(id);

      const liveBranches = branches === undefined ? Stream.empty : yield* branches.subscribe(id);

      const subscription = yield* store.subscribe({
        filter: (item) =>
          Predicate.isTagged(item, "Event") &&
          graphEvent(item.envelope.event)?.constellationId === id,
      });

      const model = yield* store.model;
      const record = model.constellations.get(id);

      if (record === undefined)
        return yield* refusal(undefined, [
          finding("E-NOT-FOUND", "The constellation does not exist", "Start it with plan."),
        ]);

      if (!canRead(binding, record))
        return yield* refusal(record, [
          finding(
            "E-AUTHORITY",
            "This session cannot read the constellation",
            "Use the current lead or worker binding."
          ),
        ]);
      const cut = Seq.make(model.sequence);
      const held = heldFrom(model, binding, id);

      const facts =
        liveness === undefined
          ? new Map<AttemptId, WorkerLiveness>()
          : yield* liveness.read(record);

      const fetched =
        branches === undefined ? new Set<AttemptId>() : yield* branches.read(record.graph);

      const head: Array<ConstellationStreamItem> = [];

      if (after === null || after > cut)
        head.push(
          ConstellationStreamItem.cases.Snapshot.make({
            sequence: cut,
            constellation: decodable(seenRecord(held.visibility, record).graph, decodes),
            projections: seenProjections(
              held.tasks,
              enrichProjections(record, facts, { fetchedAttempts: fetched })
            ),
            ...journalOf(seenRecord(held.visibility, record)),
          })
        );
      else {
        const replay = yield* store
          .readConstellationEvents({ constellationId: id, after, upTo: cut })
          .pipe(
            Effect.catchTag("ServiceError", (error) =>
              Effect.fail(
                refusal(record, [
                  finding("E-STORE", error.message, "Resume the stream from its last sequence."),
                ])
              )
            )
          );

        for (const envelope of replay)
          head.push(...sent(binding, record, held, decodes, envelope, model.sessions));
      }

      head.push(ConstellationStreamItem.cases.Synchronized.make({ sequence: cut }));

      head.push(...current(facts, fetched, held.attempts));

      const live = subscription.pipe(
        Stream.mapEffect(
          Effect.fn("Constellation.live")(function* (item) {
            if (!Predicate.isTagged(item, "Event") || item.envelope.sequence <= cut) return [];

            // A session's binding needs the graph as it stands now: who works which Task changes.
            if (binding.kind !== "session")
              return sent(binding, record, held, decodes, item.envelope);

            const now = yield* store.model;

            return sent(
              binding,
              now.constellations.get(id),
              heldFrom(now, binding, id),
              decodes,
              item.envelope,
              now.sessions
            );
          })
        ),
        Stream.flatMap((items) => Stream.fromIterable(items))
      );

      return Stream.concat(
        Stream.fromIterable(head),
        Stream.merge(
          Stream.merge(live, unheld(store, binding, id, liveLiveness)),
          unheld(store, binding, id, liveBranches)
        )
      );
    })
  );
