/** What the Remote binding reads and calls on this Host; tests give fakes at this boundary. */
import type {
  AgentSession,
  HarnessKind,
  RemoteAgentIdentity,
  RemoteAgentRouteConfig,
  RemoteSessionRef,
  Starter,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { Engine } from "../../engine/Engine.ts";
import type { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import type { SessionDefaultsFor } from "../sessions/control.ts";
import type { Idempotency } from "../tools/idempotency.ts";

export interface RemoteHarness {
  readonly kind: HarnessKind;
  /** Installed and signed in. */
  readonly ready: boolean;
  /** Why it is not ready, for `E-HARNESS-UNAVAILABLE`. */
  readonly status: string;
}

export interface RemotePorts {
  readonly store: EventStore["Service"];
  readonly dispatch: Engine["Service"]["dispatch"];
  /**
   * Every Harness this Host knows, in the order the Host lists them. Finding out what is ready
   * runs their programs, unless `cached`: then only what is known already. Neither runs a usage
   * check: a Harness only its usage tells about is `unknown` until the user's own probe (ENG-1290).
   */
  readonly harnesses: (
    cached?: "cached"
  ) => import("effect").Effect.Effect<ReadonlyArray<RemoteHarness>>;
  /**
   * A Harness's Model ids from the Host's shared listing; empty when it gives none in time.
   * `wanted` and `listed` may start its program when none are cached, `wanted` worth the longer
   * wait. `cached` starts nothing.
   */
  readonly models: (
    harness: HarnessKind,
    how: "wanted" | "listed" | "cached"
  ) => import("effect").Effect.Effect<ReadonlyArray<string>>;
  readonly defaults: SessionDefaultsFor;
  readonly idempotency: Idempotency;
  /** This Daemon's release. */
  readonly version: string;
}

/** One request, as admission resolved it. */
export interface RemoteCaller {
  readonly agent: RemoteAgentIdentity;
  readonly config: RemoteAgentRouteConfig;
}

/** Whether it may start Agent Sessions here; one that may only read never starts a Harness. */
export const mayStart = ({ config }: RemoteCaller) => config.grant.includes("start");

/** The key a Remote Agent's command ids hash under: issuer, person and client. */
export const callerKey = ({ agent, config }: RemoteCaller) =>
  `remote:${config.account.issuer}|${config.account.personId}|${agent.clientId}` as const;

/** Whether `starter` is this same Remote Agent: its client id, never its name. */
export const startedBy = (starter: Starter, agent: Pick<RemoteAgentIdentity, "clientId">) =>
  Predicate.isTagged(starter, "RemoteAgent") && starter.clientId === agent.clientId;

/** The name `session` takes: the first 8 characters of the id after its `session_` prefix. */
export const sessionName = (session: Pick<AgentSession, "id">) =>
  session.id.replace(/^session_/, "").slice(0, 8);

export const sessionRef = (
  session: AgentSession,
  workspace: string,
  agent: RemoteAgentIdentity
): RemoteSessionRef => ({
  name: sessionName(session),
  title: session.title,
  workspace,
  harness: session.harness,
  state: session.state,
  yours: startedBy(session.starter, agent),
  since: session.updatedAt,
});

/**
 * The reviews that keep a session's Turns from every Remote Agent, and the session as one is
 * shown it: a held one's title and words are its pair's own (V-403).
 */
export const remoteHold = Effect.fnUntraced(function* (model: ReadModel) {
  const { SEES_EVERYTHING, transcriptHold, withoutWords } = yield* Effect.promise(
    () => import("../../constellation/sweeps/index.ts")
  );

  const holds = transcriptHold(model, SEES_EVERYTHING, null);

  return (session: AgentSession) => {
    const review = holds(session.id);

    return { review, shown: review === null ? session : withoutWords(session, review) };
  };
});
