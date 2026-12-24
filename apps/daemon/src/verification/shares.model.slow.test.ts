/**
 * The real `Shares` service on its SQLite store against `packages/spec/shares.qnt` (ENG-951):
 * random creates, renewals, role changes, revokes, ticks, listings, connections, statements and
 * restarts, with a fake Account Server. After each step admission, the gate's answers, the open connections and
 * the share log must agree with the reference in `shares.reference.testing.ts`.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  ConstellationId,
  type NotFound,
  type NotGranted,
  type NotShared,
  PersonId,
  InviteId,
  SessionId,
  type ShareId,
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
import { Context, Effect, Exit, Layer, Predicate, Redacted, Schema, Scope } from "effect";
import fc from "fast-check";
import { DeviceSession } from "../linkedDevices/session.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { HostSecrets } from "../secrets/index.ts";
import { TeammateConnections } from "../shares/connection.ts";
import { decideTeammate } from "../shares/gate.ts";
import {
  type FakeIssuer,
  startFakeIssuer,
  type StatementOptions,
} from "../shares/issuer.testing.ts";
import { sharesLayer } from "../shares/live.ts";
import { Shares } from "../shares/service.ts";
import { ShareStore } from "../shares/store.ts";
import { pbtAssert, pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";
import { settlesInProperty } from "./propertyWait.testing.ts";
import * as reference from "./shares.reference.testing.ts";
import type { Listing, Need, Target } from "./shares.reference.testing.ts";

const runs = pbtRuns(200);

const { MINUTE } = reference;

const OWNER = Actor.cases.Client.make({});

const SHARES = [0, 1, 2];

const PEOPLE = [0, 1];

const SESSIONS = [0, 1, reference.WORKER];

const NEEDS: ReadonlyArray<Need> = ["read", "comment", "approve", "turn", "start", "contributor"];

const TARGETS: ReadonlyArray<Target> = ["session0", "session1", "session2", "constellation"];

const CONSTELLATION = ConstellationId.make("c1");

const HOST_ID = "host-model";

const CAPABILITY = "cap_model";

const host = generateStaticKeyPair();

/** Each person's one device. */
const devices = PEOPLE.map((person) => {
  const noise = generateStaticKeyPair();

  return {
    personId: PersonId.make(`p${person}`),
    noise,
    noiseKey: toBase64Url(noise.publicKey),
    relayAddress: Schema.decodeSync(RelayAddress)(
      Buffer.alloc(16, person + 1).toString("base64url")
    ),
  };
});

const deviceOf = (person: number) => devices[person]!;

const sessionIdOf = (session: number) => SessionId.make(`s${session}`);

const inviteOf = (id: number) => InviteId.make(`inv_${id}`);

const targetOf = (target: Target): ShareTarget =>
  target === "constellation"
    ? ShareTarget.cases.Constellation.make({ constellationId: CONSTELLATION })
    : ShareTarget.cases.Session.make({ sessionId: sessionIdOf(TARGETS.indexOf(target)) });

const touchOf = (session: number) => ({
  sessionId: sessionIdOf(session),
  constellationId: session === 0 ? null : CONSTELLATION,
});

/** One request of the Teammate allowlist for each need. */
const REQUESTS: Record<Need, readonly [rpc: string, command: string | null]> = {
  read: ["subscribeSession", null],
  comment: ["dispatch", "AddComment"],
  approve: ["dispatch", "RespondToApproval"],
  turn: ["dispatch", "SendTurn"],
  start: ["constellation.dispatch", null],
  contributor: ["dispatch", "SetModel"],
};

const slot = fc.constantFrom(...SHARES);

const person = fc.constantFrom(...PEOPLE);

const lifetime = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.constantFrom(10 * MINUTE, 20 * MINUTE, 40 * MINUTE, null, reference.MAX_LIFETIME),
  },
  { weight: 1, arbitrary: fc.constantFrom(0, reference.MAX_LIFETIME + 1) }
);

/** Mostly the few minutes a statement or a short Share lives; sometimes past any Share's end. */
const elapsed = fc.oneof(
  { weight: 12, arbitrary: fc.constantFrom(5 * MINUTE, 10 * MINUTE, 15 * MINUTE) },
  {
    weight: 1,
    arbitrary: fc.constantFrom(reference.DEFAULT_LIFETIME, reference.MAX_LIFETIME),
  }
);

const listing: fc.Arbitrary<Listing> = fc.record({
  vouch: fc.constantFrom(
    "vouched",
    "vouched",
    "vouched",
    "vouched",
    "forged",
    "stranger",
    "unlisted"
  ),
  // The last outlives a statement's 15 minutes, which the Host cuts short.
  ttl: fc.constantFrom(5 * MINUTE, 15 * MINUTE, 60 * MINUTE),
});

const step = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      action: fc.constant("create" as const),
      id: slot,
      person,
      target: fc.constantFrom(...TARGETS),
      role: fc.constantFrom("contributor" as const, "commenter" as const),
      lifetime,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ action: fc.constant("renew" as const), id: slot, lifetime }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      action: fc.constant("role" as const),
      id: slot,
      role: fc.constantFrom("contributor" as const, "commenter" as const),
    }),
  },
  { weight: 1, arbitrary: fc.record({ action: fc.constant("revoke" as const), id: slot }) },
  { weight: 3, arbitrary: fc.record({ action: fc.constant("tick" as const), elapsed }) },
  {
    weight: 5,
    arbitrary: fc.record({
      action: fc.constant("list" as const),
      id: slot,
      said: listing,
      /** Time that passes inside the Host's settle, as it tells its peers' listeners. */
      during: fc.option(elapsed, { freq: 3 }),
    }),
  },
  { weight: 4, arbitrary: fc.record({ action: fc.constant("connect" as const), person }) },
  {
    weight: 4,
    arbitrary: fc.record({ action: fc.constant("refresh" as const), person, said: listing }),
  },
  { weight: 1, arbitrary: fc.record({ action: fc.constant("restart" as const), elapsed }) }
);

type Step = typeof step extends fc.Arbitrary<infer A> ? A : never;

/** One person with two Shares, listed by one or both, and connected: what most rules are about. */
const opening = fc
  .record({
    person,
    both: fc.boolean(),
    ttl: fc.constantFrom(5 * MINUTE, 15 * MINUTE),
    second: fc.constantFrom(null, 5 * MINUTE, 10 * MINUTE),
  })
  .map(({ person: who, both, ttl, second }): ReadonlyArray<Step> => {
    const create = (id: number, target: Target, ends: number | null) =>
      ({ action: "create", id, person: who, target, role: "contributor", lifetime: ends }) as const;

    const list = (id: number) =>
      ({ action: "list", id, said: { vouch: "vouched", ttl }, during: null }) as const;

    return [
      create(0, "session0", null),
      create(1, "constellation", second),
      list(0),
      ...(both ? [list(1)] : []),
      { action: "connect", person: who },
    ];
  });

/** Half the runs start from nothing. */
const steps = fc
  .tuple(fc.option(opening, { freq: 2 }), fc.array(step, { minLength: 10, maxLength: 35 }))
  .map(([before, after]) => [...(before ?? []), ...after]);

/** The Host's clock and its one timer, which fires only when time is made to pass. */
const virtualClock = () => {
  // A whole second, so a statement's `exp` lands exactly.
  let at = Date.UTC(2026, 0, 1);
  let timer: { readonly due: number; readonly run: () => void } | null = null;

  return {
    now: () => at,
    armed: () => timer !== null,
    advance: (ms: number) => {
      at += ms;
    },
    startTimer: (run: () => void, ms: number) => {
      const started = { due: at + ms, run };
      timer = started;

      return () => {
        if (timer === started) timer = null;
      };
    },
    /** The Host's timer runs a millisecond after its deadline, so that one counts as due. */
    fire: () => {
      let fired = 0;

      while (timer !== null && timer.due - 1 <= at) {
        if (++fired > 10) throw new Error("the Host's timer spins without time passing");
        const { run } = timer;
        timer = null;
        run();
      }
    },
  };
};

/** `server`, with the ETag of the poll each Invite is holding now. */
const watched = (server: FakeIssuer) => {
  const held = new Map<string, { readonly etag: string | null; readonly signal: AbortSignal }>();

  const fetch: FakeIssuer["fetch"] = (url, init) => {
    const answer = server.fetch(url, init);
    const { pathname, searchParams } = new URL(url);
    const signal = init?.signal;

    // Creating a Share asks once without waiting: that is no poll.
    if (!signal || Number(searchParams.get("wait") ?? "0") === 0) return answer;
    const invite = decodeURIComponent(pathname.split("/")[3] ?? "");
    const poll = { etag: new Headers(init.headers).get("if-none-match"), signal };
    held.set(invite, poll);

    return answer.finally(() => {
      if (held.get(invite) === poll) held.delete(invite);
    });
  };

  return {
    fetch,
    /** The ETag a running poll of the Invite holds; null when none runs or it holds none. */
    holding: (invite: string) => {
      const poll = held.get(invite);

      return poll === undefined || poll.signal.aborted ? null : poll.etag;
    },
  };
};

const statementOf = ({ vouch, ttl }: Listing): StatementOptions => {
  const honest = { ttlS: ttl / 1000, forged: vouch === "forged" };

  return vouch === "stranger" ? { ...honest, sub: "p-stranger" } : honest;
};

const outcome = <A>(
  effect: Effect.Effect<A, NotFound | ShareRefused | StatementRejected>
): Promise<string> =>
  Effect.runPromise(
    effect.pipe(
      Effect.as("ok"),
      Effect.catchTag("NotFound", (error) => Effect.succeed(error.what)),
      Effect.catch((error) => Effect.succeed(error.reason))
    )
  );

const gateAnswer = (refusal: NotShared | NotGranted | null) => {
  if (refusal === null) return "Allowed";

  return Predicate.isTagged(refusal, "NotGranted") ? `NotGranted ${refusal.needed}` : "NotShared";
};

const TARGETS_OF_HOST: Parameters<Shares["Service"]["bindTargets"]>[0] = {
  session: (id) => {
    const session = SESSIONS.find((known) => sessionIdOf(known) === id);

    return Effect.succeed(
      session === undefined
        ? null
        : { touch: touchOf(session), cwd: "/repo", worker: session === reference.WORKER }
    );
  },
  hasConstellation: (id) => Effect.succeed(id === CONSTELLATION),
  turn: () => Effect.succeed(null),
};

/** A Host with the real service, and the Account Server and clock it runs against. */
const startHost = async () => {
  const clock = virtualClock();
  const server = await startFakeIssuer({ now: clock.now });
  const { fetch, holding } = watched(server);
  const versions = new Map(SHARES.map((id) => [id, 0]));
  SHARES.forEach((id) => server.invite(inviteOf(id), CAPABILITY));

  const layer = sharesLayer({
    fetch,
    now: clock.now,
    startTimer: clock.startTimer,
    timing: { waitS: 60, pauseMs: 0, retryMs: 1 },
    skewMs: 0,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        ShareStore.layer(join(tempDir("pl-shares-model-"), "shares.sqlite")),
        HostSecrets.memory(),
        Layer.succeed(TeammateConnections)({ serve: () => Effect.void })
      )
    )
  );

  const boot = async () => {
    const scope = await Effect.runPromise(Scope.make());
    const context = await Effect.runPromise(Layer.buildWithScope(layer, scope));
    const shares = Context.get(context, Shares);
    shares.bindTargets(TARGETS_OF_HOST);

    return { shares, stop: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
  };

  let running = await boot();
  const ids = new Map<number, ShareId>();
  const sessions = new Map<number, DeviceSession>();

  const teammate = (who: number) => {
    const { personId, noiseKey, relayAddress } = deviceOf(who);

    return { issuer: server.issuer, personId, noiseKey, relayAddress };
  };

  const admit = (who: number) =>
    running.shares.guests.admit(
      deviceOf(who).relayAddress,
      deviceOf(who).noiseKey,
      new Uint8Array()
    );

  const connect = (who: number) => {
    const guest = admit(who);

    if (guest === null) return false;

    const { session } = acceptHandshake(
      host,
      new RelayInitiator(deviceOf(who).noise, host.publicKey).init,
      () => true
    );

    const { guests } = running.shares;

    const served = new DeviceSession(deviceOf(who).relayAddress, session, {
      send: () => Promise.resolve(),
      ended: guests.ended,
    });

    sessions.get(who)?.end();
    sessions.set(who, served);
    guests.serve(served, guest);

    return true;
  };

  /** Whom each Share is for: the issuer lists that person's device. */
  const people = new Map<number, number>();

  /** Every live Share's poll holds the Invite's newest list, so the Host has applied it. */
  const polled = (live: ReadonlyArray<number>) =>
    settlesInProperty(
      async () => live.every((id) => holding(inviteOf(id)) === `"v${versions.get(id)}"`),
      () => `the polls of Shares ${live.join(", ")}`,
      1
    );

  const list = (id: number, said: Listing) => {
    versions.set(id, (versions.get(id) ?? 0) + 1);
    const who = people.get(id) ?? 0;
    const { personId, noiseKey, relayAddress } = deviceOf(who);

    server.list(
      inviteOf(id),
      said.vouch === "unlisted"
        ? []
        : [{ personId, noiseKey, relayAddress, statement: statementOf(said) }]
    );
  };

  return {
    clock,
    server,
    ids,
    people,
    polled,
    list,
    connect,
    shares: () => running.shares,
    teammate,
    polling: () => SHARES.filter((id) => holding(inviteOf(id)) !== null),
    restart: async (ms: number) => {
      sessions.forEach((session) => session.end());
      await running.stop();
      clock.advance(ms);
      running = await boot();
    },
    stop: async () => {
      await running.stop();
      server.stop();
    },
    snapshot: async () => {
      const { shares } = running;
      const listings = await Effect.runPromise(shares.list(null));

      return {
        admitted: PEOPLE.map((who) => admit(who) !== null),
        connected: PEOPLE.map((who) => sessions.get(who)?.isClosed === false),
        peers: shares.guests.peers().toSorted(),
        listing: PEOPLE.map((who) => shares.sharesOf(teammate(who)).map((share) => share.id)),
        vouchedUntil: await Promise.all(
          PEOPLE.map((who) =>
            Effect.runPromise(
              shares.standing(teammate(who)).pipe(
                Effect.map((standing) => Date.parse(standing.expiresAt)),
                Effect.catch(() => Effect.succeed(null))
              )
            )
          )
        ),
        gate: PEOPLE.map((who) =>
          SESSIONS.map((session) =>
            NEEDS.map((need) => {
              const [rpc, command] = REQUESTS[need];

              return gateAnswer(
                decideTeammate({
                  shares: shares.sharesOf(teammate(who)),
                  now: clock.now(),
                  rpc,
                  subject: {
                    command,
                    sessionId: sessionIdOf(session),
                    constellationId: null,
                    cwd: null,
                    turnIds: [],
                    placements: [],
                    review: null,
                  },
                  touch: touchOf(session),
                  sessionCwd: "/repo",
                  diffTurns: null,
                  mayAct: true,
                  hostId: HOST_ID,
                })
              );
            })
          )
        ),
        logs: SHARES.map(
          (id) =>
            listings
              .find((found) => found.share.id === ids.get(id))
              ?.log.map((entry) => entry._tag) ?? []
        ),
        timer: clock.armed(),
      };
    },
  };
};

type Host = Awaited<ReturnType<typeof startHost>>;

const expected = (m: reference.Model, ids: ReadonlyMap<number, ShareId>) => {
  const listed = PEOPLE.map((who) => reference.listing(m, who));

  return {
    admitted: listed.map((through) => through.length > 0),
    connected: PEOPLE.map((who) => m.connections.has(who)),
    peers: PEOPLE.flatMap((who) =>
      listed[who]?.length ? [deviceOf(who).relayAddress] : []
    ).toSorted(),
    listing: listed.map((through) => through.flatMap((id) => ids.get(id) ?? [])),
    vouchedUntil: PEOPLE.map((who) => reference.vouchedUntil(m, who)),
    gate: PEOPLE.map((who) =>
      SESSIONS.map((session) => NEEDS.map((need) => reference.decide(m, who, session, need)))
    ),
    logs: SHARES.map((id) => m.shares.get(id)?.log ?? []),
    // With no live Share nothing runs.
    timer: reference.liveShares(m).length > 0,
  };
};

const expiryAt = (now: number, ms: number | null) =>
  ms === null ? null : new Date(now + ms).toISOString();

const applyCreate = async (
  hosted: Host,
  m: reference.Model,
  next: Extract<Step, { action: "create" }>
) => {
  // The spec's `createShare` is not enabled for a Share that exists.
  if (m.shares.has(next.id)) return;
  hosted.people.set(next.id, next.person);

  const result = await Effect.runPromise(
    hosted
      .shares()
      .create(
        {
          target: targetOf(next.target),
          personId: deviceOf(next.person).personId,
          inviteeLogin: "octocat",
          role: next.role,
          expiresAt: expiryAt(m.now, next.lifetime),
          issuer: hosted.server.issuer,
          inviteId: inviteOf(next.id),
          hostCapability: Redacted.make(CAPABILITY),
        },
        OWNER
      )
      .pipe(
        Effect.map((share) => {
          hosted.ids.set(next.id, share.id);

          return "ok";
        }),
        Effect.catchTag("NotFound", (error) => Effect.succeed(error.what)),
        Effect.catch((error) => Effect.succeed(error.reason))
      )
  );

  expect(result).toBe(reference.createShare(m, next.id, next));
};

const applyList = async (
  hosted: Host,
  m: reference.Model,
  { id, said, during }: Extract<Step, { action: "list" }>
) => {
  // An Invite nobody has a Share for yet lists no one: its person is not known.
  if (!m.shares.has(id)) return;
  let left = during ?? 0;

  const pass = () => {
    hosted.clock.advance(left);
    left = 0;
  };

  const stop = hosted.shares().guests.watch(pass);
  hosted.list(id, said);
  await hosted.polled(reference.liveShares(m));
  stop();
  // A list that changed no peers passed no time.
  pass();
  hosted.clock.fire();
  reference.list(m, id, said);
  reference.tick(m, during ?? 0);
};

const applyRefresh = async (
  hosted: Host,
  m: reference.Model,
  { person: who, said }: Extract<Step, { action: "refresh" }>
) => {
  // The spec's `refresh` is a connected person's; one that names no device says nothing.
  if (!m.connections.has(who) || said.vouch === "unlisted") return;
  const { personId, noiseKey } = deviceOf(who);
  const statement = await hosted.server.statement(personId, noiseKey, statementOf(said));

  const result = await outcome(
    hosted.shares().present(hosted.teammate(who), Redacted.make(statement))
  );

  expect(result).toBe(reference.refresh(m, who, said));
};

const apply = async (hosted: Host, m: reference.Model, next: Step) => {
  if (next.action === "create") return applyCreate(hosted, m, next);

  if (next.action === "list") return applyList(hosted, m, next);

  if (next.action === "refresh") return applyRefresh(hosted, m, next);

  if (next.action === "renew") {
    const id = hosted.ids.get(next.id);

    if (id === undefined) return;
    const renewed = hosted.shares().renew(id, expiryAt(m.now, next.lifetime), OWNER);

    expect(await outcome(renewed)).toBe(reference.renewShare(m, next.id, next.lifetime));
  } else if (next.action === "role") {
    const id = hosted.ids.get(next.id);

    if (id === undefined) return;

    expect(await outcome(hosted.shares().setRole(id, next.role, OWNER))).toBe(
      reference.setRole(m, next.id, next.role)
    );
  } else if (next.action === "revoke") {
    const id = hosted.ids.get(next.id);

    if (id === undefined) return;

    expect(await outcome(hosted.shares().revoke(id, OWNER))).toBe(
      reference.revokeShare(m, next.id)
    );
  } else if (next.action === "connect") {
    expect(hosted.connect(next.person)).toBe(reference.connect(m, next.person));
  } else if (next.action === "tick") {
    hosted.clock.advance(next.elapsed);
    hosted.clock.fire();
    reference.tick(m, next.elapsed);
  } else {
    await hosted.restart(next.elapsed);
    reference.restart(m, next.elapsed);
  }
};

const exercise = async (taken: ReadonlyArray<Step>) => {
  const hosted = await startHost();
  const model = reference.emptyModel(hosted.clock.now());

  try {
    for (const [at, next] of taken.entries()) {
      await apply(hosted, model, next);
      await hosted.polled(reference.liveShares(model));

      expect({ at, polling: hosted.polling(), ...(await hosted.snapshot()) }).toEqual({
        at,
        polling: reference.liveShares(model).toSorted((a, b) => a - b),
        ...expected(model, hosted.ids),
      });
    }
  } finally {
    await hosted.stop();
  }
};

test(
  "the Share service's admission, connections and share log agree with the Shares spec",
  async () => {
    await pbtAssert(import.meta.path, fc.asyncProperty(steps, exercise), {
      numRuns: runs,
      ...pbtSeed(),
    });
  },
  pbtTimeout(runs, 500)
);
