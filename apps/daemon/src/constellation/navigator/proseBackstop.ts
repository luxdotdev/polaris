import {
  ConstellationEvent,
  type ConstellationId,
  MessageTarget,
  type TurnId,
} from "@polaris/protocol";
import { Clock, Effect, Predicate } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import { detectedQuestionKey } from "../../store/navigatorWatch.ts";
import { GraphDecision } from "../decision.ts";
import { journalContext } from "../delivery/journal.ts";
import { isProseUserQuestion, LEAD_REASK_NOTE } from "./proseQuestion.ts";

const unfiled = (record: ConstellationRecord | undefined, turnId: TurnId) => {
  if (
    record?.graph.navigatorSessionId == null ||
    record.watch === null ||
    record.watch.filed.has(turnId)
  )
    return null;

  const endedAt =
    record.watch.proseCandidates.get(turnId) ?? record.watch.pending.get(turnId)?.endedAt;

  if (endedAt === undefined) return null;
  const detected = { turnId, endedAt };

  return record.watch.detected.has(detectedQuestionKey(detected)) ? null : detected;
};

const matchingProse = (items: ReadonlyArray<import("@polaris/protocol").TurnItem>) => {
  const replies = items.flatMap((item) =>
    Predicate.isTagged(item, "AssistantMessage") ? [item.text] : []
  );

  const latest = replies.findLast(isProseUserQuestion);

  if (latest !== undefined) return latest;
  const joined = replies.join("\n\n");

  return isProseUserQuestion(joined) ? joined : null;
};

/** Recover an unfiled decision from the Lead's Turn text, without impersonating the Lead. */
export const detectLeadQuestion = Effect.fnUntraced(function* (
  id: ConstellationId,
  turnId: TurnId
) {
  const store = yield* EventStore;
  const model = yield* store.model;
  const detected = unfiled(model.constellations.get(id), turnId);

  if (detected === null) return;
  const items = yield* store.readTurnItems({ turnIds: [turnId], upTo: model.sequence });
  const reply = matchingProse(items.get(turnId) ?? []);

  if (reply === null) return;
  const now = new Date(yield* Clock.currentTimeMillis).toISOString();

  yield* store.commit({
    commandId: null,
    decide: (current) => {
      const record = current.constellations.get(id);
      const stillUnfiled = unfiled(record, turnId);

      if (record === undefined || stillUnfiled?.endedAt !== detected.endedAt)
        return Effect.succeed([]);
      const d = new GraphDecision(record, journalContext(record, now));

      const fields = d.fields();
      d.emit(
        ConstellationEvent.cases.OperatorMessageSent.make({
          ...fields,
          id: `${id}:${fields.revision}:unfiled-question`,
          authority: "conversation",
          target: MessageTarget.cases.Navigator.make({}),
          text:
            reply.length <= 4_000 ? reply : `${reply.slice(0, 1_997)}…\n\n${reply.slice(-2_000)}`,
          detectedQuestion: detected,
        })
      );

      const note = d.fields();
      d.emit(
        ConstellationEvent.cases.OperatorMessageSent.make({
          ...note,
          id: `${id}:${note.revision}:reask`,
          authority: "conversation",
          target: MessageTarget.cases.Lead.make({}),
          text: LEAD_REASK_NOTE,
        })
      );

      return Effect.succeed(d.events);
    },
  });
});
