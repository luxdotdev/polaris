import {
  decodeWebAppInit,
  type HostInfo,
  type LinkedDevice,
  type RelayRouteError,
  WEB_APP_PUSH_KIND,
  WebAppAccessError,
  WebAppAccessStatus,
  type WebAppAccount,
  WebAppAnnouncement,
  WebAppStatementRejected,
} from "@polaris/protocol";
import type { PushMessage, RelayAddress } from "@polaris/protocol/relay";
import { Context, Effect, Match, Option, Queue, Redacted, Semaphore, Stream } from "effect";
import { HostSecrets } from "../../secrets/index.ts";
import type { Fetch } from "../../shares/jwks.ts";
import type { HostRelayKeys } from "../keys.ts";
import type { Admission } from "../link.ts";
import { Browsers, type BrowserEvents } from "./browsers.ts";
import {
  approveRecovery as sendRecoveryApproval,
  backoff,
  type Endpoint,
  signRegistration,
  updateListing,
  valid,
  watchIssuer,
} from "./issuer.ts";
import type { StatementVerifier } from "./statement.ts";
import { removals, secretKey } from "./removals.ts";
import type { WebAppStore } from "./store.ts";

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
      PasskeyAdded: ({ passkey }) => ({
        title: passkey.recovery ? "Passkey added through account recovery" : "Passkey added",
        body: passkey.name,
      }),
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

interface Running {
  readonly verifier: StatementVerifier;
  readonly cancel: AbortController;
  readonly endpoint: Endpoint;
  /** Whether the Account Server answered lately enough to admit a browser. */
  fresh: () => boolean;
}

/** A single Host's binding. Its feed, cache and open sessions share the binding's lifetime. */
const webAppRoute = Effect.fn("WebAppAccess.build")(function* (options: Options) {
  const { store, host } = options;
  const secrets = yield* HostSecrets;
  const request = options.request ?? fetch;
  const lock = Semaphore.makeUnsafe(1);
  const cleanup = yield* removals(store, request);
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());

  const announce = (notices: ReadonlyArray<WebAppAnnouncement>) => {
    changed();

    for (const notice of notices) {
      if (
        WebAppAnnouncement.guards.BrowserAdmitted(notice) &&
        !store.allowArrivalPush(notice.account, Date.now())
      )
        continue;
      options.push(pushOf(host, notice));
    }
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

  const status = Effect.sync(() => {
    const current = {
      state: binding === null ? "off" : "on",
      account: binding?.account ?? null,
      connected: running !== null && options.connected(),
      issuerSeenAt,
    } satisfies WebAppAccessStatus;

    return new WebAppAccessStatus(
      binding?.gone ? { ...current, needsAttention: "binding-gone" } : current
    );
  });

  const sign = Effect.fn("WebAppAccess.sign")(function* (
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

  const prepare = Effect.fn("WebAppAccess.prepare")(function* (
    account: Pick<WebAppAccount, "issuer" | "personId">
  ) {
    if (!valid(account.issuer)) return yield* invalid();

    if (!options.enabled()) return yield* relayOff();
    yield* cleanup.beforePost;

    return yield* sign(account);
  });

  const approveRecovery = Effect.fn("WebAppAccess.approveRecovery")(function* (
    code: Redacted.Redacted<string>
  ) {
    const active = running;
    const account = binding?.account;

    if (!active || !account || !options.enabled())
      return yield* new WebAppAccessError({
        reason: "route-off",
        message: "Turn on web app access on this host first",
      });
    const keys = yield* Effect.mapError(options.keys, failed);

    const accepted = yield* Effect.tryPromise({
      try: (signal) =>
        sendRecoveryApproval(
          active.endpoint,
          account,
          host,
          keys,
          code,
          AbortSignal.any([signal, active.cancel.signal])
        ),
      catch: () =>
        new WebAppAccessError({
          reason: "issuer-unreachable",
          message: "Could not reach the account server",
        }),
    });

    if (!accepted)
      return yield* new WebAppAccessError({
        reason: "recovery-refused",
        message: "Check the recovery code or start again in account settings",
      });
  });

  const endpoint = (account: WebAppAccount, capability: Redacted.Redacted<string>): Endpoint => ({
    issuer: account.issuer,
    hostId: host.hostId,
    request,
    capability,
  });

  const scope = yield* Effect.scope;

  const start = Effect.fnUntraced(function* (
    account: WebAppAccount,
    capability: Redacted.Redacted<string>,
    verifier: StatementVerifier
  ) {
    const active: Running = {
      verifier,
      endpoint: endpoint(account, capability),
      cancel: new AbortController(),
      fresh: () => true,
    };

    running = active;
    verifier.start();

    // Enable receives a capability, not the relay the Desktop App posted. It may have changed since prepare.
    const registration = yield* sign(account).pipe(
      Effect.flatMap((signed) =>
        Effect.tryPromise(() => updateListing(active.endpoint, signed, active.cancel.signal))
      ),
      Effect.retry(backoff),
      Effect.forkIn(scope)
    );

    const cancelRegistration = () => registration.interruptUnsafe();
    active.cancel.signal.addEventListener("abort", cancelRegistration, { once: true });

    const contact = watchIssuer(
      active.endpoint,
      active.cancel.signal,
      (feed) => {
        issuerSeenAt = new Date().toISOString();

        if (feed === null) return;
        const notices = store.updatePasskeys(account, feed.passkeys, Date.now());

        if (notices.length > 0) announce(notices);
        browsers.feed(feed.browsers);
      },
      () => {
        if (!binding || running !== active) return;
        stop();
        binding = store.gone(binding, Date.now());
        options.peersChanged();
        options.changed();
        changed();
      },
      () => {
        if (running !== active) return;
        browsers.lapse();
        options.peersChanged();
        options.changed();
        changed();
      }
    );

    active.fresh = contact.fresh;
  });

  const restore = Effect.gen(function* () {
    stop();

    if (!binding || binding.gone) return;
    browsers.sweep();

    if (!options.enabled() || !valid(binding.account.issuer)) return;
    const { account } = binding;

    const capability = yield* secrets
      .get(secretKey(binding))
      .pipe(Effect.orElseSucceed(() => Option.none()));

    if (Option.isNone(capability)) return;

    const { StatementVerifier } = yield* Effect.promise(() => import("./statement.ts"));
    yield* start(
      account,
      capability.value,
      new StatementVerifier(account.issuer, request, Date.now)
    );
  });

  const relayChanged = lock.withPermit(restore);
  yield* relayChanged;

  const enable = Effect.fn("WebAppAccess.enable")(
    function* (account: WebAppAccount, capability: Redacted.Redacted<string>) {
      if (!valid(account.issuer)) return yield* invalid();

      if (!options.enabled()) return yield* relayOff();
      const { StatementVerifier } = yield* Effect.promise(() => import("./statement.ts"));
      const verifier = new StatementVerifier(account.issuer, request, Date.now);
      yield* Effect.tryPromise({ try: () => verifier.prime(), catch: unreachable });

      if (!options.enabled()) return yield* relayOff();
      const next = { account, id: crypto.randomUUID() };
      yield* Effect.mapError(secrets.set(secretKey(next), capability), failed);

      const removal = yield* Effect.try({
        try: () => store.bind(next, Date.now(), host.hostId),
        catch: failed,
      }).pipe(Effect.tapError(() => Effect.ignore(secrets.remove(secretKey(next)))));

      stop();
      binding = next;
      browsers.sweep();

      if (options.enabled()) {
        yield* start(account, capability, verifier);
        issuerSeenAt = new Date().toISOString();
      }

      options.peersChanged();
      options.changed();
      changed();

      if (removal) yield* cleanup.schedule(removal);

      return yield* status;
    },
    Effect.uninterruptible,
    (effect) => lock.withPermit(effect)
  );

  const disable = lock.withPermit(
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (binding) {
          const removal = yield* Effect.try({
            try: () => {
              const pending = store.bind(null, Date.now(), host.hostId);
              stop();
              binding = null;
              options.peersChanged();
              options.changed();
              changed();

              return pending;
            },
            catch: failed,
          });

          if (removal) yield* cleanup.schedule(removal);
        }

        return yield* status;
      })
    )
  );

  const admit = (source: RelayAddress, noiseKey: string, payload: Uint8Array): Admission => {
    const active = running;
    const account = binding?.account;

    if (!active || !account || !options.enabled() || !active.fresh()) return null;
    const init = Option.getOrNull(decodeWebAppInit(payload));

    if (!init) return null;
    const claims = active.verifier.verify(init.statement, account.personId, noiseKey, source);

    if (claims instanceof WebAppStatementRejected) return null;

    return {
      kind: "web-app",
      commit: () =>
        running === active && active.fresh() ? browsers.commit(account, claims) : null,
    };
  };

  const refresh = Effect.fn("WebAppAccess.refresh")(function* (
    device: LinkedDevice | null,
    statement: Redacted.Redacted<string>
  ) {
    if (!binding || !running || !options.enabled())
      return yield* new WebAppStatementRejected({ reason: "route-off" });

    // The Account Server may have revoked the browser since it last answered (ADR 0148).
    if (!running.fresh())
      return yield* new WebAppStatementRejected({ reason: "issuer-unreachable" });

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
    approveRecovery,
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
