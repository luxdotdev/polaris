import { createHash } from "node:crypto";
import {
  decodeWebAppInit,
  type HostInfo,
  type LinkedDevice,
  type RelayRouteError,
  WEB_APP_PUSH_KIND,
  WebAppAccessError,
  WebAppAccessStatus,
  type WebAppAccount,
  type WebAppAnnouncement,
  WebAppStatementRejected,
} from "@polaris/protocol";
import type { PushMessage, RelayAddress } from "@polaris/protocol/relay";
import { Context, Effect, Match, Option, Queue, Redacted, Semaphore, Stream } from "effect";
import { HostSecrets } from "../../secrets/index.ts";
import { type Fetch, isIssuerUrl } from "../../shares/jwks.ts";
import type { HostRelayKeys } from "../keys.ts";
import type { Admission } from "../link.ts";
import { Browsers, type BrowserEvents } from "./browsers.ts";
import { type Endpoint, signRegistration, updateListing, watchIssuer } from "./issuer.ts";
import { StatementVerifier } from "./statement.ts";
import type { Binding, WebAppStore } from "./store.ts";

interface Options extends Omit<BrowserEvents, "announce"> {
  readonly host: HostInfo;
  readonly store: WebAppStore;
  readonly keys: Effect.Effect<HostRelayKeys, RelayRouteError>;
  readonly enabled: () => boolean;
  readonly connected: () => boolean;
  readonly relayUrl: () => string;
  readonly push: (message: PushMessage) => void;
  readonly request?: Fetch | undefined;
}

const pushOf = (host: HostInfo, notice: WebAppAnnouncement): PushMessage => ({
  v: 1,
  kind: WEB_APP_PUSH_KIND,
  hostId: host.hostId,
  hostName: host.hostname,
  sessionId: "",
  requestId: null,
  category: null,
  subtitle: host.hostname.slice(0, 160),
  at: notice.at,
  ...Match.value(notice).pipe(
    Match.tagsExhaustive({
      BrowserAdmitted: ({ device, account }) => ({
        category: "web-app-access" as const,
        deviceId: device.id,
        title: `Web App signed in: ${device.name}`.slice(0, 120),
        subtitle: "",
        body: `A new browser signed in as @${account.login} and can open ${host.hostname}. Not you? Unlink it in Devices.`.slice(
          0,
          600
        ),
      }),
      PasskeyAdded: ({ passkey }) => ({ title: "Passkey added", body: passkey.name }),
      PasskeyRemoved: ({ passkey }) => ({ title: "Passkey removed", body: passkey.name }),
    })
  ),
});

const failed = () =>
  new WebAppAccessError({
    reason: "failed",
    message: "Could not save web app access on this host",
  });

const invalid = () =>
  new WebAppAccessError({
    reason: "invalid-account",
    message: "Use an account server with an HTTPS address",
  });

const relayOff = () =>
  new WebAppAccessError({
    reason: "relay-off",
    message: "Turn on the relay route to use the web app",
  });

const unreachable = () =>
  new WebAppAccessError({
    reason: "issuer-unreachable",
    message: "Could not fetch the account server’s signing keys",
  });

const valid = (issuer: string) => issuer.startsWith("https://") && isIssuerUrl(issuer);

// A changed issuer or person must never pick up a capability saved for the previous binding.
const secretKey = ({ account, id }: Binding) => {
  const key = createHash("sha256")
    .update(JSON.stringify([account.issuer, account.personId, id]))
    .digest("hex");

  return `web-app/${key}`;
};

interface Running {
  readonly verifier: StatementVerifier;
  readonly cancel: AbortController;
  readonly endpoint: Endpoint;
}

/** A single Host's binding. Its feed, cache and open sessions share the binding's lifetime. */
const webAppRoute = Effect.fn("WebAppAccess.build")(function* (options: Options) {
  const { store, host } = options;
  const secrets = yield* HostSecrets;
  const request = options.request ?? fetch;
  const lock = Semaphore.makeUnsafe(1);
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());

  const announce = (notices: ReadonlyArray<WebAppAnnouncement>) => {
    changed();

    for (const notice of notices) options.push(pushOf(host, notice));
  };

  const browsers = new Browsers(store, { ...options, announce });
  let binding = store.current();
  let running: Running | null = null;
  let issuerSeenAt: string | null = null;

  const stop = () => {
    running?.cancel.abort();
    running?.verifier.stop();
    running = null;
    browsers.stop();
    issuerSeenAt = null;
  };

  yield* Effect.addFinalizer(() => Effect.sync(stop));

  const status = Effect.sync(
    () =>
      new WebAppAccessStatus({
        state: binding === null ? "off" : "on",
        account: binding?.account ?? null,
        connected: running !== null && options.connected(),
        issuerSeenAt,
      })
  );

  const prepare = Effect.fn("WebAppAccess.prepare")(function* (
    account: Pick<WebAppAccount, "issuer" | "personId">
  ) {
    if (!valid(account.issuer)) return yield* invalid();

    if (!options.enabled()) return yield* relayOff();
    const keys = yield* Effect.mapError(options.keys, failed);

    return yield* Effect.tryPromise({
      try: () => signRegistration(account, host, options.relayUrl(), keys),
      catch: failed,
    });
  });

  const endpoint = (account: WebAppAccount, capability: Redacted.Redacted<string>): Endpoint => ({
    issuer: account.issuer,
    hostId: host.hostId,
    request,
    capability,
  });

  const start = (
    account: WebAppAccount,
    capability: Redacted.Redacted<string>,
    verifier: StatementVerifier
  ) => {
    const active = {
      verifier,
      endpoint: endpoint(account, capability),
      cancel: new AbortController(),
    };

    running = active;
    verifier.start();
    watchIssuer(active.endpoint, active.cancel.signal, (feed) => {
      issuerSeenAt = new Date().toISOString();

      if (feed === null) return;
      const notices = store.updatePasskeys(account, feed.passkeys, Date.now());

      if (notices.length > 0) announce(notices);
      browsers.feed(feed.browsers);
    });

    return active;
  };

  const scope = yield* Effect.scope;

  const restore = Effect.gen(function* () {
    stop();

    if (!binding) return;
    browsers.sweep();

    if (!options.enabled() || !valid(binding.account.issuer)) return;
    const { account } = binding;

    const capability = yield* secrets
      .get(secretKey(binding))
      .pipe(Effect.orElseSucceed(() => Option.none()));

    if (Option.isNone(capability)) return;

    const active = start(
      account,
      capability.value,
      new StatementVerifier(account.issuer, request, Date.now)
    );

    // Re-register on restart (including upgrades and renames) and after changing relays.
    yield* prepare(account).pipe(
      Effect.flatMap((signed) =>
        Effect.tryPromise(() => updateListing(active.endpoint, signed, active.cancel.signal))
      ),
      Effect.ignore,
      Effect.forkIn(scope)
    );
  });

  const relayChanged = lock.withPermit(restore);
  yield* relayChanged;

  const forget = (prior: Binding, removeListing: boolean) =>
    Effect.gen(function* () {
      if (removeListing && valid(prior.account.issuer)) {
        const capability = yield* secrets
          .get(secretKey(prior))
          .pipe(Effect.orElseSucceed(() => Option.none()));

        if (Option.isSome(capability))
          yield* Effect.ignore(
            Effect.tryPromise(() => updateListing(endpoint(prior.account, capability.value), null))
          );
      }

      yield* Effect.mapError(secrets.remove(secretKey(prior)), failed);
    });

  const enable = Effect.fn("WebAppAccess.enable")(
    function* (account: WebAppAccount, capability: Redacted.Redacted<string>) {
      if (!valid(account.issuer)) return yield* invalid();

      if (!options.enabled()) return yield* relayOff();
      const verifier = new StatementVerifier(account.issuer, request, Date.now);
      yield* Effect.tryPromise({ try: () => verifier.prime(), catch: unreachable });

      if (!options.enabled()) return yield* relayOff();
      const next = { account, id: crypto.randomUUID() };
      yield* Effect.mapError(secrets.set(secretKey(next), capability), failed);
      const prior = binding;

      const replace = yield* Effect.try({
        try: () => store.bind(next, Date.now()),
        catch: failed,
      }).pipe(Effect.tapError(() => Effect.ignore(secrets.remove(secretKey(next)))));

      stop();
      binding = next;
      browsers.sweep();

      if (options.enabled()) {
        start(account, capability, verifier);
        issuerSeenAt = new Date().toISOString();
      }

      options.peersChanged();
      options.changed();
      changed();

      if (prior !== null) yield* forget(prior, replace);

      return yield* status;
    },
    Effect.uninterruptible,
    (effect) => lock.withPermit(effect)
  );

  const disable = lock.withPermit(
    Effect.uninterruptible(
      Effect.gen(function* () {
        const prior = binding;

        if (prior !== null) {
          yield* Effect.try({
            try: () => {
              store.bind(null, Date.now());
              stop();
              binding = null;
              options.peersChanged();
              options.changed();
              changed();
            },
            catch: failed,
          });
          yield* forget(prior, true);
        }

        return yield* status;
      })
    )
  );

  const admit = (source: RelayAddress, noiseKey: string, payload: Uint8Array): Admission => {
    const active = running;
    const account = binding?.account;

    if (!active || !account || !options.enabled()) return null;
    const init = Option.getOrNull(decodeWebAppInit(payload));

    if (!init) return null;
    const claims = active.verifier.verify(init.statement, account.personId, noiseKey, source);

    if (claims instanceof WebAppStatementRejected) return null;

    return {
      kind: "web-app",
      commit: () => (running === active ? browsers.commit(account, claims) : null),
    };
  };

  const refresh = Effect.fn("WebAppAccess.refresh")(function* (
    device: LinkedDevice | null,
    statement: Redacted.Redacted<string>
  ) {
    if (!binding || !running || !options.enabled())
      return yield* new WebAppStatementRejected({ reason: "route-off" });

    if (device?.kind !== "web-app") return yield* new WebAppStatementRejected({ reason: "device" });

    const claims = running.verifier.verify(
      Redacted.value(statement),
      binding.account.personId,
      device.noiseKey,
      device.relayAddress
    );

    if (claims instanceof WebAppStatementRejected) return yield* claims;
    const result = browsers.renew(binding.account, device, claims);

    if (result instanceof WebAppStatementRejected) return yield* result;

    return result;
  });

  const watch = Stream.callback<void>(
    (queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = () => Queue.offerUnsafe(queue, undefined);
          listeners.add(listener);
          listener();

          return listener;
        }),
        (listener) => Effect.sync(() => listeners.delete(listener))
      ),
    { bufferSize: 1, strategy: "sliding" }
  ).pipe(Stream.map(store.pending));

  const acknowledge = (id: string, device: LinkedDevice | null) =>
    device?.kind === "web-app"
      ? Effect.fail(
          new WebAppAccessError({
            reason: "web-app-browser",
            message: "Use the desktop app or mobile app to acknowledge this change",
          })
        )
      : Effect.try({
          try: () => {
            if (store.acknowledge(id)) changed();
          },
          catch: failed,
        });

  return {
    status,
    prepare,
    enable,
    disable,
    refresh,
    watch,
    acknowledge,
    admit,
    browsers,
    relayChanged,
  };
});

export class WebAppAccess extends Context.Service<
  WebAppAccess,
  Effect.Success<ReturnType<typeof webAppRoute>>
>()("polaris/daemon/linkedDevices/WebAppAccess") {
  static readonly build = webAppRoute;
}
