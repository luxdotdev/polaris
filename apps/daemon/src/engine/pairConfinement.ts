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

export interface PairConfinement {
  /** Null when `caller` is no pair of a running review Task and works under none. */
  readonly confined: (model: ReadModel, caller: SessionId) => Confined | null;
  /** The running reviews that keep `target`'s Turns from `caller`, a pair or not (V-403). */
  readonly holds: (model: ReadModel, caller: SessionId, target: SessionId) => string | null;
}

/** Imported on the first agent dispatch, so Daemon startup stays free of paired Sweeps. */
export const loadPairConfinement = Effect.promise(async (): Promise<PairConfinement> => {
  const [{ pairingVisibility }, { transcriptHold }] = await Promise.all([
    import("../constellation/sweeps/visibility.ts"),
    import("../constellation/sweeps/transcripts.ts"),
  ]);

  return {
    confined: (model, caller) => {
      const { sides, hidesSession } = pairingVisibility(model, caller);

      return sides.length === 0
        ? null
        : { reviews: sides.map((side) => side.review).join(", "), hidesSession };
    },
    holds: (model, caller, target) =>
      transcriptHold(model, pairingVisibility(model, caller), caller)(target),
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

/** Why an agent that is no pair may not copy a held session's work into a Fork or a checkout. */
const copyRefusal = (
  model: ReadModel,
  caller: SessionId,
  command: Command,
  { holds }: PairConfinement
) => {
  if (
    !Predicate.isTagged(command, "ForkSession") &&
    !Predicate.isTagged(command, "OpenReviewCheckout")
  )
    return null;

  for (const target of commandTargets(command)) {
    const reviews = holds(model, caller, target);

    if (reviews !== null)
      return new NotGranted({
        what: `dispatch:${command._tag}`,
        needed: null,
        reason: `That session sweeps for ${reviews}: no agent can fork it or open its changes until ${reviews} settles.`,
      });
  }

  return null;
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
  const confined = confinement.confined(model, caller);

  if (confined === null) return copyRefusal(model, caller, command, confinement);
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
