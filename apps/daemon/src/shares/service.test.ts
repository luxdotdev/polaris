import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  Actor,
  ConstellationId,
  encodeTeammateInit,
  InviteId,
  type NotFound,
  PersonId,
  SessionId,
  type Share,
  ShareId,
  ShareLogEntry,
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
import { tempDir } from "../platform/tempDir.testing.ts";
import { HostSecrets } from "../secrets/index.ts";
import { TeammateConnections, type TeammateDevice } from "./connection.ts";
import {
  type FakeDevice,
  type FakeIssuer,
  startFakeIssuer,
  type StatementOptions,
} from "./issuer.testing.ts";
import { waitForListing } from "./observers.testing.ts";
import { Shares } from "./service.ts";

type CreateInput = Parameters<Shares["Service"]["create"]>[0];

import { sharesLayer } from "./live.ts";
import { ShareStore } from "./store.ts";

const OWNER = Actor.cases.Client.make({});

const S1 = SessionId.make("s1");

const PERSON = PersonId.make("p1");

const INVITE = InviteId.make("inv_1");

const CAPABILITY = "cap_secret";

const servers: Array<FakeIssuer> = [];

afterEach(() => {
  servers.splice(0).forEach((server) => server.stop());
});

const issuer = async (now?: () => number) => {
  const server = await startFakeIssuer({ now });
  servers.push(server);
  server.invite(INVITE, CAPABILITY);

  return server;
};

/** A clock that moves only when told, from a whole second so a statement's `exp` lands exactly. */
const frozenClock = () => {
  let at = Date.UTC(2026, 0, 1);

  return {
    now: () => at,
    advance: (ms: number) => {
      at += ms;
    },
  };
};

const key = () => randomBytes(32).toString("base64url");

const address = () => Schema.decodeSync(RelayAddress)(randomBytes(16).toString("base64url"));

const device = (statement?: StatementOptions): FakeDevice => ({
  personId: PERSON,
  relayAddress: address(),
  noiseKey: key(),
  statement,
});

/**
 * Runs `program` on a Host whose Shares live under `root` and ask `server` in process; each
 * Teammate it serves a connection for is added to `served`.
 */
const onHost = <A, E>(
  root: string,
  server: FakeIssuer,
  program: Effect.Effect<A, E, Shares>,
  served: Array<TeammateDevice> = []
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
              HostSecrets.memory(),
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

const TIMING = { waitS: 2, pauseMs: 5, retryMs: 20 };

/** `server`, recording each request the Host sends it; `held` has the signal of each poll not yet answered. */
const recorded = (server: FakeIssuer) => {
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
const pollsOfAnother = Effect.fnUntraced(function* (server: FakeIssuer) {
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

const invite = (server: FakeIssuer, fields: Partial<CreateInput> = {}) => ({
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
const within =
  (what: string) =>
  <A, E, R>(wait: Effect.Effect<A, E, R>) =>
    wait.pipe(
      Effect.timeoutOrElse({
        duration: "4 seconds",
        orElse: () => Effect.die(new Error(`timed out waiting for ${what}`)),
      })
    );

/** Polls a probe with no event to wait on. */
const until = (probe: () => boolean, what: string) =>
  Effect.gen(function* () {
    while (!probe()) yield* Effect.sleep("5 millis");
  }).pipe(within(what));

/**
 * Waits for the Host to list `count` peers, checked each time its peers change; it resumes
 * after the Host's settle returns, not inside its listener.
 */
const peersReach = (count: number, what: string) =>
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
const NO_PAYLOAD = new Uint8Array();

const admits = (listed: FakeDevice) =>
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
const ends = (session: DeviceSession, what: string) =>
  Effect.promise(() => endings.get(session) ?? Promise.reject(new Error("not served here"))).pipe(
    within(what)
  );

/** A device with a real Noise key, and its session as the relay link would hand it over. */
const withSession = () => {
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

const refusalOf = <A, R>(
  effect: Effect.Effect<A, NotFound | ShareRefused | StatementRejected, R>
) =>
  effect.pipe(
    Effect.map(() => "accepted"),
    Effect.catchTag("NotFound", (error) => Effect.succeed(error.what)),
    Effect.catch((error) => Effect.succeed(error.reason))
  );

test("a live Share lists and admits the device its issuer vouches for, and logs the acceptance", async () => {
  const server = await issuer();
  const phone = device();

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const share = yield* shares.create(invite(server), OWNER);

      expect(share.person).toMatchObject({ id: PERSON, login: "octocat", commitEmail: null });
      expect(yield* admits(phone)).toBe(false);

      server.list(INVITE, [phone]);
      yield* peersReach(1, "the device to be listed");

      expect(shares.guests.peers()).toEqual([Schema.decodeSync(RelayAddress)(phone.relayAddress)]);
      expect(yield* admits(phone)).toBe(true);
      // The key is admitted only from the address the issuer listed it at.
      expect(shares.guests.admit(address(), phone.noiseKey, NO_PAYLOAD)).toBeNull();

      const [listing] = yield* shares.list(null);

      expect(listing?.log.map((entry) => entry._tag)).toEqual(["Invited", "Accepted"]);
      expect(listing?.share.person).toMatchObject({
        id: PERSON,
        name: "The Octocat",
        commitEmail: "octocat@github.test",
      });
    })
  );
});

test("a device key under two persons is admitted as the one its handshake names, and each statement reaches only its own person's Shares", async () => {
  const server = await issuer();
  const WORK = PersonId.make("p-work");
  const WORK_INVITE = InviteId.make("inv_work");
  const phone = device();
  const at = Schema.decodeSync(RelayAddress)(phone.relayAddress);
  server.invite(WORK_INVITE, CAPABILITY);

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const personal = yield* shares.create(invite(server), OWNER);

      const work = yield* shares.create(
        invite(server, {
          personId: WORK,
          inviteId: WORK_INVITE,
          target: ShareTarget.cases.Constellation.make({
            constellationId: ConstellationId.make("c1"),
          }),
        }),
        OWNER
      );

      // One device, signed in to both Accounts: the same key and address under each person.
      server.list(INVITE, [phone]);
      server.list(WORK_INVITE, [{ ...phone, personId: WORK }]);

      const as = (personId: PersonId, issuer = server.issuer) =>
        shares.guests.admit(at, phone.noiseKey, encodeTeammateInit({ issuer, personId }));

      yield* until(() => as(PERSON) !== null && as(WORK) !== null, "both persons to be listed");

      // Each named person has its own guest; a person or issuer the key isn't listed for has none.
      expect(as(PERSON)).not.toBe(as(WORK));
      expect(as(PersonId.make("p-other"))).toBeNull();
      expect(as(PERSON, "https://other.test")).toBeNull();

      const device = (personId: PersonId) => ({
        issuer: server.issuer,
        personId,
        noiseKey: phone.noiseKey,
        relayAddress: at,
      });

      const statementOf = (personId: PersonId) =>
        Effect.map(
          Effect.promise(() => server.statement(personId, phone.noiseKey)),
          Redacted.make
        );

      const reached = (connection: PersonId, statement: PersonId) =>
        Effect.flatMap(statementOf(statement), (presented) =>
          shares.present(device(connection), presented).pipe(
            Effect.map((standing) => standing.shares.map((share) => share.id)),
            Effect.catch((error) => Effect.succeed(error.reason))
          )
        );

      expect(yield* reached(PERSON, PERSON)).toEqual([personal.id]);
      expect(yield* reached(WORK, WORK)).toEqual([work.id]);
      expect(yield* reached(PERSON, WORK)).toBe("person");
      expect(yield* reached(WORK, PERSON)).toBe("person");
      expect(shares.sharesOf(device(PERSON)).map((share) => share.id)).toEqual([personal.id]);
      expect(shares.sharesOf(device(WORK)).map((share) => share.id)).toEqual([work.id]);
    })
  );
});

test("a handshake that names nobody on a key with two persons is admitted as neither, whatever statement it presents", async () => {
  const server = await issuer();
  const WORK = PersonId.make("p-work");
  const WORK_INVITE = InviteId.make("inv_work");
  const { listed: phone, serve } = withSession();
  server.invite(WORK_INVITE, CAPABILITY);

  const served: Array<TeammateDevice> = [];

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      yield* shares.create(invite(server), OWNER);
      yield* shares.create(invite(server, { personId: WORK, inviteId: WORK_INVITE }), OWNER);
      server.list(INVITE, [phone]);
      yield* peersReach(1, "the first person to be listed");

      // Under one person the key is that person, as before.
      serve(shares);
      expect(served.map((device) => device.personId)).toEqual([PERSON]);

      server.list(WORK_INVITE, [{ ...phone, personId: WORK }]);

      const named = () =>
        shares.guests.admit(
          Schema.decodeSync(RelayAddress)(phone.relayAddress),
          phone.noiseKey,
          encodeTeammateInit({ issuer: server.issuer, personId: WORK })
        );

      yield* until(() => named() !== null, "the second person to be listed");
      serve(shares);

      const unnamed = served.at(-1);

      if (unnamed === undefined || served.length !== 2) throw new Error("no second session");

      expect(shares.sharesOf(unnamed)).toEqual([]);
      expect(yield* refusalOf(shares.standing(unnamed))).toBe("person");

      for (const personId of [PERSON, WORK]) {
        const statement = yield* Effect.promise(() => server.statement(personId, phone.noiseKey));

        expect(yield* refusalOf(shares.present(unnamed, Redacted.make(statement)))).toBe("person");
      }
    }),
    served
  );
});

const unvouched: ReadonlyArray<readonly [string, FakeDevice]> = [
  ["whose statement another key signed", device({ forged: true })],
  ["whose statement another issuer issued", device({ iss: "https://evil.test" })],
  ["whose statement names another person", device({ sub: "p2" })],
  ["whose statement is stale", device({ ttlS: -5 })],
  ["whose statement names another device", device({ noiseKey: key() })],
  ["that the issuer lists for another person", { ...device(), personId: "p2" }],
];

test.each(unvouched)(
  "a device %s is neither listed nor admitted",
  async (_, listed) => {
    const server = await issuer(frozenClock().now);
    const honest = device();

    const honestPeer = {
      issuer: server.issuer,
      personId: PERSON,
      noiseKey: honest.noiseKey,
      relayAddress: Schema.decodeSync(RelayAddress)(honest.relayAddress),
    };

    await onHost(
      tempDir("pl-shares-"),
      server,
      Effect.gen(function* () {
        const shares = yield* Shares;
        const share = yield* shares.create(invite(server), OWNER);

        // The honest device in the same listing proves the whole response was applied.
        server.list(INVITE, [listed, honest]);
        yield* waitForListing(share.id, honestPeer);

        expect(yield* admits(honest)).toBe(true);
        expect(yield* admits(listed)).toBe(false);
        expect(shares.guests.peers()).toEqual([honestPeer.relayAddress]);
      })
    );
  },
  60_000
);

test("revoking ends the person's session and stops admitting the device at once, and ends the poll and the capability", async () => {
  const { asked, held, server } = recorded(await issuer());
  const { listed: phone, serve } = withSession();

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const share = yield* shares.create(invite(server), OWNER);
      server.list(INVITE, [phone]);
      yield* peersReach(1, "the device to be listed");
      const session = serve(shares);

      expect(session.isClosed).toBe(false);
      yield* until(() => held.size === 1, "the next poll to be held");
      const [poll] = held;
      const revoked = yield* shares.revoke(share.id, OWNER);

      // The poll in flight is dropped rather than left to the issuer's answer.
      expect(poll?.aborted).toBe(true);
      // The person's open session is over by the time the owner has their answer.
      expect(session.isClosed).toBe(true);
      expect(revoked.revokedAt).not.toBeNull();
      expect(yield* admits(phone)).toBe(false);
      expect(shares.guests.peers()).toEqual([]);
      yield* until(() => server.revoked(INVITE), "the capability to be ended");

      expect((yield* shares.list(null))[0]?.log.at(-1)?._tag).toBe("Revoked");

      const ofInvite = () => asked.filter((path) => path.includes(INVITE)).length;
      const before = ofInvite();
      yield* pollsOfAnother(server);

      expect(ofInvite()).toBe(before);
      expect(yield* refusalOf(shares.renew(share.id, null, OWNER))).toBe("ended");
    })
  );
});

test("changing a live Share's role ends the sessions through it, logs who did it, and reads back", async () => {
  const server = await issuer();
  const { listed: phone, serve } = withSession();
  const root = tempDir("pl-shares-");

  await onHost(
    root,
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const share = yield* shares.create(invite(server), OWNER);
      server.list(INVITE, [phone]);
      yield* peersReach(1, "the device to be listed");
      const session = serve(shares);

      // The role it has already: nothing ends and nothing is logged.
      expect((yield* shares.setRole(share.id, "contributor", OWNER)).role).toBe("contributor");
      expect(session.isClosed).toBe(false);

      const changed = yield* shares.setRole(share.id, "commenter", OWNER);

      expect(changed).toMatchObject({ role: "commenter", grant: ["read", "comment"] });
      // What was let through on the old role is over by the time the owner has their answer.
      expect(session.isClosed).toBe(true);
      expect(yield* shares.every).toEqual([changed]);

      // The device is still theirs: it comes back, as a Commenter.
      expect(serve(shares).isClosed).toBe(false);

      const [listing] = yield* shares.list(null);

      expect(listing?.log.filter(ShareLogEntry.guards.Granted)).toMatchObject([
        { shareId: share.id, actor: OWNER, role: "commenter", grant: ["read", "comment"] },
      ]);

      yield* shares.revoke(share.id, OWNER);
      expect(yield* refusalOf(shares.setRole(share.id, "contributor", OWNER))).toBe("ended");
      expect(yield* refusalOf(shares.setRole(ShareId.make("gone"), "commenter", OWNER))).toBe(
        "share"
      );
    })
  );

  const [kept] = await onHost(
    root,
    server,
    Effect.flatMap(Shares, (shares) => shares.list(null))
  );

  expect(kept?.share.role).toBe("commenter");
});

test("an expired Share keeps its role", async () => {
  const clock = frozenClock();
  const server = await issuer(clock.now);

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const soon = new Date(clock.now() + 150).toISOString();
      const share = yield* shares.create(invite(server, { expiresAt: soon }), OWNER);
      clock.advance(150);

      expect(yield* refusalOf(shares.setRole(share.id, "commenter", OWNER))).toBe("ended");
    })
  );
});

test("a Host whose Shares have all ended asks no issuer anything", async () => {
  const { asked, server } = recorded(await issuer());
  const root = tempDir("pl-shares-");

  await onHost(
    root,
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const share = yield* shares.create(invite(server), OWNER);
      yield* shares.revoke(share.id, OWNER);
      // Its end is told to the issuer, so the next start has nothing left to say.
      yield* until(() => server.revoked(INVITE), "the capability to be ended");
    })
  );

  asked.length = 0;

  // The Daemon starts again with only the revoked Share in its store.
  await onHost(root, server, pollsOfAnother(server));

  // Every request is the new Share's.
  expect(asked.filter((path) => !path.includes("other-invite"))).toEqual([]);
});

test("a Share that expires ends its session, stops admitting its device and logs it; renewing admits it again", async () => {
  const clock = frozenClock();
  const server = await issuer(clock.now);
  const { listed: phone, serve } = withSession();

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const soon = new Date(clock.now() + 150).toISOString();
      const share = yield* shares.create(invite(server, { expiresAt: soon }), OWNER);
      server.list(INVITE, [phone]);
      yield* peersReach(1, "the device to be listed");
      const session = serve(shares);
      clock.advance(150);
      yield* peersReach(0, "the Share to expire");

      expect(session.isClosed).toBe(true);

      expect(yield* admits(phone)).toBe(false);
      expect((yield* shares.list(null))[0]?.log.at(-1)?._tag).toBe("Expired");

      const renewed: Share = yield* shares.renew(share.id, null, OWNER);

      expect(Date.parse(renewed.expiresAt)).toBeGreaterThan(clock.now() + 60_000);
      yield* peersReach(1, "the device to be listed again");
      expect(yield* admits(phone)).toBe(true);
    })
  );
});

test("a Share whose expiry passes while its Host is taking in a new device list still ends its session and unlists its device", async () => {
  const clock = frozenClock();
  const server = await issuer(clock.now);
  const { listed: phone, serve } = withSession();

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const soon = new Date(clock.now() + 150).toISOString();
      yield* shares.create(invite(server, { expiresAt: soon }), OWNER);
      const opened = Promise.withResolvers<DeviceSession>();

      // The peers change halfway through the Host's settle: after it looked for expired Shares.
      const stop = shares.guests.watch(() => {
        stop();
        opened.resolve(serve(shares));
        clock.advance(150);
      });

      server.list(INVITE, [phone]);
      const session = yield* Effect.promise(() => opened.promise).pipe(within("the device"));
      yield* ends(session, "the expired Share's session to end");
      yield* peersReach(0, "the expired Share's device to be unlisted");

      expect((yield* shares.list(null))[0]?.log.at(-1)?._tag).toBe("Expired");
    })
  );
});

test("a Share is refused for a wrong capability, an unreachable or insecure issuer, a bad expiry and a Worker", async () => {
  const server = await issuer();

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;

      const create = (fields: Partial<CreateInput>) =>
        refusalOf(shares.create(invite(server, fields), OWNER));

      expect(yield* create({ hostCapability: Redacted.make("wrong") })).toBe("invite");
      expect(yield* create({ issuer: "http://accounts.example" })).toBe("issuer-unreachable");
      expect(yield* create({ expiresAt: "2020-01-01T00:00:00.000Z" })).toBe("expiry");
      expect(
        yield* create({
          target: ShareTarget.cases.Session.make({ sessionId: SessionId.make("worker") }),
        })
      ).toBe("worker");
      expect(
        yield* create({
          target: ShareTarget.cases.Session.make({ sessionId: SessionId.make("navigated-lead") }),
        })
      ).toBe("navigated");
      expect(
        yield* create({
          target: ShareTarget.cases.Session.make({ sessionId: SessionId.make("gone") }),
        })
      ).toBe("session");
      expect(
        yield* create({
          target: ShareTarget.cases.Constellation.make({
            constellationId: ConstellationId.make("c9"),
          }),
        })
      ).toBe("constellation");

      server.down = true;
      expect(yield* create({})).toBe("issuer-unreachable");
      expect(yield* shares.list(null)).toEqual([]);
    })
  );
});

test("a device's own newer statement is taken only for that device and person", async () => {
  const clock = frozenClock();
  const server = await issuer(clock.now);
  const start = clock.now();
  const phone = device({ ttlS: 30 });

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const share = yield* shares.create(invite(server), OWNER);
      server.list(INVITE, [phone]);

      const teammate = {
        issuer: server.issuer,
        personId: PERSON,
        noiseKey: phone.noiseKey,
        relayAddress: Schema.decodeSync(RelayAddress)(phone.relayAddress),
      };

      yield* waitForListing(share.id, teammate);

      const present = (personId: string, noiseKey: string, options?: StatementOptions) =>
        Effect.flatMap(
          Effect.promise(() => server.statement(personId, noiseKey, options)),
          (statement) => shares.present(teammate, Redacted.make(statement))
        );

      expect(Date.parse((yield* shares.standing(teammate)).expiresAt)).toBe(start + 30_000);

      clock.advance(1_000);
      const refreshed = yield* present(PERSON, phone.noiseKey, { ttlS: 120 });

      expect(Date.parse(refreshed.expiresAt)).toBe(start + 121_000);
      expect(yield* refusalOf(present(PERSON, key()))).toBe("device");
      expect(yield* refusalOf(present("p2", phone.noiseKey))).toBe("person");
      expect(yield* refusalOf(present(PERSON, phone.noiseKey, { forged: true }))).toBe("signature");
    })
  );
}, 60_000);

test("a session ends when its device's statement lapses or the issuer no longer lists it", async () => {
  const clock = frozenClock();
  const server = await issuer(clock.now);
  const lapsing = withSession();
  const leaving = withSession();

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      yield* shares.create(invite(server), OWNER);
      server.list(INVITE, [{ ...lapsing.listed, statement: { ttlS: 1 } }, leaving.listed]);
      yield* peersReach(2, "both devices to be listed");
      const lapsed = lapsing.serve(shares);
      const left = leaving.serve(shares);

      // The issuer stops listing the second device 10 ms before the first one's statement lapses.
      clock.advance(990);
      server.list(INVITE, [{ ...lapsing.listed, statement: { ttlS: 1 } }]);
      yield* ends(left, "the unlisted device's session to end");

      expect(lapsed.isClosed).toBe(false);
      clock.advance(10);
      yield* ends(lapsed, "the lapsed statement's session to end");

      expect(shares.guests.peers()).toEqual([]);
    })
  );
});

test("a device one Share stops listing loses that Share and its open session, and keeps the other", async () => {
  const server = await issuer();
  const other = InviteId.make("inv_2");
  server.invite(other, CAPABILITY);
  const phone = withSession();

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      const first = yield* shares.create(invite(server), OWNER);
      const second = yield* shares.create(invite(server, { inviteId: other }), OWNER);

      const teammate = {
        issuer: server.issuer,
        personId: PERSON,
        noiseKey: phone.listed.noiseKey,
        relayAddress: Schema.decodeSync(RelayAddress)(phone.listed.relayAddress),
      };

      const mine = () => shares.sharesOf(teammate).map((share) => share.id);

      server.list(INVITE, [phone.listed]);
      server.list(other, [phone.listed]);
      yield* until(() => mine().length === 2, "both Shares to list the device");
      const open = phone.serve(shares);

      // The first Share's Invite no longer lists the phone; the second still does.
      server.list(INVITE, []);
      yield* ends(open, "the session that held the first Share to end");

      expect(mine()).toEqual([second.id]);
      expect(mine()).not.toContain(first.id);
      expect(yield* admits(phone.listed)).toBe(true);
      expect(phone.serve(shares).isClosed).toBe(false);
    })
  );
});

test("a Share lives at most 30 days, when it is created and each time it is renewed", async () => {
  const clock = frozenClock();
  const server = await issuer(clock.now);
  const dayMs = 24 * 3_600_000;
  const limitAt = (extraMs = 0) => new Date(clock.now() + 30 * dayMs + extraMs).toISOString();

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;

      expect(
        yield* refusalOf(shares.create(invite(server, { expiresAt: limitAt(1) }), OWNER))
      ).toBe("expiry");
      const createdAtLimit = limitAt();
      const share = yield* shares.create(invite(server, { expiresAt: createdAtLimit }), OWNER);
      expect(share.expiresAt).toBe(createdAtLimit);

      clock.advance(dayMs);
      expect(yield* refusalOf(shares.renew(share.id, limitAt(1), OWNER))).toBe("expiry");
      const renewedAtLimit = limitAt();
      const renewed = yield* shares.renew(share.id, renewedAtLimit, OWNER);

      expect(renewed.expiresAt).toBe(renewedAtLimit);
      expect((yield* shares.list(null))[0]?.share.expiresAt).toBe(renewedAtLimit);
    })
  );
});
