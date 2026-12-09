import {
  CommandId,
  ConstellationEvent,
  MessageTarget,
  type Turn,
  watchTriggered,
  TurnItem,
} from "@polaris/protocol";
import { Effect } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { hasProseChoices } from "./proseQuestion.ts";

export const NAVIGATOR_REASK_NOTE =
  "Your choices stayed folded. Re-ask the user with `message_user` (kind `decision`), putting the choices in `options`, not in your Turn text. If you already asked, do not ask again.";

/** One corrective Watch for an ended Turn; a corrective Watch cannot start another. */
export const reaskNavigator = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  turn: Turn
) {
  if (turn.status !== "completed" || (watchTriggered(turn.trigger) && turn.trigger.reask === true))
    return;
  const store = yield* EventStore;
  const id = record.graph.id;
  const noteId = `navigator-reask:${id}:${turn.id}`;
  const commandId = CommandId.make(noteId);

  if (yield* store.hasCommandReceipt(commandId)) return;
  const snapshot = yield* store.model;
  const items = yield* store.readTurnItems({ turnIds: [turn.id], upTo: snapshot.sequence });

  const replies = (items.get(turn.id) ?? []).flatMap((item) =>
    TurnItem.guards.AssistantMessage(item) && (item.folded === true || watchTriggered(turn.trigger))
      ? [item.text]
      : []
  );

  if (!replies.some(hasProseChoices) && !hasProseChoices(replies.join("\n\n"))) return;

  yield* store.commit({
    commandId,
    recordRejection: false,
    decide: (model) => {
      const graph = model.constellations.get(id)?.graph;

      if (graph === undefined || graph.navigatorSessionId !== turn.sessionId)
        return Effect.succeed([]);

      return Effect.succeed([
        ConstellationEvent.cases.OperatorMessageSent.make({
          constellationId: id,
          revision: graph.revision + 1,
          id: noteId,
          authority: "conversation",
          target: MessageTarget.cases.Navigator.make({}),
          text: NAVIGATOR_REASK_NOTE,
          navigatorReask: true,
        }),
      ]);
    },
  });
});
