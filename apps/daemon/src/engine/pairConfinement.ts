/**
 * A pair of running paired Sweeps works alone (ENG-1102, V-423, V-424): the one rule the
 * Engine's agent dispatch asks, whichever surface the command came through.
 */
import { type Command, NotFound, NotGranted, type SessionId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { ReadModel } from "../store/model.ts";

export interface Confined {
  /** The running review Tasks the caller is a pair of, or works under. */
  readonly reviews: string;
  readonly hidesSession: (sessionId: SessionId) => boolean;
}

/** Null when `caller` is no pair of a running review Task and works under none. */
export type PairConfinement = (model: ReadModel, caller: SessionId) => Confined | null;

/** Imported on the first agent dispatch, so Daemon startup stays free of paired Sweeps. */
export const loadPairConfinement = Effect.promise(async (): Promise<PairConfinement> => {
  const { pairingVisibility } = await import("../constellation/sweeps/visibility.ts");

  return (model, caller) => {
    const { sides, hidesSession } = pairingVisibility(model, caller);

    return sides.length === 0
      ? null
      : { reviews: sides.map((side) => side.review).join(", "), hidesSession };
  };
});

/** Every existing session a command acts on or reads from; a started session's new id is none. */
export const commandTargets = (command: Command): ReadonlyArray<SessionId> => {
  if (Predicate.isTagged(command, "StartSession")) return [];

  if (Predicate.isTagged(command, "ForkSession")) return [command.fromSessionId];

  if (Predicate.isTagged(command, "OpenReviewCheckout"))
    return Predicate.isTagged(command.subject, "SessionTurns") ? [command.subject.sessionId] : [];

  return "sessionId" in command ? [command.sessionId] : [];
};

/**
 * Why a confined `caller` may not dispatch `command`: a hidden target answers as an absent
 * session does, and it starts or forks no session. Null when it may.
 */
export const pairConfinementRefusal = (
  model: ReadModel,
  caller: SessionId,
  command: Command,
  confinement: PairConfinement
): NotFound | NotGranted | null => {
  const confined = confinement(model, caller);

  if (confined === null) return null;
  const hidden = commandTargets(command).find(confined.hidesSession);

  if (hidden !== undefined) return new NotFound({ what: "session", id: hidden });

  return Predicate.isTagged(command, "StartSession") || Predicate.isTagged(command, "ForkSession")
    ? new NotGranted({
        what: `dispatch:${command._tag}`,
        needed: null,
        reason: `This session is a pair of ${confined.reviews}'s paired Sweeps and works alone until ${confined.reviews} settles: it can't start or fork a session.`,
      })
    : null;
};
