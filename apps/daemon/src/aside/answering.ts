/**
 * The answers being written now, one per session at most (ADR 0125): the Aside service keeps
 * each one's text so far here, and a session stream sends it to a Client that subscribes mid-answer.
 */
import type { AsideEntryId, AsideId, SessionId } from "@polaris/protocol";
import { Context, Layer } from "effect";

export interface Answering {
  readonly asideId: AsideId;
  readonly entryId: AsideEntryId;
  readonly text: string;
}

const make = () => {
  const answers = new Map<SessionId, Answering>();

  return AsideAnswering.of({
    current: (sessionId) => answers.get(sessionId),
    start: (sessionId, asideId, entryId) => {
      answers.set(sessionId, { asideId, entryId, text: "" });
    },
    append: (sessionId, entryId, text) => {
      const answer = answers.get(sessionId);

      if (answer?.entryId !== entryId) return null;
      answers.set(sessionId, { ...answer, text: answer.text + text });

      return answer.text.length;
    },
    end: (sessionId, entryId) => {
      const answer = answers.get(sessionId);

      if (answer?.entryId !== entryId) return "";
      answers.delete(sessionId);

      return answer.text;
    },
    size: () => answers.size,
  });
};

export class AsideAnswering extends Context.Service<
  AsideAnswering,
  {
    readonly current: (sessionId: SessionId) => Answering | undefined;
    readonly start: (sessionId: SessionId, asideId: AsideId, entryId: AsideEntryId) => void;
    /** Adds to `entryId`'s answer and returns its length before; null once it isn't answering. */
    readonly append: (sessionId: SessionId, entryId: AsideEntryId, text: string) => number | null;
    /** Forgets `entryId`'s answer and returns its text so far; empty if it wasn't answering. */
    readonly end: (sessionId: SessionId, entryId: AsideEntryId) => string;
    readonly size: () => number;
  }
>()("polaris/daemon/aside/AsideAnswering") {
  static readonly layer = Layer.sync(AsideAnswering, make);
}
