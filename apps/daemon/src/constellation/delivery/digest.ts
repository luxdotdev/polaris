import { type ConstellationId, type SessionId, TurnTrigger } from "@polaris/protocol";
import { Clock, Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { emptyResources } from "../../resources/model.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { SessionRecord } from "../../store/model.ts";
import { decideConstellationJournal, type ConstellationJournalInput } from "../journal.ts";
import { needsLeadQuestionBoundary } from "../leadQuestions.ts";
import { ConstellationOwner } from "../runtime.ts";
import { dueAudit } from "../stall.ts";
import { serialInput, startupReceipted } from "./boundary.ts";
import { digestPrompt } from "./format.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { journalContext } from "./journal.ts";
import { digestLines, digestName, withholdTransfer } from "./privateResults.ts";
import { newTurn, startedTurn, takesDelivery } from "./turns.ts";

const journal = (
  graph: ConstellationRecord,
  input: Extract<ConstellationJournalInput, { type: "notified" }>,
  now: string
) => {
  const decision = decideConstellationJournal(graph, input, journalContext(graph, now));

  return decision.rejection === null
    ? Effect.succeed(decision.events)
    : Effect.fail(decision.rejection);
};

/** A Lead carrying a Gate Attempt hears digests only once that Attempt's brief has a receipt. */
const leadSteerable = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  graph: ConstellationRecord,
  record: SessionRecord
) {
  const attempt = graph.graph.attempts.findLast(
    (a) => a.sessionId === record.session.id && a.state !== "accepted"
  );

  return attempt === undefined || (yield* startupReceipted(store, attempt.id));
});

const digest = Effect.fn("Constellation.deliverDigest")(function* (
  id: ConstellationId,
  leadId: SessionId
) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const owner = yield* ConstellationOwner;
  const canSteer = yield* effects.canSteer(leadId);
  // The runner's clock, so a slot stall reads the same here as when its wake was armed.
  const clock = yield* Clock.currentTimeMillis;
  let steerPrompt: string | undefined;

  const result = yield* store.commit({
    commandId: null,
    decide: (model, protect = withholdTransfer) =>
      Effect.gen(function* () {
        const graph = model.constellations.get(id);

        if (
          graph === undefined ||
          graph.graph.hostId !== owner ||
          graph.graph.state !== "running" ||
          graph.handoverRequest !== null ||
          graph.graph.leadSessionId !== leadId
        )
          return [];
        const record = model.sessions.get(leadId);

        const audit = dueAudit(graph, model.sessions, {
          hostId: owner,
          resources: model.hostResources ?? emptyResources(),
          now: clock,
        });

        if (
          record === undefined ||
          (graph.graph.pendingNotifications.length === 0 && audit === null)
        )
          return [];
        const now = new Date().toISOString();
        const working = record.turns.find((t) => t.status === "working");
        const items = graph.graph.pendingNotifications.map((n) => n.id);

        // A working Lead whose Harness can steer hears the digest inside its live Turn.
        if (
          working !== undefined &&
          canSteer &&
          !needsLeadQuestionBoundary(graph.graph.pendingNotifications) &&
          (yield* leadSteerable(store, graph, record))
        ) {
          const session = decideSession(record, {
            type: "turn.steer",
            canSteer,
            takesAttachments: true,
          });

          if (session.rejection !== null) return [];
          steerPrompt = digestPrompt(
            graph,
            audit,
            yield* digestLines(graph, protect, model.constellations),
            true,
            yield* digestName(graph, protect)
          );

          return yield* journal(
            graph,
            {
              type: "notified",
              leadSessionId: leadId,
              turnId: working.id,
              items,
              turnEvents: session.events,
              steered: true,
              audit,
            },
            now
          );
        }

        const trigger = TurnTrigger.cases.ConstellationDigest.make({ constellationId: id });
        const draft = newTurn(record.session, "", now, undefined, trigger);

        if (!takesDelivery(record, draft)) return [];

        const prompt = digestPrompt(
          graph,
          audit,
          yield* digestLines(graph, protect, model.constellations),
          false,
          yield* digestName(graph, protect)
        );

        const turn = newTurn(record.session, prompt, now, draft.id, trigger);

        const session = decideSession(record, { type: "turn.send", turn });

        return yield* journal(
          graph,
          {
            type: "notified",
            leadSessionId: leadId,
            turnId: turn.id,
            items,
            turnEvents: session.events,
            audit,
          },
          now
        );
      }),
  });

  if (!Predicate.isTagged(result, "Committed") || result.envelopes.length === 0) return false;
  const turn = startedTurn(result.envelopes.map((e) => e.event));

  if (turn !== undefined) yield* effects.runTurn(turn, turn.prompt, "new-turn");
  else if (steerPrompt !== undefined) yield* effects.steer(leadId, steerPrompt);

  return true;
});

/** True when a digest committed; a busy or paused Lead leaves the window due. */
export const deliverDigest = (id: ConstellationId) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const leadId = (yield* store.model).constellations.get(id)?.graph.leadSessionId;

    return leadId === undefined ? false : yield* serialInput(leadId, digest(id, leadId));
  });
