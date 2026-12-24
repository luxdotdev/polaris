/**
 * Shares on this Host (CONTEXT.md: Sharing; ADR 0112): the owner creates, renews, revokes and
 * lists them, and changes their role; while one is live its person's devices are relay peers,
 * admitted by a statement from the Share's pinned issuer. A role change or revoking ends the person's sessions at once; an expiry or a
 * lapsed statement ends them when it comes. With no live Share nothing runs: no poll, no timer.
 */
import {
  decodeTeammateInit,
  isShareLive,
  NotFound,
  Share,
  SHARE_ROLE_GRANTS,
  shareExpiry,
  ShareId,
  ShareListing,
  ShareLogEntry,
  SharePerson,
  ShareRefused,
  ShareTarget,
  StatementRejected,
} from "@polaris/protocol";
import { Effect, Layer, Option, Predicate, Redacted } from "effect";
import type { DeviceSession } from "../linkedDevices/session.ts";
import { HostSecrets } from "../secrets/index.ts";
import { TeammateConnections, type TeammateDevice } from "./connection.ts";
import { cleanDeviceName } from "./deviceName.ts";
import { deviceTable, POLL_TIMING } from "./devices.ts";
import { DevicesAnswer, fetchDevices, revokeCapability } from "./issuer.ts";
import { presenceFeed, sharePresence } from "./presence.ts";
import { NO_TARGETS, Shares, type SharesOptions, teammateActor } from "./service.ts";
import { isIssuerUrl, statementVerifier, type VerifiedStatement } from "./statement.ts";
import { type ShareStoreError, ShareStore, type StoredShare } from "./store.ts";

/** Timers longer than this fire at once in Bun and Node; a longer wait is taken in steps. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const startTimeout = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms);

  return () => clearTimeout(timer);
};

const refused = (reason: ShareRefused["reason"]) => new ShareRefused({ reason });

const rejected = (reason: StatementRejected["reason"]) => new StatementRejected({ reason });

/** The issuer of a connection whose device key has several persons and named none of them. */
const UNNAMED = { issuer: "" } as const;

const named = (device: TeammateDevice) => device.issuer !== UNNAMED.issuer;

const sameIdentity = (a: TeammateDevice) => (b: TeammateDevice) =>
  a.issuer === b.issuer && a.personId === b.personId;

/** A guest's session slot on the Relay route: the device key and who it connected as. */
const guestIdOf = (device: TeammateDevice) =>
  `${device.noiseKey} ${device.personId} ${device.issuer}`;

/** The device key a guest ID starts with (base64url, so it holds no space). */
const noiseKeyOf = (guestId: string) => guestId.slice(0, Math.max(0, guestId.indexOf(" ")));

const sameTarget = (a: ShareTarget, b: ShareTarget) =>
  ShareTarget.match(a, {
    Session: ({ sessionId }) => Predicate.isTagged(b, "Session") && b.sessionId === sessionId,
    Constellation: ({ constellationId }) =>
      Predicate.isTagged(b, "Constellation") && b.constellationId === constellationId,
  });

const withShare = (share: Share, change: Partial<typeof Share.Type>) =>
  new Share({
    id: share.id,
    target: share.target,
    issuer: share.issuer,
    person: share.person,
    role: share.role,
    grant: share.grant,
    createdAt: share.createdAt,
    expiresAt: share.expiresAt,
    revokedAt: share.revokedAt,
    ...change,
  });

const makeShares = Effect.fn("makeShares")(function* (options: SharesOptions) {
  const store = yield* ShareStore;
  const secrets = yield* HostSecrets;
  const connections = yield* TeammateConnections;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const now = options.now ?? Date.now;
  const request = options.fetch ?? fetch;
  const startTimer = options.startTimer ?? startTimeout;
  const verifier = statementVerifier({ fetch: options.fetch, now, skewMs: options.skewMs });
  const stamp = () => new Date(now()).toISOString();

  const shares = new Map<ShareId, StoredShare>(
    (yield* Effect.orDie(store.all)).map((stored) => [stored.share.id, stored])
  );

  const capabilities = new Map<ShareId, string>();

  /** Each open session with the Shares that listed its device when last checked. */
  const sessions = new Map<
    DeviceSession,
    { device: TeammateDevice; shares: ReadonlySet<ShareId> }
  >();

  const peerListeners = new Set<() => void>();
  const presence = sharePresence();
  let targets = NO_TARGETS;
  let cancelTimer: (() => void) | null = null;
  let listed = "";

  const log = (message: string) => runFork(Effect.logWarning(`shares: ${message}`));

  const persist = (write: Effect.Effect<unknown, ShareStoreError>) =>
    runFork(
      Effect.catch(write, (error) => Effect.logError(`shares: ${error.message}`)).pipe(
        Effect.asVoid
      )
    );

  // Secret keys are lowercase, digits and dashes: a Share id's "_" becomes "-".
  const capabilityKey = (id: ShareId) =>
    `shares/${id.toLowerCase().replaceAll("_", "-")}/capability`;

  const capabilityOf = (id: ShareId) =>
    Effect.runPromise(
      Effect.suspend(() => {
        const held = capabilities.get(id);

        if (held !== undefined) return Effect.succeed<string | null>(held);

        return secrets.get(capabilityKey(id)).pipe(
          Effect.map((found) => Option.getOrNull(Option.map(found, Redacted.value))),
          Effect.tap((found) =>
            Effect.sync(() => {
              if (found !== null) capabilities.set(id, found);
            })
          ),
          Effect.catch(() => Effect.succeed(null))
        );
      })
    );

  const live = () => [...shares.values()].filter(({ share }) => isShareLive(share, now()));

  const ofPerson = (share: Share) => (device: TeammateDevice) =>
    device.issuer === share.issuer && device.personId === share.person.id;

  /** The person's live Shares that list this device: another device's Share is not its own. */
  const sharesOf = (device: TeammateDevice) => {
    const listing = new Set(table.sharesOf(device));

    return live()
      .map(({ share }) => share)
      .filter((share) => listing.has(share.id) && ofPerson(share)(device));
  };

  const listingOf = (device: TeammateDevice) => new Set(sharesOf(device).map((share) => share.id));

  const endSessions = (matches: (device: TeammateDevice) => boolean) => {
    for (const [session, { device }] of sessions) if (matches(device)) session.end();
  };

  /** The issuer's verified word names the person: the first is the Invite's acceptance. */
  const accepted = (id: ShareId, statement: VerifiedStatement) => {
    const stored = shares.get(id);

    if (stored === undefined) return;
    const { person } = stored.share;

    const unchanged =
      stored.accepted &&
      person.login === statement.login &&
      person.name === statement.name &&
      person.avatarUrl === statement.avatarUrl &&
      person.commitEmail === statement.commitEmail;

    if (unchanged) return;

    const share = withShare(stored.share, {
      person: new SharePerson({
        id: person.id,
        login: statement.login,
        name: statement.name,
        avatarUrl: statement.avatarUrl,
        commitEmail: statement.commitEmail,
      }),
    });

    const next = { ...stored, share, accepted: true };
    shares.set(id, next);
    persist(
      store.update(
        next,
        stored.accepted
          ? null
          : ShareLogEntry.cases.Accepted.make({
              shareId: id,
              at: stamp(),
              actor: teammateActor(share),
            })
      )
    );
  };

  const table = deviceTable({
    fetch: request,
    verifier,
    now,
    timing: { ...POLL_TIMING, ...options.timing },
    capabilityOf,
    onStatement: accepted,
    onRefused: (shareId, deviceKey, reason) =>
      persist(
        store.refuseDevice(
          ShareLogEntry.cases.DeviceRefused.make({
            shareId,
            at: stamp(),
            actor: null,
            deviceKey,
            reason,
          })
        )
      ),
    onChange: () => settle(),
    log,
  });

  const expire = () => {
    for (const stored of shares.values()) {
      const { share } = stored;
      const due = share.revokedAt === null && Date.parse(share.expiresAt) <= now();

      if (!due || stored.expiredLogged) continue;
      const next = { ...stored, expiredLogged: true };
      shares.set(share.id, next);
      persist(
        store.update(
          next,
          ShareLogEntry.cases.Expired.make({ shareId: share.id, at: stamp(), actor: null })
        )
      );
      endSessions(ofPerson(share));
    }
  };

  /** Counts each expiry not logged yet, not only live Shares: one may pass while settle runs. */
  const arm = () => {
    cancelTimer?.();
    cancelTimer = null;

    const next = Math.min(
      table.nextLapse() ?? Number.POSITIVE_INFINITY,
      ...[...shares.values()].flatMap(({ share, expiredLogged }) =>
        share.revokedAt === null && !expiredLogged ? [Date.parse(share.expiresAt)] : []
      )
    );

    if (!Number.isFinite(next)) return;
    cancelTimer = startTimer(
      () => {
        cancelTimer = null;
        settle();
      },
      Math.min(MAX_TIMER_MS, Math.max(1, next - now() + 1))
    );
  };

  /**
   * A session outlives neither its statement nor any Share that listed its device: losing one
   * ends it, so every request and feed it had open through that Share closes with it.
   */
  const endOutlived = () => {
    for (const [session, held] of sessions) {
      const listing = listingOf(held.device);
      const lost = [...held.shares].some((id) => !listing.has(id));

      if (lost || !vouchedFor(held.device)) session.end();
      else held.shares = listing;
    }
  };

  /** Brings polls, devices, sessions, peers and the one timer in step with the Shares and the clock. */
  function settle(): void {
    expire();
    table.sync(live());
    table.prune();
    endOutlived();
    const peers = table.peers().join(",");

    if (peers !== listed) {
      listed = peers;
      peerListeners.forEach((listener) => listener());
    }

    arm();
  }

  /** The persons a device key at an address may connect as: each with a live Share listing it. */
  const identitiesOf = (source: TeammateDevice["relayAddress"], noiseKey: string) =>
    table.identities(source, noiseKey).filter((device) => sharesOf(device).length > 0);

  const vouchedFor = (device: TeammateDevice) =>
    table.identities(device.relayAddress, device.noiseKey).some(sameIdentity(device));

  /**
   * Who a handshake is admitted as. The init's claim must be one of the key's persons; a key
   * that names nobody is its only person, or nobody yet when it has several.
   */
  const admissible = (
    source: TeammateDevice["relayAddress"],
    noiseKey: string,
    payload: Uint8Array
  ): TeammateDevice | null => {
    const held = identitiesOf(source, noiseKey);
    const [first, ...others] = held;

    if (first === undefined) return null;

    return Option.match(decodeTeammateInit(payload), {
      onSome: (claim) =>
        held.find((d) => d.issuer === claim.issuer && d.personId === claim.personId) ?? null,
      onNone: () => (others.length === 0 ? first : { ...first, ...UNNAMED }),
    });
  };

  /** The device an admitted handshake's guest ID stands for, as it is listed now. */
  const guestOf = (source: TeammateDevice["relayAddress"], guestId: string) => {
    const held = table
      .identities(source, noiseKeyOf(guestId))
      .flatMap((device) => [device, { ...device, ...UNNAMED }]);

    return held.find((device) => guestIdOf(device) === guestId) ?? null;
  };

  const serve = (session: DeviceSession, guestId: string) => {
    const device = guestOf(session.peer, guestId);

    // The Share may have ended between the handshake and here.
    if (device === null || (named(device) && sharesOf(device).length === 0)) {
      session.end();

      return;
    }

    sessions.set(session, { device, shares: listingOf(device) });

    for (const shareId of table.sharesOf(device))
      persist(
        store.addDevice(
          shareId,
          device.noiseKey,
          ShareLogEntry.cases.DeviceAdded.make({
            shareId,
            at: stamp(),
            actor: null,
            deviceKey: device.noiseKey,
            deviceName: null,
          })
        )
      );
    runFork(connections.serve(session, device));
  };

  const standing = (device: TeammateDevice) =>
    Effect.suspend(() => {
      // A key with several persons that named none: no statement may choose one afterwards.
      if (!named(device)) return Effect.fail(rejected("person"));
      const mine = sharesOf(device);
      const expiresAt = table.expiryOf(device);

      if (mine.length === 0) return Effect.fail(rejected("no-share"));

      if (expiresAt === null) return Effect.fail(rejected("expired"));

      return Effect.succeed({ expiresAt: new Date(expiresAt).toISOString(), shares: mine });
    });

  const checkTarget = (target: ShareTarget): Effect.Effect<void, NotFound | ShareRefused> =>
    ShareTarget.match(target, {
      Session: ({ sessionId }) =>
        Effect.flatMap(
          targets.session(sessionId),
          (found): Effect.Effect<void, NotFound | ShareRefused> => {
            if (found === null)
              return Effect.fail(new NotFound({ what: "session", id: sessionId }));

            if (found.worker) return Effect.fail(refused("worker"));

            return found.navigated === true ? Effect.fail(refused("navigated")) : Effect.void;
          }
        ),
      Constellation: ({ constellationId }) =>
        Effect.flatMap(targets.hasConstellation(constellationId), (found) =>
          found
            ? Effect.void
            : Effect.fail(new NotFound({ what: "constellation", id: constellationId }))
        ),
    });

  const serialize = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.suspend(() => targets.publication?.serialize(effect) ?? effect);

  const checkMemory = (target: ShareTarget) => targets.publication?.check(target) ?? Effect.void;

  const shareForInvite = (input: { issuer: string; inviteId: StoredShare["inviteId"] }) =>
    live().find(
      ({ share, inviteId }) => share.issuer === input.issuer && inviteId === input.inviteId
    );

  const find = (id: ShareId) =>
    Effect.suspend(() => {
      const stored = shares.get(id);

      return stored === undefined
        ? Effect.fail(new NotFound({ what: "share", id }))
        : Effect.succeed(stored);
    });

  const write = (stored: StoredShare, entry: ShareLogEntry) =>
    Effect.orDie(store.update(stored, entry)).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          shares.set(stored.share.id, stored);
        })
      )
    );

  /** The issuer forgets the capability and so does the Host; neither failing undoes a revoke. */
  const forget = ({ share, inviteId }: StoredShare) =>
    Effect.gen(function* () {
      const capability = yield* Effect.promise(() => capabilityOf(share.id));
      capabilities.delete(share.id);
      yield* Effect.ignore(secrets.remove(capabilityKey(share.id)));

      if (capability !== null)
        yield* Effect.promise(() =>
          revokeCapability(request, { issuer: share.issuer, inviteId, capability })
        );
    });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      cancelTimer?.();
      table.stop();
    })
  );

  settle();

  return Shares.of({
    create: Effect.fn("Shares.create")(function* (input, by) {
      const expiresAt = shareExpiry(now(), input.expiresAt);

      if (expiresAt === null) return yield* refused("expiry");

      if (!isIssuerUrl(input.issuer)) return yield* refused("issuer-unreachable");
      yield* checkTarget(input.target);

      // Asking twice for one Invite answers the Share it already made.
      const existing = shareForInvite(input);

      if (existing !== undefined) return existing.share;
      const capability = Redacted.value(input.hostCapability);

      const answer = yield* Effect.promise(() =>
        fetchDevices(request, {
          issuer: input.issuer,
          inviteId: input.inviteId,
          capability,
          etag: null,
          waitS: 0,
        })
      );

      const unknown = DevicesAnswer.match(answer, {
        Devices: () => null,
        Unchanged: () => null,
        Gone: () => refused("invite"),
        Unreachable: () => refused("issuer-unreachable"),
      });

      if (unknown !== null) return yield* unknown;

      const share = new Share({
        id: ShareId.make(`share_${crypto.randomUUID()}`),
        target: input.target,
        issuer: input.issuer,
        person: new SharePerson({
          id: input.personId,
          login: input.inviteeLogin,
          name: input.inviteeLogin,
          avatarUrl: null,
          commitEmail: null,
        }),
        role: input.role,
        grant: SHARE_ROLE_GRANTS[input.role],
        createdAt: stamp(),
        expiresAt,
        revokedAt: null,
      });

      const stored = { share, inviteId: input.inviteId, accepted: false, expiredLogged: false };

      return yield* serialize(
        Effect.gen(function* () {
          const duplicate = shareForInvite(input);

          if (duplicate !== undefined) return duplicate.share;
          yield* checkTarget(share.target);
          yield* checkMemory(share.target);
          yield* Effect.orDie(secrets.set(capabilityKey(share.id), input.hostCapability));
          capabilities.set(share.id, capability);
          yield* Effect.orDie(
            store.create(
              stored,
              ShareLogEntry.cases.Invited.make({
                shareId: share.id,
                at: share.createdAt,
                actor: by,
                role: share.role,
                expiresAt,
              })
            )
          );
          shares.set(share.id, stored);
          settle();

          return share;
        })
      );
    }, Effect.uninterruptible),
    renew: Effect.fn("Shares.renew")(
      function* (id, requested, by) {
        const stored = yield* find(id);

        if (stored.share.revokedAt !== null) return yield* refused("ended");
        const expiresAt = shareExpiry(now(), requested);

        if (expiresAt === null) return yield* refused("expiry");
        yield* checkMemory(stored.share.target);
        const share = withShare(stored.share, { expiresAt });

        yield* write(
          { ...stored, share, expiredLogged: false },
          ShareLogEntry.cases.Renewed.make({ shareId: id, at: stamp(), actor: by, expiresAt })
        );
        settle();

        return share;
      },
      serialize,
      Effect.uninterruptible
    ),
    setRole: Effect.fn("Shares.setRole")(
      function* (id, role, by) {
        const stored = yield* find(id);

        if (!isShareLive(stored.share, now())) return yield* refused("ended");

        if (stored.share.role === role) return stored.share;
        const grant = SHARE_ROLE_GRANTS[role];
        const share = withShare(stored.share, { role, grant });

        yield* write(
          { ...stored, share },
          ShareLogEntry.cases.Granted.make({ shareId: id, at: stamp(), actor: by, role, grant })
        );

        // What they have open was let through on the old role; their Client reads the new one.
        for (const [session, held] of sessions) if (held.shares.has(id)) session.end();

        return share;
      },
      serialize,
      Effect.uninterruptible
    ),
    revoke: Effect.fn("Shares.revoke")(
      function* (id, by) {
        const stored = yield* find(id);

        if (stored.share.revokedAt !== null) return stored.share;
        const share = withShare(stored.share, { revokedAt: stamp() });

        yield* write(
          { ...stored, share },
          ShareLogEntry.cases.Revoked.make({ shareId: id, at: stamp(), actor: by })
        );
        endSessions(ofPerson(share));
        settle();
        runFork(forget(stored));

        return share;
      },
      serialize,
      Effect.uninterruptible
    ),
    list: (target) =>
      Effect.forEach(
        [...shares.values()]
          .filter(({ share }) => target === null || sameTarget(share.target, target))
          .toReversed(),
        ({ share }) =>
          Effect.map(Effect.orDie(store.log(share.id)), (log) => new ShareListing({ share, log }))
      ),
    sharesOf,
    standing,
    present: (device, statement) =>
      Effect.gen(function* () {
        if (!named(device)) return yield* rejected("person");
        const verified = yield* verifier.verify(device.issuer, Redacted.value(statement));

        if (verified.noiseKey !== device.noiseKey) return yield* rejected("device");

        if (verified.personId !== device.personId) return yield* rejected("person");
        table.extend(device, verified.expiresAt);
        sharesOf(device).forEach((share) => accepted(share.id, verified));
        arm();

        return yield* standing(device);
      }),
    nameDevice: (device, announced) =>
      Effect.suspend(() => {
        const name = cleanDeviceName(announced);

        return name === null
          ? Effect.void
          : Effect.forEach(
              table.sharesOf(device),
              (id) => store.nameDevice(id, device.noiseKey, name),
              { discard: true }
            );
      }).pipe(Effect.catch((error) => Effect.logError(`shares: ${error.message}`))),
    every: Effect.sync(() => [...shares.values()].map(({ share }) => share)),
    guests: {
      peers: table.peers,
      admit: (source, noiseKey, payload) => {
        const device = admissible(source, noiseKey, payload);

        return device === null ? null : guestIdOf(device);
      },
      serve,
      ended: (session) => {
        sessions.delete(session);
      },
      watch: (listener) => {
        peerListeners.add(listener);

        return () => peerListeners.delete(listener);
      },
    },
    bindTargets: (bound) => {
      targets = bound;
    },
    targets: {
      session: (id) => Effect.suspend(() => targets.session(id)),
      hasConstellation: (id) => Effect.suspend(() => targets.hasConstellation(id)),
      turn: (sessionId, turnId) => Effect.suspend(() => targets.turn(sessionId, turnId)),
    },
    presence,
    watchPresence: (target) => presenceFeed(presence, target),
  });
});

/** `Shares` on the Share store: its polls, devices, sessions and the one timer. */
export const sharesLayer = (options: SharesOptions = {}) =>
  Layer.effect(Shares, makeShares(options));
