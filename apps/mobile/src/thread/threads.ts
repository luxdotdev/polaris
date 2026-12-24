/**
 * Open threads by Host and session, outside any screen: a screen leases one,
 * and a reconnect or leaving the screen keeps it, its transcript and its
 * queued follow-ups. It closes once no screen holds it and nothing is pending.
 */
import type { ThreadController } from "./controller.ts";
import { Handoff } from "./handoff.ts";
import { type LostSend, secureUnsentStore, type UnsentStore } from "./unsentStore.ts";

export interface ThreadLease {
  readonly controller: ThreadController;
  /** The screen let go; calling it again does nothing. */
  readonly release: () => void;
}

interface Held {
  readonly controller: ThreadController;
  leases: number;
  /** The kept prompt this thread shows, until its Turn does; null without one. */
  lost: LostSend | null;
  readonly stop: () => void;
}

export interface ThreadRegistry {
  /** The thread held for this key, else a new one from `open`; null when neither. */
  readonly acquire: (key: string, open: (() => ThreadController) | null) => ThreadLease | null;
  /**
   * Gives the thread for this key what another screen left it: now if it is open, else once it opens.
   * Resolves whether a restart keeps it: a lost prompt is written to the phone until its Turn shows.
   */
  readonly hand: (key: string, handoff: Handoff) => Promise<boolean>;
}

export const threadKey = (hostId: string, sessionId: string) => `${hostId}\u0000${sessionId}`;

export const makeThreadRegistry = (unsent: UnsentStore | null = null): ThreadRegistry => {
  const threads = new Map<string, Held>();
  const waiting = new Map<string, Handoff>();

  const closeIfIdle = (key: string) => {
    const held = threads.get(key);

    if (held === undefined || held.leases > 0 || held.controller.busy()) return;
    threads.delete(key);
    held.stop();
    held.controller.dispose();
  };

  /** The Host ran the kept prompt once its send left the thread for its Turn. */
  const forgetLanded = (key: string, held: Held) => {
    const { lost } = held;

    if (lost === null || held.controller.get().sends.some((s) => s.command === lost.command))
      return;
    held.lost = null;
    void unsent?.forget(key, lost.commandId);
  };

  const give = (held: Held, handoff: Handoff) => {
    if (Handoff.$is("LostSend")(handoff)) held.lost = handoff;
    held.controller.receive(handoff);
  };

  /** A thread opened after a restart, or after its last screen let it go, takes back its prompt. */
  const restore = async (key: string, held: Held) => {
    const kept = (await unsent?.load(key)) ?? null;

    if (kept !== null && threads.get(key) === held && held.lost === null) give(held, kept);
  };

  const open = (key: string, make: () => ThreadController): Held => {
    const controller = make();

    const held: Held = {
      controller,
      leases: 0,
      lost: null,
      stop: controller.subscribe(() => {
        forgetLanded(key, held);
        closeIfIdle(key);
      }),
    };

    threads.set(key, held);
    void restore(key, held);

    return held;
  };

  return {
    hand: (key, handoff) => {
      // Written first: a thread that already shows its Turn forgets it at once.
      const saved = Handoff.$is("LostSend")(handoff) ? unsent?.save(key, handoff) : undefined;
      const held = threads.get(key);

      if (held === undefined) waiting.set(key, handoff);
      else give(held, handoff);

      return saved ?? Promise.resolve(false);
    },
    acquire: (key, make) => {
      const held = threads.get(key) ?? (make === null ? null : open(key, make));

      if (held === null) return null;
      held.leases++;
      // Once leased: a thread no screen holds closes on its first change.
      const handoff = waiting.get(key);

      if (handoff !== undefined) give(held, handoff);
      waiting.delete(key);
      let released = false;

      return {
        controller: held.controller,
        release: () => {
          if (released) return;
          released = true;
          held.leases--;
          closeIfIdle(key);
        },
      };
    },
  };
};

/** The app's threads, shared by every screen that opens one. */
export const threads = makeThreadRegistry(secureUnsentStore);
