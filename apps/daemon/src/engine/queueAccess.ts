/**
 * A queued Turn's sender is checked again as the Turn would start (ENG-941, README.md here):
 * whoever sent it must still be allowed to send a Turn into the session, and to approve in one
 * that approves for itself.
 */
import {
  type Actor,
  isShareLive,
  type Pairing,
  type QueuedTurn,
  queuedTurnMayStart,
  ScheduleAuthority,
  type SessionId,
  type Share,
  shareCovers,
} from "@polaris/protocol";
import { Clock, Context, Effect, Layer, Match, Option, Predicate } from "effect";
import { widenedModeRefusal } from "../schedules/authority.ts";
import { ShareBook } from "../shares/identities.ts";
import { constellationOf } from "../shares/shared.ts";
import type { ReadModel, SessionRecord } from "../store/model.ts";
import { queueOf } from "../store/queuedTurns.ts";
import type { DecideContext } from "./decider.ts";
import type { EngineRuntime } from "./runtime.ts";
import type { BarredTurn } from "./session.inputs.ts";

/** The Host's Pairings for the Engine, built before the Pairing store: null until it is bound. */
export class PairingBook extends Context.Service<
  PairingBook,
  {
    readonly all: Effect.Effect<ReadonlyArray<Pairing> | null>;
    readonly bind: (pairings: Effect.Effect<ReadonlyArray<Pairing> | null>) => void;
  }
>()("polaris/daemon/engine/PairingBook") {
  static readonly layer = Layer.sync(PairingBook, () => {
    let source = Effect.succeed<ReadonlyArray<Pairing> | null>(null);

    return PairingBook.of({
      all: Effect.suspend(() => source),
      bind: (pairings) => {
        source = pairings;
      },
    });
  });
}

/** What the Host knows of who may send; null where it can't tell, which bars nobody. */
export interface Senders {
  readonly shares: ReadonlyArray<Share> | null;
  readonly pairings: ReadonlyArray<Pairing> | null;
  readonly now: number;
}

type Touch = Parameters<typeof shareCovers>[1];

/** The live Share `shareId` names that covers `touch`; null when none does. */
const liveShare = (shares: ReadonlyArray<Share>, now: number, touch: Touch, shareId: string) =>
  shares.find((s) => s.id === shareId && isShareLive(s, now) && shareCovers(s.target, touch)) ??
  null;

const teammate = (
  senders: Senders,
  touch: Touch,
  shareId: string,
  selfApproves: boolean
): string | null => {
  if (senders.shares === null) return null;
  const share = liveShare(senders.shares, senders.now, touch, shareId);

  if (share === null) return "Their share ended";

  if (!share.grant.includes("turn")) return "Their share no longer allows turns";

  return selfApproves && !share.grant.includes("approve")
    ? "Their share no longer allows approving"
    : null;
};

const extension = (senders: Senders, pairingId: string, selfApproves: boolean): string | null => {
  if (senders.pairings === null) return null;
  const pairing = senders.pairings.find((p) => p.id === pairingId);

  if (pairing === undefined || pairing.revokedAt !== null) return "Its extension was unpaired";

  if (!pairing.grant.includes("turn")) return "Its extension may no longer send turns";

  return selfApproves && !pairing.grant.includes("approve")
    ? "Its extension may no longer approve"
    : null;
};

/** Why `actor` may no longer send a Turn into the session; null when they may. */
const lostAccess = (
  senders: Senders,
  touch: Touch,
  actor: Actor,
  selfApproves: boolean
): string | null =>
  Match.value(actor).pipe(
    Match.tags({
      Teammate: (a) => teammate(senders, touch, a.shareId, selfApproves),
      Extension: (a) => extension(senders, a.pairingId, selfApproves),
    }),
    Match.orElse(() => null)
  );

/**
 * Whether a Teammate's Turn queues holding `approve`, from their live Share; false with no
 * live Share. Null for anyone else, or when the Host's Shares are unknown.
 */
export const teammateApproves = (
  model: ReadModel,
  sessionId: SessionId,
  shares: ReadonlyArray<Share> | null,
  now: number,
  actor: Actor
): boolean | null => {
  if (shares === null || !Predicate.isTagged(actor, "Teammate")) return null;
  const touch = { sessionId, constellationId: constellationOf(model, sessionId) };

  return liveShare(shares, now, touch, actor.shareId)?.grant.includes("approve") ?? false;
};

/** A Schedule's queued Turn, when its Schedule is gone or its session's mode was widened since. */
const scheduleBarred = (model: ReadModel, queued: QueuedTurn): string | null => {
  if (!Predicate.isTagged(queued.actor, "Schedule")) return null;
  const schedule = model.schedules?.schedules.get(queued.actor.scheduleId);

  if (schedule === undefined) return "Its Schedule was cancelled before it could start.";

  if (!schedule.pending.some((handoff) => handoff.turnId === queued.id))
    return "Its Schedule firing has already settled.";
  const { authority } = schedule;

  return ScheduleAuthority.guards.Agent(authority)
    ? widenedModeRefusal(model, queued.sessionId, authority.permissionMode)
    : null;
};

/** The session's queued Turns whose sender lost the access they queued with, each with why. */
export const barredTurns = (
  model: ReadModel,
  sessionId: SessionId,
  senders: Senders
): ReadonlyArray<BarredTurn> => {
  const record = model.sessions.get(sessionId);

  if (record === undefined) return [];
  const touch = { sessionId, constellationId: constellationOf(model, sessionId) };
  const selfApproves = !queuedTurnMayStart({ approves: false }, record.session.permissionMode);

  return queueOf(record).flatMap((queued) => {
    const reason =
      lostAccess(senders, touch, queued.actor, selfApproves) ?? scheduleBarred(model, queued);

    return reason === null ? [] : [{ turnId: queued.id, reason }];
  });
};

/** `barredTurns` now, from the Shares and Pairings the Host has (either may be absent in tests). */
export const queueAccess = (
  store: EngineRuntime["Service"]["store"],
  shares: Option.Option<ShareBook["Service"]>,
  pairings: Option.Option<PairingBook["Service"]>,
  sessionId: SessionId
) =>
  Effect.gen(function* () {
    const model = yield* store.model;
    const record = model.sessions.get(sessionId);

    if (record === undefined || queueOf(record).length === 0) return [];

    return barredTurns(model, sessionId, {
      shares: Option.isSome(shares) ? yield* shares.value.all : null,
      pairings: Option.isSome(pairings) ? yield* pairings.value.all : null,
      now: yield* Clock.currentTimeMillis,
    });
  });

/** Whether a sent Turn's sender holds `approve`: a Teammate's from their Share, never by default. */
export const sendsWithApprove = (
  ctx: Pick<DecideContext, "actor" | "extensionGrant" | "teammateApproves">
): boolean => {
  const granted = ctx.extensionGrant?.includes("approve");

  if (Predicate.isTagged(ctx.actor, "Teammate")) return ctx.teammateApproves ?? granted ?? false;

  return granted ?? true;
};

/** Why the sender can't send a Turn into `record`, when it is a Polaris Subagent (ADR 0143). */
export const subagentSendRefusal = (
  ctx: Pick<DecideContext, "actor" | "agentSessionId" | "subagentAction">,
  record: SessionRecord
): string | null => {
  if (record.session.subagent === undefined || ctx.subagentAction !== undefined) return null;

  const user =
    ctx.agentSessionId === undefined &&
    Predicate.or(
      Predicate.isTagged("Client"),
      Predicate.or(Predicate.isTagged("LinkedDevice"), Predicate.isTagged("Schedule"))
    )(ctx.actor);

  return user
    ? null
    : "Only the user or the parent through subagent send can message this Polaris Subagent.";
};
