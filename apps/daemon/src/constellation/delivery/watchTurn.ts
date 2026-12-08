/** Delivers the Navigator's window: one Watch Turn, or a steer into its live Turn (ADR 0124). */
import {
  ConstellationEvent,
  type ConstellationId,
  type SessionId,
  type Turn,
  TurnTrigger,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import { GraphDecision } from "../decision.ts";
import { ConstellationOwner } from "../runtime.ts";
import { statusSince } from "../status.ts";
import { serialInput } from "./boundary.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { journalContext } from "./journal.ts";
import { PRIVATE_RESULT_WITHHELD, watchResults, withholdTransfer } from "./privateResults.ts";
import { newTurn, startedTurn } from "./turns.ts";
import { watchPending, watchPrompt, watchRoute } from "./watch.ts";

/** Where the last watch left the log, so the next one reads only the events after it. */
export interface WatchMark {
  readonly revision: number;
  readonly sequence: number;
}

/** The newest ended Lead Turn's final message, as the handover summary reads a Turn's items. */
const lastMessage = Effect.fnUntraced(function* (turns: ReadonlyArray<Turn>, upTo: number) {
  const store = yield* EventStore;
  const items = yield* store.readTurnItems({ turnIds: turns.map((t) => t.id), upTo });

  for (const turn of turns.toReversed()) {
    const said = (items.get(turn.id) ?? []).findLast((item) =>
      Predicate.isTagged(item, "AssistantMessage")
    );

    if (said !== undefined && Predicate.isTagged(said, "AssistantMessage")) return said.text;
  }

  return "";
});

const watch = Effect.fn("Constellation.deliverWatch")(function* (
  id: ConstellationId,
  navigatorId: SessionId,
  mark: WatchMark | undefined
) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const owner = yield* ConstellationOwner;
  const model = yield* store.model;
  const record = model.constellations.get(id);

  if (
    record?.watch == null ||
    record.graph.navigatorSessionId !== navigatorId ||
    record.graph.hostId !== owner
  )
    return null;
  const pending = watchPending(record, model.sessions);
  const { turns } = pending;
  const canSteer = yield* effects.canSteer(navigatorId);

  // A held window reads nothing: the Navigator's return refreshes it.
  if (pending.empty || watchRoute(model.sessions.get(navigatorId), canSteer) === null) return null;

  const since = record.watch.revision;
  const leadTurnIds = turns.map((t) => t.id);

  const events = yield* store.readConstellationEvents({
    constellationId: id,
    after: mark?.revision === since ? mark.sequence : 0,
    upTo: model.sequence,
  });

  const message = turns.length === 0 ? "" : yield* lastMessage(turns, model.sequence);
  let steerPrompt: string | undefined;

  const result = yield* store.commit({
    commandId: null,
    decide: (current, protect = withholdTransfer) =>
      Effect.gen(function* () {
        const graph = current.constellations.get(id);
        const navigator = current.sessions.get(navigatorId);
        const route = watchRoute(navigator, canSteer);

        // The prompt was read at one revision: anything newer rebuilds it on the next refresh.
        if (
          graph === undefined ||
          navigator === undefined ||
          route === null ||
          graph.graph.navigatorSessionId !== navigatorId ||
          graph.graph.leadSessionId !== record.graph.leadSessionId ||
          graph.graph.revision !== record.graph.revision ||
          watchPending(graph, current.sessions).key !== pending.key
        )
          return [];

        const shown = yield* watchResults(graph, events, since, navigatorId, protect);
        const status = statusSince(graph, shown.visible, since, current.sessions);

        const prompt = (steered: boolean) =>
          watchPrompt(graph, {
            leadTurns: turns.length,
            lastMessage: message,
            status: shown.withheld ? `${status}\n${PRIVATE_RESULT_WITHHELD}` : status,
            showQuestion: (question) => !shown.withheldQuestions.has(question),
            steered,
          });

        const now = new Date().toISOString();
        const d = new GraphDecision(graph, journalContext(graph, now));

        const watched = (turnId: Turn["id"], steered: boolean) =>
          d.emit(
            ConstellationEvent.cases.NavigatorWatched.make({
              ...d.fields(),
              navigatorSessionId: navigatorId,
              turnId,
              leadTurnIds,
              steered,
            })
          );

        const working = navigator.turns.find((t) => t.status === "working");

        if (route === "steer" && working !== undefined) {
          const session = decideSession(navigator, {
            type: "turn.steer",
            canSteer,
            takesAttachments: true,
          });

          if (session.rejection !== null) return [];
          watched(working.id, true);

          steerPrompt = prompt(true);

          return [...session.events, ...d.events];
        }

        const turn = newTurn(
          navigator.session,
          prompt(false),
          now,
          undefined,
          TurnTrigger.cases.WatchTurn.make({
            constellationId: id,
            leadTurnIds,
            sinceRevision: graph.watch?.revision ?? since,
          })
        );

        const session = decideSession(navigator, { type: "turn.send", turn });

        if (session.rejection !== null || startedTurn(session.events) === undefined) return [];
        watched(turn.id, false);

        return [...session.events, ...d.events];
      }),
  });

  if (!Predicate.isTagged(result, "Committed") || result.envelopes.length === 0) return null;
  const committed = result.envelopes.map((e) => e.event);
  const turn = startedTurn(committed);

  if (turn !== undefined) yield* effects.runTurn(turn, turn.prompt, "new-turn");
  else if (steerPrompt !== undefined) yield* effects.steer(navigatorId, steerPrompt);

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
    const navigatorId = (yield* store.model).constellations.get(id)?.graph.navigatorSessionId;

    return navigatorId == null
      ? null
      : yield* serialInput(navigatorId, watch(id, navigatorId, mark));
  });
