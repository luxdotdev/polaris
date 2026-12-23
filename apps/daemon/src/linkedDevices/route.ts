/**
 * The Relay route (ADR 0080, 0083): on when the user turned it on for this Host. Then the
 * Daemon keeps one socket to the relay, lists its Linked Devices and open links as peers,
 * and serves a connection with Client power to each device whose handshake proves a key
 * linked here from the address stored with it. Unlinking ends the device's session at once.
 */
import { randomBytes } from "node:crypto";
import {
  decodeLinkRequest,
  encodeLinkString,
  type HostInfo,
  LinkOffer,
  LinkedDevice,
  type LinkedDeviceId,
  NotFound,
  NotGranted,
  POLARIS_CLOUD_RELAY_URL,
  PushRegistrationError,
  RelayRouteError,
  RelayRouteStatus,
} from "@polaris/protocol";
import {
  type LiveActivityRegistration,
  MAX_WAKE_PAYLOAD_CHARS,
  type PushMessage,
  type PushRegistration,
  type RelayAddress,
  relayAddress,
  toBase64Url,
  verifyLiveTicket,
  verifyPushTicket,
  type WakeOutcome,
} from "@polaris/protocol/relay";
import { Context, Deferred, Effect, Layer, Option, Queue, Semaphore, Stream, Struct } from "effect";
import { HostSecrets } from "../secrets/index.ts";
import type { Fetch } from "../shares/jwks.ts";
import { WebAppAccess } from "./webApp/index.ts";
import { GatewayPeer } from "./gateway.ts";
import type { HostRelayKeys } from "./keys.ts";
import type { Admission, RelayLink } from "./link.ts";
import type { DeviceSession } from "./session.ts";
import { isRelayUrl, readSetting, writeSetting } from "./settings.ts";
import { LinkedDevices, type LiveTarget, type PushTarget } from "./store.ts";

export { GatewayPeer, type GatewayLink } from "./gateway.ts";

/** How long a self-unlinking device's session outlives the answer to it. */
const SELF_UNLINK_DROP = "300 millis";

/** How long a link string can be used. */
export const LINK_TTL_MS = 5 * 60 * 1000;

/** For tests: a shorter link lifetime, and a hold on a used link's completion. */
export interface LinkTiming {
  readonly ttlMs?: number;
  /** Runs `completion` (the link's commit) when it chooses; it runs at once by default. */
  readonly completeWith?: (completion: Effect.Effect<void>) => Effect.Effect<void>;
}

interface OpenLink {
  readonly id: string;
  readonly secret: Uint8Array;
  readonly verifyProof: (
    proof: Uint8Array,
    deviceKey: Uint8Array,
    address: RelayAddress
  ) => boolean;
  /** The throwaway relay address the device dials with while linking. */
  readonly address: RelayAddress;
  readonly expiresAt: number;
  readonly done: Deferred.Deferred<LinkedDevice, NotFound>;
  /** Set when a device proved the secret: a link is used once. */
  used: boolean;
  /** Its address stays a peer until the reply to the device went out. */
  listed: boolean;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** A sealed slice for the relay, with what the relay may read of it; `sealed: null` leaves. */
export interface LiveSlice {
  readonly sealed: string | null;
  readonly active: boolean;
  readonly alert: boolean;
}

/** How the server serves a Linked Device's session: a connection acting as that device. */
export class DeviceConnections extends Context.Service<
  DeviceConnections,
  { readonly serve: (session: DeviceSession, device: LinkedDevice) => Effect.Effect<void> }
>()("polaris/daemon/linkedDevices/DeviceConnections") {}

/**
 * Peers the route lists and serves besides Linked Devices: Teammates' devices (ADR 0112,
 * `../shares/`). Without it the route has none.
 */
export class RelayGuests extends Context.Service<
  RelayGuests,
  {
    /** The relay addresses to list right now. */
    readonly peers: () => ReadonlyArray<RelayAddress>;
    /**
     * The guest a proven handshake from `source` with `noiseKey` is, or null to refuse it.
     * `payload` is the init's: who the device connects as, when it says.
     */
    readonly admit: (source: RelayAddress, noiseKey: string, payload: Uint8Array) => string | null;
    readonly serve: (session: DeviceSession, guestId: string) => void;
    readonly ended: (session: DeviceSession) => void;
    /** Calls `listener` whenever `peers` changes; returns the unsubscribe. */
    readonly watch: (listener: () => void) => () => void;
  }
>()("polaris/daemon/linkedDevices/RelayGuests") {}

/** The Host's relay identity and socket, as Remote Agents' route reports them. */
export interface RelayLinkInfo {
  readonly address: RelayAddress;
  readonly noiseKey: string;
  readonly url: string;
  readonly connected: boolean;
}

export class RelayRoute extends Context.Service<
  RelayRoute,
  {
    readonly status: Effect.Effect<RelayRouteStatus, RelayRouteError>;
    /** The Host's relay keys, the relay it dials and whether its socket is up, either route on. */
    readonly linkInfo: Effect.Effect<RelayLinkInfo, RelayRouteError>;
    /** Without `url`, the stored relay, or the default (Polaris Cloud's) when none is stored. */
    readonly enable: (url?: string) => Effect.Effect<RelayRouteStatus, RelayRouteError>;
    /** Stores `url`, or null for the default, without turning the route on. */
    readonly setUrl: (url: string | null) => Effect.Effect<RelayRouteStatus, RelayRouteError>;
    readonly disable: Effect.Effect<RelayRouteStatus, RelayRouteError>;
    readonly startLink: Effect.Effect<LinkOffer, RelayRouteError>;
    /** Ends with NotFound when the link expires or is cancelled; interrupting it cancels it. */
    readonly awaitLink: (linkId: string) => Effect.Effect<LinkedDevice, NotFound>;
    readonly cancelLink: (linkId: string) => Effect.Effect<void>;
    readonly add: (device: {
      readonly name: string;
      readonly relayAddress: RelayAddress;
      readonly noiseKey: string;
    }) => Effect.Effect<LinkedDevice>;
    /** Each device with `connectedSince`: when its open relay session began, or null. */
    readonly list: Effect.Effect<ReadonlyArray<LinkedDevice>>;
    /** `list` now, then again on every link, unlink, and session opened or closed. */
    readonly watch: Stream.Stream<ReadonlyArray<LinkedDevice>>;
    readonly unlink: (
      id: LinkedDeviceId,
      caller: LinkedDevice | null
    ) => Effect.Effect<LinkedDevice, NotFound | NotGranted>;
    /** Unlinks the device whose own session asks; that session ends once its answer is out. */
    readonly unlinkSelf: (caller: LinkedDevice) => Effect.Effect<LinkedDevice, NotFound>;
    /** Stores `device`'s push registration once its ticket signs this Host's relay address. */
    readonly registerPush: (
      device: LinkedDevice,
      registration: PushRegistration
    ) => Effect.Effect<void, PushRegistrationError>;
    readonly unregisterPush: (device: LinkedDevice) => Effect.Effect<void>;
    /** Every device registered for push; read synchronously. */
    readonly pushTargets: () => ReadonlyArray<PushTarget>;
    /** Calls `listener` whenever the registrations change; returns the unsubscribe. */
    readonly watchPush: (listener: () => void) => () => void;
    /** This Host, as pushes name it. */
    readonly host: { readonly hostId: string; readonly hostName: string };
    /** Stores `device`'s Live Activity once its ticket signs this Host's relay address. */
    readonly registerLiveActivity: (
      device: LinkedDevice,
      registration: LiveActivityRegistration
    ) => Effect.Effect<void, PushRegistrationError>;
    /** Forgets it and tells the relay to drop this Host's slice of it. */
    readonly unregisterLiveActivity: (device: LinkedDevice) => Effect.Effect<void>;
    /** Every device with a Live Activity registered; read synchronously. */
    readonly liveTargets: () => ReadonlyArray<LiveTarget>;
    /** Calls `listener` when the registrations change and on every relay connect. */
    readonly watchLive: (listener: () => void) => () => void;
    /** Sends this Host's sealed slice (null: none) to the relay; false while it can't. */
    readonly sendLive: (target: LiveTarget, slice: LiveSlice) => boolean;
    /** Seals `message` to the device and wakes it; an `unregistered` token is dropped. */
    readonly wake: (target: PushTarget, message: PushMessage) => Effect.Effect<WakeOutcome>;
    /** Checks a relay peer's push registration as `registerPush` does: a Teammate's device. */
    readonly checkPush: (
      peer: RelayAddress,
      registration: PushRegistration
    ) => Effect.Effect<void, PushRegistrationError>;
    /** Seals `message` to a relay peer's registration and wakes it; nothing is dropped. */
    readonly wakePeer: (
      peer: RelayAddress,
      registration: PushRegistration,
      message: PushMessage
    ) => Effect.Effect<WakeOutcome>;
  }
>()("polaris/daemon/linkedDevices/RelayRoute") {
  static layer(options: {
    readonly root: string;
    readonly hostInfo: HostInfo;
    readonly links?: LinkTiming | undefined;
    readonly webAppFetch?: Fetch | undefined;
    /** The relay with none stored; Polaris Cloud's. Tests give a local one. */
    readonly defaultUrl?: string | undefined;
  }) {
    return Layer.effectContext(makeRelayRoute(options));
  }
}

const failed = (message: string) => new RelayRouteError({ reason: "failed", message });

const invalidUrl = () =>
  new RelayRouteError({
    reason: "invalid-url",
    message: "The relay URL must be wss:// (ws:// only for a relay on this machine)",
  });

/** Polaris Cloud's relay is stored as null, so a Host follows the default if it moves. */
const stored = (url: string | null) => (url === POLARIS_CLOUD_RELAY_URL ? null : url);

const makeRelayRoute = Effect.fn("makeRelayRoute")(function* (options: {
  readonly root: string;
  readonly hostInfo: HostInfo;
  readonly links?: LinkTiming | undefined;
  readonly webAppFetch?: Fetch | undefined;
  readonly defaultUrl?: string | undefined;
}) {
  const store = yield* LinkedDevices;
  const secrets = yield* HostSecrets;
  const connections = yield* DeviceConnections;
  const guests = Option.getOrNull(yield* Effect.serviceOption(RelayGuests));
  const gateway = Option.getOrNull(yield* Effect.serviceOption(GatewayPeer));
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const links = new Map<string, OpenLink>();
  // Completing a used link and closing it are one transition each: whichever runs first wins (RX2-2).
  const linkLock = Semaphore.makeUnsafe(1);
  const ttlMs = options.links?.ttlMs ?? LINK_TTL_MS;
  const completeWith = options.links?.completeWith ?? ((completion) => completion);
  let setting = readSetting(options.root);
  const defaultUrl = options.defaultUrl ?? POLARIS_CLOUD_RELAY_URL;
  const relayUrl = () => setting.url ?? defaultUrl;
  let link: RelayLink | null = null;
  let cachedKeys: HostRelayKeys | null = null;
  const pushListeners = new Set<() => void>();
  const pushChanged = () => pushListeners.forEach((listener) => listener());
  const liveListeners = new Set<() => void>();
  const liveChanged = () => liveListeners.forEach((listener) => listener());
  // Each device's open session and when it began; the relay ends sessions, so no timer.
  const connected = new Map<string, { readonly session: DeviceSession; readonly since: string }>();
  const deviceListeners = new Set<() => void>();
  const devicesChanged = () => deviceListeners.forEach((listener) => listener());

  const withPresence = (devices: ReadonlyArray<LinkedDevice>) =>
    [...devices, ...store.webApp.list()].map(
      (device) =>
        new LinkedDevice(
          Struct.assign(device, { connectedSince: connected.get(device.id)?.since ?? null })
        )
    );

  const list = Effect.map(Effect.orDie(store.list), withPresence);

  const sendLive = ({ device, registration }: LiveTarget, slice: LiveSlice) =>
    link?.live({
      peer: device.relayAddress,
      token: registration.token,
      environment: registration.environment,
      ticket: registration.ticket,
      slice: slice.sealed,
      active: slice.active,
      alert: slice.alert,
    }) ?? false;

  const leave = (target: LiveTarget | undefined) => {
    if (target !== undefined) sendLive(target, { sealed: null, active: false, alert: false });
  };

  const liveOf = (device: LinkedDevice) =>
    store.liveTargets().find((target) => target.device.id === device.id);

  const onLiveGone = ({ token }: { readonly token: string }) => {
    const gone = store.liveTargets().filter((target) => target.registration.token === token);

    if (gone.length === 0) return;
    runFork(
      Effect.forEach(gone, (target) => Effect.ignore(store.clearLive(target.device.id, token)), {
        discard: true,
      }).pipe(Effect.andThen(Effect.sync(liveChanged)))
    );
  };

  const refusePush = (message: string) => new PushRegistrationError({ reason: "failed", message });

  const validPushKey = (pushKey: string) =>
    Effect.tryPromise({
      try: async () => {
        const { pushSuite } = await import("../push/seal.ts");

        return pushSuite.kem.deserializePublicKey(
          new Uint8Array(Buffer.from(pushKey, "base64url"))
        );
      },
      catch: () => refusePush("The push key is not a P-256 public key"),
    });

  const keys = Effect.suspend(() =>
    cachedKeys === null
      ? Effect.promise(() => import("./keys.ts")).pipe(
          Effect.flatMap((module) => module.loadHostRelayKeys),
          Effect.provideService(HostSecrets, secrets),
          Effect.tap((loaded) => Effect.sync(() => (cachedKeys = loaded))),
          Effect.mapError((error) =>
            failed(`the Host's relay keys are unavailable: ${error.message}`)
          )
        )
      : Effect.succeed(cachedKeys)
  );

  const checkPush = Effect.fn("RelayRoute.checkPush")(function* (
    peer: RelayAddress,
    registration: PushRegistration
  ) {
    const loaded = yield* Effect.mapError(keys, (error) => refusePush(error.message));
    const { ticket, environment, token } = registration;

    const signed = yield* Effect.promise(() =>
      verifyPushTicket(ticket, peer, loaded.address, environment, token)
    );

    if (!signed) return yield* refusePush("The push ticket doesn't sign this Host's address");
    yield* validPushKey(registration.pushKey);
  });

  const wakePeer = (peer: RelayAddress, registration: PushRegistration, message: PushMessage) =>
    Effect.gen(function* () {
      const current = link;

      if (current === null) return "unavailable" as const;

      const payload = yield* Effect.promise(async () => {
        const { sealPush } = await import("../push/seal.ts");

        return sealPush(registration.pushKey, message);
      });

      // The relay closes the Host's socket on an oversized wake, ending every session (RV3).
      if (payload.length > MAX_WAKE_PAYLOAD_CHARS) return "refused" as const;
      const { token, environment, ticket } = registration;

      return yield* Effect.promise(() =>
        current.wake({ peer, token, environment, ticket, payload })
      );
    });

  const wake: RelayRoute["Service"]["wake"] = ({ device, registration }, message) =>
    Effect.gen(function* () {
      const outcome = yield* wakePeer(device.relayAddress, registration, message);

      // APNs no longer knows the token; a registration made since then stays (RV4).
      if (outcome === "unregistered")
        yield* store
          .clearPush(device.id, registration)
          .pipe(Effect.ignore, Effect.andThen(Effect.sync(pushChanged)));

      return outcome;
    });

  const serveDevice = (session: DeviceSession, device: LinkedDevice) => {
    connected.set(device.id, { session, since: new Date().toISOString() });
    devicesChanged();
    runFork(connections.serve(session, device));
  };

  const web = yield* WebAppAccess.build({
    host: options.hostInfo,
    store: store.webApp,
    keys,
    relayUrl,
    request: options.webAppFetch,
    enabled: () => setting.enabled,
    connected: () => link?.connected ?? false,
    serve: serveDevice,
    changed: devicesChanged,
    peersChanged: () => link?.peersChanged(),
    push: (message) => {
      for (const target of store.pushTargets()) runFork(wake(target, message));
    },
  });

  // The socket runs while either route is on; each route lists and admits only its own peers.
  const wanted = () => setting.enabled || gateway?.current() != null;

  const routePeers = (): ReadonlyArray<RelayAddress> =>
    setting.enabled
      ? [
          ...store.linked().map((device) => device.relayAddress),
          ...(guests?.peers() ?? []),
          ...[...links.values()].flatMap((open) => (open.listed ? [open.address] : [])),
        ]
      : [];

  const peers = (): ReadonlyArray<RelayAddress> => {
    const link = gateway?.current();

    const base = [...routePeers(), ...(link == null ? [] : [link.relayAddress])];
    // Web App peers must not push existing routes over the relay’s peer limit.

    return [...new Set([...base, ...(setting.enabled ? web.browsers.peers() : [])])].slice(0, 64);
  };

  const log = (message: string) => runFork(Effect.logInfo(`relay route: ${message}`));

  /** Stores the device only while `open` is still the live link: a cancelled or expired one is inert. */
  const completeLink = (
    open: OpenLink,
    request: { name: string; address: RelayAddress },
    key: Uint8Array
  ) =>
    Effect.suspend(() =>
      links.get(open.id) === open
        ? store
            .add({ name: request.name, relayAddress: request.address, noiseKey: toBase64Url(key) })
            .pipe(
              Effect.flatMap((device) => Deferred.succeed(open.done, device)),
              Effect.tap(() => Effect.sync(devicesChanged))
            )
        : Effect.sync(() => void log("a link ended before its device could be stored"))
    ).pipe(
      (effect) => linkLock.withPermit(effect),
      Effect.tap(() => Effect.sync(() => link?.peersChanged())),
      Effect.catch((error) =>
        Effect.sync(() => log(`a link could not be stored: ${error.message}`))
      )
    );

  const admitLink = (open: OpenLink, deviceKey: Uint8Array, payload: Uint8Array): Admission => {
    const request = Option.getOrNull(decodeLinkRequest(new TextDecoder().decode(payload)));

    if (request === null || open.used) return null;
    const proof = Buffer.from(request.proof, "base64url");

    if (!open.verifyProof(new Uint8Array(proof), deviceKey, request.address)) return null;

    return {
      kind: "link",
      use: () => {
        open.used = true;
      },
      complete: () => {
        open.listed = false;
        runFork(completeWith(completeLink(open, request, deviceKey)));
      },
    };
  };

  const admit = (source: RelayAddress, deviceKey: Uint8Array, payload: Uint8Array): Admission => {
    const gatewayLink = gateway?.current();

    // The gateway's link key, from the address stored with it (ADR 0124).
    if (
      gatewayLink != null &&
      gatewayLink.relayAddress === source &&
      gatewayLink.noiseKey === toBase64Url(deviceKey)
    )
      return { kind: "gateway" };

    if (!setting.enabled) return null;
    const open = [...links.values()].find((candidate) => candidate.address === source);

    if (open !== undefined) return admitLink(open, deviceKey, payload);
    const noiseKey = toBase64Url(deviceKey);

    // The key must be linked here, and from the relay address stored with it.
    const device = store
      .linked()
      .find((candidate) => candidate.noiseKey === noiseKey && candidate.relayAddress === source);

    if (device !== undefined) return { kind: "device", deviceId: device.id };
    const browser = web.admit(source, noiseKey, payload);

    if (browser !== null) return browser;
    const guestId = guests?.admit(source, noiseKey, payload) ?? null;

    return guestId === null ? null : { kind: "guest", guestId };
  };

  const serve = (session: DeviceSession, deviceId: string) => {
    const device = store.linked().find((candidate) => candidate.id === deviceId);

    if (device === undefined) {
      session.end();

      return;
    }

    runFork(Effect.ignore(store.touch(device.id)));
    serveDevice(session, device);
  };

  const ended = (session: DeviceSession) => {
    guests?.ended(session);
    web.browsers.ended(session);

    for (const [id, open] of connected)
      if (open.session === session) {
        connected.delete(id);
        devicesChanged();
      }
  };

  const start = Effect.gen(function* () {
    link?.stop();
    link = null;

    if (!wanted()) return;
    const loaded = yield* keys;
    const { RelayLink } = yield* Effect.promise(() => import("./link.ts"));

    link = new RelayLink({
      url: relayUrl(),
      identity: loaded.identity,
      noise: loaded.noise,
      peers,
      admit,
      serve,
      serveGuest: guests?.serve,
      serveGateway: gateway?.serve,
      ended,
      onConnectedChange: (connected) => {
        log(connected ? "connected" : "disconnected");

        // The relay keeps slices in memory only: each connect sends them again (ADR 0088).
        if (connected) liveChanged();
      },
      onLiveGone,
      log,
    });
  });

  const status = Effect.gen(function* () {
    const loaded = yield* keys;

    return new RelayRouteStatus({
      state: setting.enabled ? "on" : "off",
      url: relayUrl(),
      connected: setting.enabled && (link?.connected ?? false),
      hostAddress: loaded.address,
      hostNoiseKey: toBase64Url(loaded.noise.publicKey),
    });
  });

  const save = (next: typeof setting) =>
    Effect.try({
      try: () => writeSetting(options.root, next),
      catch: () => failed("the Relay route setting could not be saved"),
    }).pipe(Effect.tap(() => Effect.sync(() => (setting = next))));

  const unwatchGuests = guests?.watch(() => link?.peersChanged());
  let gatewayAddress = gateway?.current()?.relayAddress ?? null;

  // Remote Agents turned on or off: open or close the socket, or list the new peers and cut the old.
  const unwatchGateway = gateway?.watch(() => {
    const previous = gatewayAddress;
    gatewayAddress = gateway.current()?.relayAddress ?? null;

    if (wanted() !== (link !== null)) {
      runFork(Effect.catch(start, (error) => Effect.sync(() => log(error.message))));

      return;
    }

    link?.peersChanged();

    if (previous !== null) link?.drop(previous);
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unwatchGuests?.();
      unwatchGateway?.();
      link?.stop();
      link = null;
      links.forEach((open) => clearTimeout(open.timer));
    })
  );

  // The route stays off, and the keys unread, until the user turns it on.
  if (wanted()) yield* Effect.catch(start, (error) => Effect.sync(() => log(error.message)));

  const closeLink = (id: string) =>
    Effect.gen(function* () {
      const open = links.get(id);

      if (open === undefined) return;
      links.delete(id);
      clearTimeout(open.timer);
      yield* Deferred.fail(open.done, new NotFound({ what: "link", id }));
      link?.peersChanged();
    }).pipe((effect) => linkLock.withPermit(effect));

  const route = RelayRoute.of({
    status,
    linkInfo: Effect.map(keys, (loaded) => ({
      address: loaded.address,
      noiseKey: toBase64Url(loaded.noise.publicKey),
      url: relayUrl(),
      connected: link?.connected ?? false,
    })),
    enable: (url) =>
      url === undefined || isRelayUrl(url)
        ? save({ enabled: true, url: url === undefined ? setting.url : stored(url) }).pipe(
            Effect.andThen(start),
            Effect.andThen(web.relayChanged),
            Effect.andThen(status)
          )
        : Effect.fail(invalidUrl()),
    setUrl: (url) =>
      url === null || isRelayUrl(url)
        ? save({ enabled: setting.enabled, url: stored(url) }).pipe(
            Effect.andThen(start),
            Effect.andThen(web.relayChanged),
            Effect.andThen(status)
          )
        : Effect.fail(invalidUrl()),
    disable: save({ enabled: false, url: setting.url }).pipe(
      Effect.andThen(start),
      Effect.andThen(web.relayChanged),
      Effect.andThen(status)
    ),
    startLink: Effect.gen(function* () {
      if (!setting.enabled)
        return yield* new RelayRouteError({
          reason: "route-off",
          message: "Turn on the Relay route to link a device",
        });
      const loaded = yield* keys;
      // A new link replaces any still unused, so a reopened panel leaves one live secret.
      const unused = [...links.values()].filter((open) => !open.used);
      yield* Effect.forEach(unused, (open) => closeLink(open.id), { discard: true });

      const { linkIdentity, linkProof, sameProof } = yield* Effect.promise(
        () => import("@polaris/protocol/relay/party")
      );

      const secret = new Uint8Array(randomBytes(32));
      const address = yield* Effect.promise(() => relayAddress(linkIdentity(secret).publicKey));
      const id = `link_${crypto.randomUUID()}`;
      const expiresAt = Date.now() + ttlMs;
      const done = yield* Deferred.make<LinkedDevice, NotFound>();
      const timer = setTimeout(() => runFork(closeLink(id)), ttlMs);
      links.set(id, {
        id,
        secret,
        address,
        expiresAt,
        done,
        used: false,
        listed: true,
        timer,
        verifyProof: (proof, key, address) => sameProof(proof, linkProof(secret, key, address)),
      });
      link?.peersChanged();
      const expires = new Date(expiresAt).toISOString();

      return new LinkOffer({
        linkId: id,
        expiresAt: expires,
        linkString: encodeLinkString({
          hostId: options.hostInfo.hostId,
          hostName: options.hostInfo.hostname,
          relayUrl: relayUrl(),
          hostAddress: loaded.address,
          hostNoiseKey: toBase64Url(loaded.noise.publicKey),
          secret: toBase64Url(secret),
          expiresAt: expires,
        }),
      });
    }),
    awaitLink: (linkId) => {
      const open = links.get(linkId);

      return open === undefined
        ? Effect.fail(new NotFound({ what: "link", id: linkId }))
        : Deferred.await(open.done).pipe(Effect.onInterrupt(() => closeLink(linkId)));
    },
    cancelLink: closeLink,
    add: (device) =>
      store.add(device).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            link?.peersChanged();
            devicesChanged();
          })
        ),
        Effect.orDie
      ),
    list,
    // Sliding by one: a burst of changes reads the list once more, never once per change.
    watch: Stream.callback<void>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const listener = () => Queue.offerUnsafe(queue, undefined);

            deviceListeners.add(listener);
            listener();

            return listener;
          }),
          (listener) => Effect.sync(() => deviceListeners.delete(listener))
        ),
      { bufferSize: 1, strategy: "sliding" }
    ).pipe(Stream.mapEffect(() => list)),
    unlink: Effect.fn("RelayRoute.unlink")(function* (
      id: LinkedDeviceId,
      caller: LinkedDevice | null
    ) {
      const denied = () => new NotGranted({ what: "devices.unlink", needed: null });

      // A phone may have unlinked itself while its last reply is still in flight.
      if (
        caller !== null &&
        (caller.kind !== "app" || !store.linked().some((d) => d.id === caller.id))
      )
        return yield* denied();
      const browser = web.browsers.unlink(id);

      if (browser !== null) return browser;

      // Only the Desktop App may fall through to permanent links.
      if (caller !== null) return yield* denied();
      const device = yield* Effect.orDie(store.unlink(id));

      if (device === null) return yield* new NotFound({ what: "linked device", id });
      link?.peersChanged();
      link?.drop(device.relayAddress);
      pushChanged();
      liveChanged();
      devicesChanged();

      return device;
    }, Effect.uninterruptible),
    unlinkSelf: Effect.fn("RelayRoute.unlinkSelf")(function* (caller: LinkedDevice) {
      const { id } = caller;

      if (caller.kind === "web-app") {
        const browser = web.browsers.unlink(id, caller);

        if (browser === null) return yield* new NotFound({ what: "linked device", id });

        return browser;
      }

      const device = yield* Effect.orDie(store.unlink(id));

      if (device === null) return yield* new NotFound({ what: "linked device", id });
      pushChanged();
      liveChanged();
      devicesChanged();
      // The key is refused from now; the open session closes after its answer is sent.
      runFork(
        Effect.delay(
          Effect.sync(() => {
            link?.peersChanged();
            link?.drop(device.relayAddress);
          }),
          SELF_UNLINK_DROP
        )
      );

      return device;
    }, Effect.uninterruptible),
    checkPush,
    registerPush: Effect.fn("RelayRoute.registerPush")(function* (device, registration) {
      yield* checkPush(device.relayAddress, registration);
      yield* Effect.mapError(store.setPush(device.id, registration), (error) =>
        refusePush(error.message)
      );
      pushChanged();
    }),
    unregisterPush: (device) =>
      store.clearPush(device.id).pipe(Effect.orDie, Effect.andThen(Effect.sync(pushChanged))),
    registerLiveActivity: Effect.fn("RelayRoute.registerLiveActivity")(
      function* (device, registration) {
        const loaded = yield* Effect.mapError(keys, (error) => refusePush(error.message));
        const { ticket, environment, token } = registration;

        const signed = yield* Effect.promise(() =>
          verifyLiveTicket(ticket, device.relayAddress, loaded.address, environment, token)
        );

        if (!signed) return yield* refusePush("The live ticket doesn't sign this Host's address");
        yield* validPushKey(registration.pushKey);
        const previous = liveOf(device);
        yield* Effect.mapError(store.setLive(device.id, registration), (error) =>
          refusePush(error.message)
        );

        if (previous?.registration.token !== token) leave(previous);
        liveChanged();
      }
    ),
    unregisterLiveActivity: (device) =>
      Effect.suspend(() => {
        const previous = liveOf(device);

        return store.clearLive(device.id).pipe(
          Effect.orDie,
          Effect.andThen(
            Effect.sync(() => {
              leave(previous);
              liveChanged();
            })
          )
        );
      }),
    liveTargets: store.liveTargets,
    watchLive: (listener) => {
      liveListeners.add(listener);

      return () => liveListeners.delete(listener);
    },
    sendLive,
    host: { hostId: options.hostInfo.hostId, hostName: options.hostInfo.hostname },
    pushTargets: store.pushTargets,
    watchPush: (listener) => {
      pushListeners.add(listener);

      return () => pushListeners.delete(listener);
    },
    wakePeer,
    wake,
  });

  return Context.make(RelayRoute, route).pipe(Context.add(WebAppAccess, web));
});
