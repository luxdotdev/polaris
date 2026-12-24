/** A Host whose Shares run against a fake issuer in process, for the `Shares` service tests. */
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  Actor,
  InviteId,
  type NotFound,
  PersonId,
  SessionId,
  type ShareRefused,
  ShareTarget,
  type StatementRejected,
} from "@polaris/protocol";
import { RelayAddress, toBase64Url } from "@polaris/protocol/relay";
import {
  acceptHandshake,
  generateStaticKeyPair,
  RelayInitiator,
} from "@polaris/protocol/relay/party";
import { Effect, Layer, Redacted, Schema } from "effect";
import { DeviceSession } from "../linkedDevices/session.ts";
import { HostSecrets } from "../secrets/index.ts";
import { TeammateConnections, type TeammateDevice } from "./connection.ts";
import {
  type FakeDevice,
  type FakeIssuer,
  startFakeIssuer,
  type StatementOptions,
} from "./issuer.testing.ts";
import { Shares } from "./service.ts";

import { sharesLayer } from "./live.ts";
import { ShareStore } from "./store.ts";

export type CreateInput = Parameters<Shares["Service"]["create"]>[0];

export const OWNER = Actor.cases.Client.make({});

export const S1 = SessionId.make("s1");

export const PERSON = PersonId.make("p1");

export const INVITE = InviteId.make("inv_1");

export const CAPABILITY = "cap_secret";

const servers: Array<FakeIssuer> = [];

/** Stops the issuers a test started; call it after each. */
export const stopIssuers = () => {
  servers.splice(0).forEach((server) => server.stop());
};

export const issuer = async (now?: () => number) => {
  const server = await startFakeIssuer({ now });
  servers.push(server);
  server.invite(INVITE, CAPABILITY);

  return server;
};

/** A clock that moves only when told, from a whole second so a statement's `exp` lands exactly. */
export const frozenClock = () => {
  let at = Date.UTC(2026, 0, 1);

  return {
    now: () => at,
    advance: (ms: number) => {
      at += ms;
    },
  };
};

export const key = () => randomBytes(32).toString("base64url");

export const address = () => Schema.decodeSync(RelayAddress)(randomBytes(16).toString("base64url"));

export const device = (statement?: StatementOptions): FakeDevice => ({
  personId: PERSON,
  relayAddress: address(),
  noiseKey: key(),
  statement,
});

/**
 * Runs `program` on a Host whose Shares live under `root` and ask `server` in process; each
 * Teammate it serves a connection for is added to `served`.
 */
export const onHost = <A, E>(
  root: string,
  server: FakeIssuer,
  program: Effect.Effect<A, E, Shares>,
  served: Array<TeammateDevice> = [],
  /** One layer given to several runs is one Host's secrets, kept across its restarts. */
  secrets = HostSecrets.memory()
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const shares = yield* Shares;

      shares.bindTargets({
        session: (id) =>
          Effect.succeed(
            id === S1 || id === "worker" || id === "navigated-lead"
              ? {
                  touch: { sessionId: id, constellationId: null },
                  cwd: "/repo",
                  worker: id === "worker",
                  navigated: id === "navigated-lead",
                }
              : null
          ),
        hasConstellation: (id) => Effect.succeed(id === "c1"),
        turn: () => Effect.succeed(null),
      });

      return yield* program;
    }).pipe(
      Effect.provide(
        sharesLayer({
          fetch: server.fetch,
          now: server.now,
          timing: TIMING,
          skewMs: 0,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              ShareStore.layer(join(root, "shares.sqlite")),
              secrets,
              Layer.succeed(TeammateConnections)({
                serve: (_session, teammate) =>
                  Effect.sync(() => {
                    served.push(teammate);
                  }),
              })
            )
          )
        )
      ),
      Effect.scoped
    )
  );

export const TIMING = { waitS: 2, pauseMs: 5, retryMs: 20 };

/** `server`, recording each request the Host sends it; `held` has the signal of each poll not yet answered. */
export const recorded = (server: FakeIssuer) => {
  const asked: Array<string> = [];
  const held = new Set<AbortSignal>();

  const fetch: FakeIssuer["fetch"] = (url, init) => {
    asked.push(new URL(url).pathname);
    const answer = server.fetch(url, init);
    const signal = init?.signal;

    if (!new URL(url).searchParams.has("wait") || !signal) return answer;
    held.add(signal);

    return answer.finally(() => held.delete(signal));
  };

  return { asked, held, server: { ...server, fetch } };
};

/**
 * Shares with someone else and waits for enough polls of theirs, one pause after another, that
 * an earlier Share's poll would have been due among them.
 */
export const pollsOfAnother = Effect.fnUntraced(function* (server: FakeIssuer) {
  const shares = yield* Shares;
  const other = InviteId.make("other-invite");
  server.invite(other, CAPABILITY);
  yield* shares.create(invite(server, { inviteId: other }), OWNER);

  for (let poll = 0; poll * TIMING.pauseMs <= 2 * TIMING.retryMs; poll++) {
    const before = server.polls();
    server.list(other, []);
    yield* until(() => server.polls() > before, "the other Share's next poll");
  }
});

export const invite = (server: FakeIssuer, fields: Partial<CreateInput> = {}) => ({
  target: ShareTarget.cases.Session.make({ sessionId: S1 }),
  personId: PERSON,
  inviteeLogin: "octocat",
  role: "contributor" as const,
  expiresAt: null,
  issuer: server.issuer,
  inviteId: INVITE,
  hostCapability: Redacted.make(CAPABILITY),
  ...fields,
});

/** Fails a wait that outlasts this, under bun's 5 s test timeout so the message names it. */
export const within =
  (what: string) =>
  <A, E, R>(wait: Effect.Effect<A, E, R>) =>
    wait.pipe(
      Effect.timeoutOrElse({
        duration: "4 seconds",
        orElse: () => Effect.die(new Error(`timed out waiting for ${what}`)),
      })
    );

/** Polls a probe with no event to wait on. */
export const until = (probe: () => boolean, what: string) =>
  Effect.gen(function* () {
    while (!probe()) yield* Effect.sleep("5 millis");
  }).pipe(within(what));

/**
 * Waits for the Host to list `count` peers, checked each time its peers change; it resumes
 * after the Host's settle returns, not inside its listener.
 */
export const peersReach = (count: number, what: string) =>
  Effect.flatMap(Shares, (shares) =>
    Effect.callback<void>((resume) => {
      const check = () => {
        if (shares.guests.peers().length === count) resume(Effect.void);
      };

      const stop = shares.guests.watch(check);
      check();

      return Effect.sync(() => {
        stop();
      });
    })
  ).pipe(Effect.andThen(Effect.yieldNow), within(what));

/** A handshake whose init names nobody, as a Client before ENG-941's two Accounts sends. */
export const NO_PAYLOAD = new Uint8Array();

export const admits = (listed: FakeDevice) =>
  Effect.map(
    Shares,
    (shares) =>
      shares.guests.admit(
        Schema.decodeSync(RelayAddress)(listed.relayAddress),
        listed.noiseKey,
        NO_PAYLOAD
      ) !== null
  );

/** "accepted", a refusal's reason, or what a NotFound did not find. */
const endings = new WeakMap<DeviceSession, Promise<void>>();

/** Waits for a session `withSession` served to end. */
export const ends = (session: DeviceSession, what: string) =>
  Effect.promise(() => endings.get(session) ?? Promise.reject(new Error("not served here"))).pipe(
    within(what)
  );

/** A device with a real Noise key, and its session as the relay link would hand it over. */
export const withSession = () => {
  const host = generateStaticKeyPair();
  const noise = generateStaticKeyPair();
  const listed = { ...device(), noiseKey: toBase64Url(noise.publicKey) };

  const { session } = acceptHandshake(
    host,
    new RelayInitiator(noise, host.publicKey).init,
    () => true
  );

  const serve = (shares: Shares["Service"]) => {
    const { promise: over, resolve } = Promise.withResolvers<void>();

    const served = new DeviceSession(
      Schema.decodeSync(RelayAddress)(listed.relayAddress),
      session,
      {
        send: () => Promise.resolve(),
        ended: (ended) => {
          shares.guests.ended(ended);
          resolve();
        },
      }
    );

    const guestId = shares.guests.admit(served.peer, listed.noiseKey, NO_PAYLOAD);

    if (guestId === null) throw new Error("the device was not admitted");
    shares.guests.serve(served, guestId);
    endings.set(served, over);

    return served;
  };

  return { listed, serve };
};

export const refusalOf = <A, R>(
  effect: Effect.Effect<A, NotFound | ShareRefused | StatementRejected, R>
) =>
  effect.pipe(
    Effect.map(() => "accepted"),
    Effect.catchTag("NotFound", (error) => Effect.succeed(error.what)),
    Effect.catch((error) => Effect.succeed(error.reason))
  );
