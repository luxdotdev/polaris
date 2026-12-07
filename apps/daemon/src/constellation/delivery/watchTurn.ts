/** Delivers the Navigator's window: one Watch Turn, or a steer into its live Turn (ADR 0124). */
import {
  ConstellationEvent,
  type ConstellationId,
  type TurnId,
  TurnTrigger,
} from "@polaris/protocol";
import { Clock, Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { GraphDecision } from "../decision.ts";
import { ConstellationOwner } from "../runtime.ts";
import { statusSince } from "../status.ts";
import { serialInput } from "./boundary.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { journalContext } from "./journal.ts";
import { newTurn, startedTurn } from "./turns.ts";
import { watchPending, watchPrompt, watchRoute, watchWindow } from "./watch.ts";

/** Where the last watch left the log, so the next one reads only the events after it. */
export interface WatchMark {
  readonly revision: number;
  readonly sequence: number;
}

/** The newest ended Lead Turn's final message, as the handover summary reads a Turn's items. */
const lastMessage = Effect.fnUntraced(function* (turnIds: ReadonlyArray<TurnId>, upTo: number) {
  const store = yield* EventStore;
  const items = yield* store.readTurnItems({ turnIds, upTo });

  for (const id of turnIds.toReversed()) {
    const said = (items.get(id) ?? []).findLast((item) =>
      Predicate.isTagged(item, "AssistantMessage")
    );

    if (said !== undefined && Predicate.isTagged(said, "AssistantMessage")) return said.text;
  }

  return "";
});

const recipient = (record: ConstellationRecord) =>
  record.graph.navigatorSessionId ?? record.watch?.final?.sessionId;

const watch = Effect.fn("Constellation.deliverWatch")(function* (
  id: ConstellationId,
  mark: WatchMark | undefined
) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const owner = yield* ConstellationOwner;
  const model = yield* store.model;
  const record = model.constellations.get(id);
  const navigatorId = record === undefined ? undefined : recipient(record);

  if (record?.watch == null || navigatorId == null || record.graph.hostId !== owner) return null;
  const currentTime = yield* Clock.currentTimeMillis;
  const deadline = watchWindow(record);

  if (deadline === null || deadline > currentTime) return null;
  const pending = watchPending(record);
  const { turnIds: leadTurnIds } = pending;
  const canSteer = yield* effects.canSteer(navigatorId);

  // A held window reads nothing: the Navigator's return refreshes it.
  if (watchRoute(model.sessions.get(navigatorId), canSteer) === null) return null;

  const since = record.watch.revision;

  const events = yield* store.readConstellationEvents({
    constellationId: id,
    after: mark?.revision === since ? mark.sequence : 0,
    upTo: model.sequence,
  });

  const said = {
    final: pending.final !== null,
    signals: pending.signals,
    leadTurns: leadTurnIds.length,
    lastMessage: leadTurnIds.length === 0 ? "" : yield* lastMessage(leadTurnIds, model.sequence),
    status: statusSince(record, events, since, model.sessions),
  };

  const matches = (graph: ConstellationRecord | undefined): graph is ConstellationRecord =>
    graph !== undefined &&
    recipient(graph) === navigatorId &&
    graph.graph.revision === record.graph.revision &&
    watchPending(graph).key === pending.key;

  const now = new Date(currentTime).toISOString();

  const watched = (graph: ConstellationRecord, turnId: TurnId, steered: boolean) => {
    const d = new GraphDecision(graph, journalContext(graph, now));

    return ConstellationEvent.cases.NavigatorWatched.make({
      ...d.fields(),
      navigatorSessionId: navigatorId,
      turnId,
      leadTurnIds,
      steered,
      at: now,
    });
  };

  const refreshed = yield* store.model;
  const navigator = refreshed.sessions.get(navigatorId);
  const graph = refreshed.constellations.get(id);

  if (navigator === undefined || !matches(graph)) return null;

  const route = watchRoute(navigator, canSteer);

  const working =
    route === "steer" ? navigator.turns.find((t) => t.status === "working") : undefined;

  if (working !== undefined) {
    const session = decideSession(navigator, {
      type: "turn.steer",
      canSteer,
      takesAttachments: true,
    });

    // The Harness must take the text before the store consumes the digest (ENG-1156).
    if (
      session.rejection !== null ||
      !(yield* effects.steer(navigatorId, watchPrompt(graph, { ...said, steered: true })))
    )
      return null;
  }

  const result = yield* store.commit({
    commandId: null,
    decide: (current) => {
      const fresh = current.constellations.get(id);

      // A newer graph or Lead Turn leaves its unseen suffix due for the next refresh.
      if (!matches(fresh)) return Effect.succeed([]);

      if (working !== undefined) return Effect.succeed([watched(fresh, working.id, true)]);
      const session = current.sessions.get(navigatorId);

      if (session === undefined || watchRoute(session, canSteer) !== "turn")
        return Effect.succeed([]);

      const turn = newTurn(
        session.session,
        watchPrompt(fresh, { ...said, steered: false }),
        now,
        undefined,
        TurnTrigger.cases.WatchTurn.make({ constellationId: id, leadTurnIds, sinceRevision: since })
      );

      const started = decideSession(session, { type: "turn.send", turn });

      return Effect.succeed(
        started.rejection === null && startedTurn(started.events) !== undefined
          ? [...started.events, watched(fresh, turn.id, false)]
          : []
      );
    },
  });

  if (!Predicate.isTagged(result, "Committed") || result.envelopes.length === 0) return null;
  const committed = result.envelopes.map((e) => e.event);
  const turn = startedTurn(committed);

  if (turn !== undefined) yield* effects.runTurn(turn, turn.prompt);

  const watchedEvent = committed.find((e) => Predicate.isTagged(e, "NavigatorWatched"));

  return {
    revision: watchedEvent?.revision ?? since,
    sequence: result.envelopes.at(-1)?.sequence ?? 0,
  } satisfies WatchMark;
});

/** The mark of a watch that committed; null while the window holds for the Navigator's return. */
export const deliverWatch = (id: ConstellationId, mark: WatchMark | undefined) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const record = (yield* store.model).constellations.get(id);
    const navigatorId = record === undefined ? undefined : recipient(record);

    return navigatorId == null ? null : yield* serialInput(navigatorId, watch(id, mark));
  });
