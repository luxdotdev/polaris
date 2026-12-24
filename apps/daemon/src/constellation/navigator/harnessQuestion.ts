import {
  type ApprovalRequest,
  CommandId,
  ConstellationEvent,
  type ConstellationId,
  DomainEvent,
  MessageTarget,
  navigatedLead,
  SessionNotification,
} from "@polaris/protocol";
import { Clock, Effect } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { SessionRecord } from "../../store/model.ts";
import {
  HARNESS_QUESTION_AWAY_NOTE,
  HARNESS_QUESTION_NOTE,
  watchMessageExcerpt,
} from "../delivery/watchContent.ts";
import { navigatorAway, navigatorStateOf } from "../messages.ts";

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

/** Most of what a notification's body shows, as for a typed question (`attention.ts`). */
const BODY_LIMIT = 400;

/** The user's notice of a question its away Navigator can't pass on (ENG-1778). */
const userNotice = (id: ConstellationId, request: ApprovalRequest, at: number) => {
  const text = questionText(request);

  return DomainEvent.cases.SessionNotified.make({
    sessionId: request.sessionId,
    notification: new SessionNotification({
      id: `attention:${id}:harness-question:${request.id}`,
      title: "The Lead asks you",
      body: text.length <= BODY_LIMIT ? text : `${text.slice(0, BODY_LIMIT - 1)}…`,
      at: new Date(at).toISOString(),
      automatic: true,
      constellationId: id,
    }),
  });
};

/**
 * Tell the Navigator once about each question the Lead's Harness holds open, and the user too
 * when the Navigator is away at that point (ADR 0124).
 */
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

    const at = yield* Clock.currentTimeMillis;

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

        const away = navigatorAway(navigatorStateOf(model.sessions, latest.graph));
        const note = away ? HARNESS_QUESTION_AWAY_NOTE : HARNESS_QUESTION_NOTE;

        return Effect.succeed([
          ConstellationEvent.cases.OperatorMessageSent.make({
            constellationId: id,
            revision: latest.graph.revision + 1,
            id: messageId,
            authority: "conversation",
            by: "lead",
            target: MessageTarget.cases.Navigator.make({}),
            text: watchMessageExcerpt(`${note}\n\n${questionText(request)}`),
            harnessRequestId: request.id,
          }),
          ...(away ? [userNotice(id, request, at)] : []),
        ]);
      },
    });
  }
});
