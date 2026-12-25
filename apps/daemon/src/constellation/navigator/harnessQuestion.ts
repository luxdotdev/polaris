import {
  type ApprovalRequest,
  CommandId,
  ConstellationEvent,
  type ConstellationId,
  MessageTarget,
  navigatedLead,
} from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { decideSession } from "../../engine/session.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel, SessionRecord } from "../../store/model.ts";
import {
  HARNESS_QUESTION_FOR_USER_NOTE,
  HARNESS_QUESTION_NOTE,
  watchMessageExcerpt,
} from "../delivery/watchContent.ts";
import { navigatorAway, navigatorStateOf } from "../messages.ts";

const leadOf = ({ graph }: ConstellationRecord) =>
  navigatedLead(graph, graph.settings.navigator === true);

/** The Lead's own questions, which no attention surface shows until they are `forUser`. */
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

/** How long a live Navigator has to take a question before the user gets it. */
export const QUESTION_FALLBACK_MS = 60_000;

/**
 * When each quiet question still open becomes the user's: at once while the Navigator is away,
 * else a while after it was told, if no Watch has carried the question by then.
 */
const fallbacks = ({ sessions }: Pick<ReadModel, "sessions">, record: ConstellationRecord) => {
  const lead = leadOf(record);

  if (lead === null) return [];
  const away = navigatorAway(navigatorStateOf(sessions, record.graph));
  const owed = [...(record.watch?.signals.values() ?? [])];

  return quietQuestions(sessions.get(record.graph.leadSessionId)).flatMap((request) => {
    if (request.forUser === true) return [];

    if (away) return [{ request, at: 0 }];
    const told = owed.find(({ requestId }) => requestId === request.id);

    return told === undefined ? [] : [{ request, at: Date.parse(told.at) + QUESTION_FALLBACK_MS }];
  });
};

/** The next time after `now` that a question falls back to the user, if no Watch carries it. */
export const nextQuestionFallback = (
  model: Pick<ReadModel, "sessions">,
  record: ConstellationRecord,
  now: number
): number | null => {
  const times = fallbacks(model, record).flatMap(({ at }) => (at > now ? [at] : []));

  return times.length === 0 ? null : Math.min(...times);
};

/** Puts the Lead's questions no Navigator took in time in the user's Needs You (ADR 0124). */
export const handQuestionsToUser = Effect.fnUntraced(function* (id: ConstellationId) {
  const store = yield* EventStore;
  const now = yield* Clock.currentTimeMillis;

  const due = (model: ReadModel) => {
    const record = model.constellations.get(id);

    return record === undefined ? [] : fallbacks(model, record).filter(({ at }) => at <= now);
  };

  if (due(yield* store.model).length === 0) return;

  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed(
        due(model).flatMap(
          ({ request }) =>
            decideSession(model.sessions.get(request.sessionId), {
              type: "approval.handToUser",
              requestId: request.id,
            }).events
        )
      ),
  });
});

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

        const note =
          request.forUser === true ? HARNESS_QUESTION_FOR_USER_NOTE : HARNESS_QUESTION_NOTE;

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
        ]);
      },
    });
  }
});
