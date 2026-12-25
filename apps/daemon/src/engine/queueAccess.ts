/**
 * A queued Turn's sender is checked again as the Turn would start (ENG-941, README.md here):
 * whoever sent it must still be allowed to send a Turn into the session, and to approve in one
 * that approves for itself, and only the owner's starts in a paused worker (`pausedInput.ts`). A
 * Teammate's Command is checked again as it commits (ENG-960).
 */
import {
  type Actor,
  type Command,
  type Constellation,
  decideShareAccess,
  type Grant,
  isShareLive,
  NotGranted,
  type Pairing,
  type QueuedTurn,
  queuedTurnMayStart,
  ScheduleAuthority,
  type SessionId,
  type Share,
  shareCovers,
  type ShareRole,
} from "@polaris/protocol";
import { Clock, Context, Effect, Layer, Match, Option, Predicate } from "effect";
import { widenedModeRefusal } from "../schedules/authority.ts";
import { ShareBook } from "../shares/identities.ts";
import { constellationOf } from "../shares/shared.ts";
import type { ReadModel, SessionRecord } from "../store/model.ts";
import { queueOf } from "../store/queuedTurns.ts";
import type { DecideContext } from "./decider.ts";
import type { EngineRuntime } from "./runtime.ts";
import { mirroredGraphs, pausedInputRefusal } from "./sessionBoundary.ts";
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
  /** Other Hosts' Constellations the session works for (`DecideContext.mirrors`). */
  readonly mirrors?: ReadonlyArray<Constellation>;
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

/** The session's queued Turns whose sender may not start them now, each with why. */
export const barredTurns = (
  model: ReadModel,
  sessionId: SessionId,
  senders: Senders
): ReadonlyArray<BarredTurn> => {
  const record = model.sessions.get(sessionId);

  if (record === undefined || queueOf(record).length === 0) return [];
  const touch = { sessionId, constellationId: constellationOf(model, sessionId) };
  const selfApproves = !queuedTurnMayStart({ approves: false }, record.session.permissionMode);

  return queueOf(record).flatMap((queued) => {
    const reason =
      lostAccess(senders, touch, queued.actor, selfApproves) ??
      scheduleBarred(model, queued) ??
      pausedInputRefusal(model, sessionId, queued, senders.mirrors);

    return reason === null ? [] : [{ turnId: queued.id, reason }];
  });
};

/** The queued Turns to drop, read inside the commit that would start one of them. */
export type BarredAtCommit = (model: ReadModel) => Effect.Effect<ReadonlyArray<BarredTurn>>;

/**
 * `barredTurns` for the commit to come: the Shares are read as it decides, so none starts after
 * its sender's Share ended or changed role. Pairings are read now; either may be absent in tests.
 */
export const queueAccess = (
  store: EngineRuntime["Service"]["store"],
  shares: Option.Option<ShareBook["Service"]>,
  pairings: Option.Option<PairingBook["Service"]>,
  sessionId: SessionId
): Effect.Effect<BarredAtCommit> =>
  Effect.gen(function* () {
    const record = (yield* store.model).sessions.get(sessionId);
    const queued = record !== undefined && queueOf(record).length > 0;
    const paired = queued && Option.isSome(pairings) ? yield* pairings.value.all : null;

    return Effect.fnUntraced(function* (model: ReadModel) {
      return barredTurns(model, sessionId, {
        shares: Option.isSome(shares) ? yield* shares.value.all : null,
        pairings: paired,
        now: yield* Clock.currentTimeMillis,
        mirrors: yield* mirroredGraphs(store, sessionId),
      });
    });
  });

/** Whether a sent Turn's sender holds `approve`: a Teammate's from their Share, never by default. */
export const sendsWithApprove = (ctx: Pick<DecideContext, "actor" | "extensionGrant">): boolean => {
  const granted = ctx.extensionGrant?.includes("approve");

  if (Predicate.isTagged(ctx.actor, "Teammate")) return granted ?? false;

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

/** A Teammate's refusal as `dispatch` can answer it. */
const SHARE_CHANGED = "Your share no longer allows this";

/** What the gate let a Command through on, or what a Share has become since. */
interface Access {
  readonly actor: Actor;
  readonly extensionGrant: Grant | null;
  readonly shareRole: ShareRole | null;
}

/**
 * A Teammate's Command is decided on their Share as the commit finds it (ENG-960): the Grant and
 * role it holds now, or a refusal when the gate let it through on what it no longer is.
 */
export const teammateAtCommit = Effect.fnUntraced(function* <A extends Access>(
  shares: Option.Option<ShareBook["Service"]>,
  model: ReadModel,
  command: Command,
  access: A
) {
  const { actor } = access;

  if (!Predicate.isTagged(actor, "Teammate") || Option.isNone(shares)) return access;
  const sessionId = "sessionId" in command ? command.sessionId : null;
  const share = (yield* shares.value.all).find((held) => held.id === actor.shareId);

  const refusal = decideShareAccess(
    share === undefined ? [] : [share],
    yield* Clock.currentTimeMillis,
    "dispatch",
    command._tag,
    {
      sessionId,
      constellationId: sessionId === null ? null : constellationOf(model, sessionId),
    }
  );

  if (Predicate.isTagged(refusal, "NotShared"))
    return yield* new NotGranted({ what: refusal.what, needed: null, reason: SHARE_CHANGED });

  if (refusal !== null) return yield* refusal;

  return share === undefined
    ? access
    : { ...access, extensionGrant: share.grant, shareRole: share.role };
});
