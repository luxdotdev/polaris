import {
  type AttemptId,
  AttemptProgress,
  ConstellationProposal,
  type WorkerLiveness,
  Constellation,
  ConstellationEvent,
  type ConstellationId,
  ConstellationStreamItem,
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
import { finding, refusal } from "./decision.ts";
import type { BranchStatusService } from "./transfers/branches.ts";
import type { ConstellationLivenessService } from "./liveness.ts";
import { canReadLogbook } from "./logbook/access.ts";
import { enrichProjections } from "./projections.ts";
import { canRead } from "./service.ts";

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
  event: ConstellationEvent
) =>
  !Predicate.isTagged(event, "LogbookNoted") ||
  (record !== undefined && canReadLogbook(binding, record, event.taskId));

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
            constellation: decodable(record.graph, decodes),
            projections: enrichProjections(record, facts, { fetchedAttempts: fetched }),
            ...journalOf(record),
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

        for (const envelope of replay) {
          const event = graphEvent(envelope.event);

          if (event !== null && decodes(event) && mayReceive(binding, record, event))
            head.push(
              ConstellationStreamItem.cases.Event.make({
                envelope: {
                  sequence: envelope.sequence,
                  occurredAt: envelope.occurredAt,
                  commandId: envelope.commandId,
                  event,
                },
              })
            );
        }
      }

      head.push(ConstellationStreamItem.cases.Synchronized.make({ sequence: cut }));

      head.push(
        ...[...facts].map(([attemptId, value]) =>
          ConstellationStreamItem.cases.LivenessChanged.make({ attemptId, liveness: value })
        )
      );

      for (const attemptId of fetched)
        head.push(
          ConstellationStreamItem.cases.BranchFetched.make({ attemptId, branchFetched: true })
        );

      const live = subscription.pipe(
        Stream.mapEffect(
          Effect.fn("Constellation.live")(function* (item) {
            if (!Predicate.isTagged(item, "Event") || item.envelope.sequence <= cut) return [];

            const event = graphEvent(item.envelope.event);

            if (event === null || !decodes(event)) return [];

            // Only a note needs the graph as it stands now: who works which Task changes.
            if (Predicate.isTagged(event, "LogbookNoted")) {
              const current = (yield* store.model).constellations.get(id);

              if (!mayReceive(binding, current, event)) return [];
            }

            return [
              ConstellationStreamItem.cases.Event.make({
                envelope: {
                  sequence: item.envelope.sequence,
                  occurredAt: item.envelope.occurredAt,
                  commandId: item.envelope.commandId,
                  event,
                },
              }),
            ];
          })
        ),
        Stream.flatMap((items) => Stream.fromIterable(items))
      );

      return Stream.concat(
        Stream.fromIterable(head),
        Stream.merge(Stream.merge(live, liveLiveness), liveBranches)
      );
    })
  );
