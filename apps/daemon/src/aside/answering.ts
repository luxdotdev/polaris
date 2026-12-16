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
  /** Answers whose ending is being recorded: their text is final and takes nothing more. */
  const sealed = new Set<SessionId>();

  return AsideAnswering.of({
    current: (sessionId) => answers.get(sessionId),
    start: (sessionId, asideId, entryId) => {
      answers.set(sessionId, { asideId, entryId, text: "" });
      sealed.delete(sessionId);
    },
    append: (sessionId, entryId, text) => {
      const answer = answers.get(sessionId);

      if (answer?.entryId !== entryId || sealed.has(sessionId)) return null;
      answers.set(sessionId, { ...answer, text: answer.text + text });

      return answer.text.length;
    },
    seal: (sessionId, entryId) => {
      const answer = answers.get(sessionId);

      if (answer?.entryId !== entryId) return "";
      sealed.add(sessionId);

      return answer.text;
    },
    end: (sessionId, entryId) => {
      if (answers.get(sessionId)?.entryId !== entryId) return;
      answers.delete(sessionId);
      sealed.delete(sessionId);
    },
    size: () => answers.size,
  });
};

export class AsideAnswering extends Context.Service<
  AsideAnswering,
  {
    readonly current: (sessionId: SessionId) => Answering | undefined;
    readonly start: (sessionId: SessionId, asideId: AsideId, entryId: AsideEntryId) => void;
    /** Adds to `entryId`'s answer and returns its length before; null once it is sealed or gone. */
    readonly append: (sessionId: SessionId, entryId: AsideEntryId, text: string) => number | null;
    /**
     * Freezes `entryId`'s answer before its ending is recorded and returns its final text; empty
     * if it wasn't answering. Sealing again returns the same text.
     */
    readonly seal: (sessionId: SessionId, entryId: AsideEntryId) => string;
    /** Forgets `entryId`'s answer once its ending is recorded; nothing if another one started. */
    readonly end: (sessionId: SessionId, entryId: AsideEntryId) => void;
    readonly size: () => number;
  }
>()("polaris/daemon/aside/AsideAnswering") {
  static readonly layer = Layer.sync(AsideAnswering, make);
}
