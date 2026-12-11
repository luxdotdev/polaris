/**
 * Answering an approval or question in place, on Home and in the needs you inbox (18-1): one
 * action per request, outside any card, so a failure stays on its request and an answer sent
 * can't be sent again while the feed still lists it.
 */
import { type ActionState, createActionStore } from "@polaris/view-state";
import { Data, Option } from "effect";

export const answers = createActionStore<null, string>({
  defect: (cause) => (cause instanceof Error ? cause.message : String(cause)),
});

/** Keyed by the request, not the card: a session's next request starts unanswered. */
export const answerKeyOf = (hostId: string, sessionId: string, requestId: string) =>
  `${hostId}/${sessionId}/${requestId}`;

/** Sends once per request; `None` when one is on its way or was already answered. */
export const sendAnswer = async (key: string, reply: () => Promise<void>) => {
  if (answers.get(key).value === "done") return Option.none();

  return answers.run(key, async () => {
    await reply();

    return { ok: true as const, value: null };
  });
};

export type AnswerView = Data.TaggedEnum<{
  Answerable: Record<never, never>;
  Sending: Record<never, never>;
  /** Sent; the card leaves when the feed drops the request. */
  Answered: Record<never, never>;
  Failed: Record<never, never>;
  /** The Host isn't connected: shown, not answerable, with a failure still said. */
  Away: { readonly failed: boolean };
}>;

const AnswerView = Data.taggedEnum<AnswerView>();

export interface AnswerInput {
  readonly action: ActionState;
  readonly connected: boolean;
}

export const answerViewOf = ({ action, connected }: AnswerInput): AnswerView => {
  if (action === "pending") return AnswerView.Sending();

  if (action === "done") return AnswerView.Answered();

  if (!connected) return AnswerView.Away({ failed: action === "failed" });

  return action === "failed" ? AnswerView.Failed() : AnswerView.Answerable();
};

export const isLive = (view: AnswerView) =>
  AnswerView.$match(view, {
    Answerable: () => true,
    Failed: () => true,
    Sending: () => false,
    Answered: () => false,
    Away: () => false,
  });

export const showsFailure = (view: AnswerView) =>
  AnswerView.$match(view, {
    Failed: () => true,
    Away: ({ failed }) => failed,
    Answerable: () => false,
    Sending: () => false,
    Answered: () => false,
  });
