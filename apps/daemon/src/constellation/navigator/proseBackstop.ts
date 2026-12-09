import {
  ConstellationEvent,
  type ConstellationId,
  MessageTarget,
  type TurnId,
  type TurnItem,
} from "@polaris/protocol";
import { Clock, Effect, Predicate } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import { plainText } from "../../store/replyPreview.ts";
import { GraphDecision } from "../decision.ts";
import { journalContext } from "../delivery/journal.ts";
import { watchMessageExcerpt } from "../delivery/watchContent.ts";
import { isProseUserQuestion, LEAD_REASK_NOTE } from "./proseQuestion.ts";

export const LEAD_PROSE_BATCH = 16;

const unchecked = (record: ConstellationRecord | undefined, turnId: TurnId) =>
  record?.graph.navigatorSessionId == null ? undefined : record.watch?.proseCandidates.get(turnId);

const matchingProse = (replies: ReadonlyArray<string>) => {
  const latest = replies.findLast(isProseUserQuestion);

  if (latest !== undefined) return latest;
  const joined = replies.join("\n\n");

  return isProseUserQuestion(joined) ? joined : null;
};

const checkProse = (items: ReadonlyArray<TurnItem>, mayJoinDigest: boolean) => {
  const replies = items.flatMap((item) =>
    Predicate.isTagged(item, "AssistantMessage") ? [item.text] : []
  );

  const question = matchingProse(replies);

  return {
    question,
    readableWithoutPreview:
      question === null && mayJoinDigest && replies.some((text) => plainText(text) !== ""),
  };
};

const emitQuestion = (
  d: GraphDecision,
  detectedQuestion: { readonly turnId: TurnId; readonly endedAt: string },
  reply: string
) => {
  const fields = d.fields();
  d.emit(
    ConstellationEvent.cases.OperatorMessageSent.make({
      ...fields,
      id: `${fields.constellationId}:${fields.revision}:unfiled-question`,
      authority: "conversation",
      target: MessageTarget.cases.Navigator.make({}),
      text: watchMessageExcerpt(reply),
      detectedQuestion,
    })
  );

  const note = d.fields();
  d.emit(
    ConstellationEvent.cases.OperatorMessageSent.make({
      ...note,
      id: `${note.constellationId}:${note.revision}:reask`,
      authority: "conversation",
      target: MessageTarget.cases.Lead.make({}),
      text: LEAD_REASK_NOTE,
    })
  );
};

/** Recover an unfiled decision from the Lead's Turn text, without impersonating the Lead. */
export const checkLeadQuestions = Effect.fnUntraced(function* (
  id: ConstellationId,
  turnIds: ReadonlyArray<TurnId>
) {
  const store = yield* EventStore;
  const model = yield* store.model;
  const record = model.constellations.get(id);

  const candidates = turnIds.flatMap((turnId) => {
    const end = unchecked(record, turnId);

    return end === undefined ? [] : [{ turnId, end }];
  });

  if (candidates.length === 0) return;

  const items = yield* store.readTurnItems({
    turnIds: candidates.map(({ turnId }) => turnId),
    upTo: model.sequence,
  });

  const checks = candidates.map(({ turnId, end }) => ({
    turnId,
    end,
    ...checkProse(items.get(turnId) ?? [], end.ifReadable !== null),
  }));

  const now = new Date(yield* Clock.currentTimeMillis).toISOString();

  yield* store.commit({
    commandId: null,
    decide: (current) => {
      const latest = current.constellations.get(id);

      if (latest === undefined) return Effect.succeed([]);

      const d = new GraphDecision(latest, journalContext(latest, now));

      const negatives: Array<{ turnId: TurnId; endedAt: string; readableWithoutPreview: boolean }> =
        [];

      for (const { turnId, end, question, readableWithoutPreview } of checks) {
        if (unchecked(d.record, turnId) !== end) continue;

        const detected = { turnId, endedAt: end.endedAt };

        if (question === null) negatives.push({ ...detected, readableWithoutPreview });
        else emitQuestion(d, detected, question);
      }

      if (negatives.length > 0)
        d.emit(ConstellationEvent.cases.LeadProseChecked.make({ ...d.fields(), ends: negatives }));

      return Effect.succeed(d.events);
    },
  });
});
