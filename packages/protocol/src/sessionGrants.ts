/** Session authority and immutable Starter identity (ADR 0119). */
import { Effect, Schema } from "effect";
import { PairingId, ScheduleId, SessionId } from "./ids.ts";
import { Grant } from "./extensions.ts";

export const Starter = Schema.TaggedUnion({
  User: {},
  AgentSession: { sessionId: SessionId },
  Extension: { pairingId: PairingId },
  Cli: {},
  /** A Remote Agent through a Polaris Gateway (ADR 0124); read as `User` without `actor.remote-agent`. */
  RemoteAgent: { clientId: Schema.String, name: Schema.String },
  /**
   * A Schedule's firing (ADR 0145); read as `User` without `schedules`. `chain` is the agent
   * Schedule's maker and its Starters, so the session stays in that Starter chain.
   */
  Schedule: {
    scheduleId: ScheduleId,
    chain: Schema.Array(SessionId).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed([])),
      Schema.withConstructorDefault(Effect.succeed([]))
    ),
  },
});

export type Starter = typeof Starter.Type;

export const defaultStarter = Starter.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(Starter.cases.User.make({}))),
  Schema.withConstructorDefault(Effect.succeed(Starter.cases.User.make({})))
);

export const defaultSessionGrant = Grant.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(Grant.make(["read", "comment"]))),
  Schema.withConstructorDefault(Effect.succeed(Grant.make(["read", "comment"])))
);

export const SessionGrantKind = Schema.Literals(["start", "turn", "settings", "schedule"]);

export type SessionGrantKind = typeof SessionGrantKind.Type;

export const SessionStartLimit = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const GrantApproval = Schema.Struct({
  kind: SessionGrantKind,
  action: Schema.String,
  targetSessionId: Schema.NullOr(SessionId),
  rememberable: Schema.Boolean,
});

export const GrantScope = Schema.Literals(["session", "workspace"]);

const USER_STARTER = Starter.cases.User.make({});

const STARTER_CAPABILITIES: Partial<Record<Starter["_tag"], string>> = {
  RemoteAgent: "actor.remote-agent",
  Schedule: "schedules",
};

/** The Starter as a Client with `capabilities` decodes it: a variant it did not announce is `User`. */
export const starterFor = (starter: Starter, capabilities: ReadonlyArray<string>): Starter => {
  const needed = STARTER_CAPABILITIES[starter._tag];

  return needed !== undefined && !capabilities.includes(needed) ? USER_STARTER : starter;
};
