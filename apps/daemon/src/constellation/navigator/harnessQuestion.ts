import {
  type ApprovalRequest,
  CommandId,
  ConstellationEvent,
  MessageTarget,
  navigatedLead,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { SessionRecord } from "../../store/model.ts";
import { watchMessageExcerpt } from "../delivery/watchContent.ts";

const HARNESS_QUESTION_NOTE =
  "The Lead is waiting on its Harness's own question. The user got no notification, and only the user can answer it, in the Lead's transcript. Use `message_user` (kind `decision`) to send the user there; a message to the Lead arrives only after its Turn.";

const leadOf = ({ graph }: ConstellationRecord) =>
  navigatedLead(graph, graph.settings.navigator === true);

/** The Lead's own questions that every attention surface keeps quiet (`attentionRequests`). */
const quietQuestions = (session: SessionRecord | undefined) =>
  [...(session?.pending.values() ?? [])].filter(
    (request) => request.kind === "question" && request.subagent === undefined
  );

const questionText = ({ title, detail, options, questions }: ApprovalRequest) => {
  const asked =
    questions.length > 0
      ? questions.map((q) => ({ text: q.question, options: q.options.map(({ label }) => label) }))
      : [{ text: [title, detail ?? ""].filter((part) => part !== "").join("\n"), options }];

  return asked
    .map((q) => [q.text, ...q.options.map((option) => `- ${option}`)].join("\n"))
    .join("\n\n");
};

/** Tell the Navigator once about each question the Lead's Harness holds open (ADR 0124). */
export const relayHarnessQuestions = Effect.fnUntraced(function* (record: ConstellationRecord) {
  const store = yield* EventStore;
  const { id, navigatorSessionId } = record.graph;
  const lead = leadOf(record);

  if (lead === null) return;
  const sessions = (yield* store.model).sessions;

  for (const request of quietQuestions(sessions.get(record.graph.leadSessionId))) {
    const messageId = `lead-harness-question:${id}:${navigatorSessionId}:${request.id}`;
    const commandId = CommandId.make(messageId);

    if (yield* store.hasCommandReceipt(commandId)) continue;

    yield* store.commit({
      commandId,
      recordRejection: false,
      decide: (model) => {
        const latest = model.constellations.get(id);
        const pending = model.sessions.get(request.sessionId)?.pending.has(request.id) === true;

        if (
          latest === undefined ||
          !pending ||
          leadOf(latest) !== request.sessionId ||
          latest.graph.navigatorSessionId !== navigatorSessionId
        )
          return Effect.succeed([]);

        return Effect.succeed([
          ConstellationEvent.cases.OperatorMessageSent.make({
            constellationId: id,
            revision: latest.graph.revision + 1,
            id: messageId,
            authority: "conversation",
            by: "lead",
            target: MessageTarget.cases.Navigator.make({}),
            text: watchMessageExcerpt(`${HARNESS_QUESTION_NOTE}\n\n${questionText(request)}`),
          }),
        ]);
      },
    });
  }
});
