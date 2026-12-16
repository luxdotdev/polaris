/**
 * Live subscriptions behind `PolarisApi.subscribe` for the Web App Relay bridge: the local
 * `hosts` view list, resumable `host` and `session` feeds, and Daemon-forwarded streams.
 */
import {
  type Capability,
  DATA_CAPABILITY,
  EXPOSURE_CAPABILITY,
  REQUESTS_CAPABILITY,
  TRACES_CAPABILITY,
  TRACES_PROFILES_CAPABILITY,
  Unsupported,
  UsageStreamItem,
  VULNERABILITIES_CAPABILITY,
  VULNERABILITY_BOOKS_CAPABILITY,
} from "@polaris/protocol";
import { Cause, Effect, Exit, Fiber, Predicate, Result as EffectResult, Stream } from "effect";
import type {
  HostView,
  IpcError,
  SubscriptionInput,
  SubscriptionItem,
  SubscriptionKind,
  SubscriptionListener,
} from "../../../desktop/src/shared/api.ts";
import { SUBSCRIPTION_CLASSIFICATION } from "./classification.ts";
import type { HostLookup } from "./coreRequests.ts";
import {
  constellationError,
  type TaggedFailure,
  toDataIpcError,
  toExposureIpcError,
  toIpcError,
  toRequestsIpcError,
  toTracesIpcError,
  toVulnerabilitiesIpcError,
  unsupportedError,
} from "./errors.ts";
import type { LiveRelayHost, RelayHostConnection } from "./hostConnection.ts";

export interface FeedRouterDeps {
  readonly lookup: HostLookup;
  readonly subscribeHosts: (listener: (views: ReadonlyArray<HostView>) => void) => () => void;
}

type Opener<K extends SubscriptionKind> = (
  input: SubscriptionInput<K>,
  listener: SubscriptionListener<SubscriptionItem<K>>
) => () => void;

type PartialOpeners = { [K in SubscriptionKind]?: Opener<K> };

const runStream = <A>(
  stream: Stream.Stream<A, IpcError>,
  listener: SubscriptionListener<A>
): (() => void) => {
  let active = true;

  const fiber = Effect.runFork(
    stream.pipe(
      Stream.runForEach((item) =>
        Effect.sync(() => {
          if (active) listener.items([item]);
        })
      ),
      Effect.exit,
      Effect.tap((exit) =>
        Effect.sync(() => {
          if (!active) return;

          if (Exit.isSuccess(exit)) {
            listener.end?.(null);

            return;
          }

          const found = Cause.findError(exit.cause);
          const squashed = Cause.squash(exit.cause);

          listener.end?.(
            EffectResult.isSuccess(found)
              ? found.success
              : toIpcError(squashed instanceof Error ? squashed : String(squashed))
          );
        })
      )
    )
  );

  return () => {
    active = false;
    Effect.runFork(Fiber.interrupt(fiber));
  };
};

const withHost = <A, E extends TaggedFailure>(
  lookup: HostLookup,
  hostKey: string,
  open: (connection: RelayHostConnection) => Stream.Stream<A, E>,
  listener: SubscriptionListener<A>,
  mapError: (error: TaggedFailure) => IpcError = toIpcError
): (() => void) => {
  const connection = lookup(hostKey);

  if (connection === undefined) {
    queueMicrotask(() => listener.end?.({ code: "UnknownHost", message: `no Host "${hostKey}"` }));

    return () => {};
  }

  return runStream(open(connection).pipe(Stream.mapError(mapError)), listener);
};

const withLive = <A, E extends TaggedFailure>(
  lookup: HostLookup,
  hostKey: string,
  open: (live: LiveRelayHost) => Stream.Stream<A, E>,
  listener: SubscriptionListener<A>,
  mapError: (error: TaggedFailure) => IpcError = toIpcError
): (() => void) => {
  const connection = lookup(hostKey);

  if (connection === undefined) {
    queueMicrotask(() => listener.end?.({ code: "UnknownHost", message: `no Host "${hostKey}"` }));

    return () => {};
  }

  const live = connection.live();

  if (live === null) {
    queueMicrotask(() =>
      listener.end?.({ code: "NotConnected", message: `${hostKey} is not connected` })
    );

    return () => {};
  }

  return runStream(open(live).pipe(Stream.mapError(mapError)), listener);
};

const withCapLive = <A, E extends TaggedFailure>(
  lookup: HostLookup,
  hostKey: string,
  capability: Capability,
  open: (live: LiveRelayHost) => Stream.Stream<A, E>,
  listener: SubscriptionListener<A>,
  mapError: (error: TaggedFailure) => IpcError,
  emptyWhenUnsupported = false
): (() => void) =>
  withLive(
    lookup,
    hostKey,
    (live): Stream.Stream<A, E | Unsupported> =>
      live.capabilities.includes(capability)
        ? open(live)
        : emptyWhenUnsupported
          ? Stream.empty
          : Stream.fail(new Unsupported({ capability })),
    listener,
    mapError
  );

export const createFeedSubscriber = ({ lookup, subscribeHosts }: FeedRouterDeps) => {
  const openers: PartialOpeners = {
    hosts: (_input, listener) => subscribeHosts((views) => listener.items([views])),
    host: ({ hostKey }, listener) => withHost(lookup, hostKey, (c) => c.hostStream(), listener),
    session: ({ hostKey, sessionId, turnLimit }, listener) =>
      withHost(lookup, hostKey, (c) => c.sessionStream(sessionId, turnLimit ?? null), listener),
    "files.watch": ({ hostKey, root }, listener) =>
      withLive(lookup, hostKey, (s) => s.client["files.watch"]({ root }), listener),
    "files.watchFile": ({ hostKey, path }, listener) =>
      withLive(
        lookup,
        hostKey,
        (s) =>
          s.client["files.watchFile"]({ path }).pipe(
            Stream.map(({ path: p, version }) => ({
              path: p,
              version:
                version === null
                  ? null
                  : { mtimeMs: version.mtimeMs, size: version.size, hash: version.hash },
            }))
          ),
        listener
      ),
    usage: ({ hostKey }, listener) =>
      withLive(lookup, hostKey, (s) => s.client["usage.watch"]({}), listener),
    "harness.availability": ({ hostKey }, listener) =>
      withLive(lookup, hostKey, (s) => s.client["harness.watchAvailability"]({}), listener),
    continuity: ({ hostKey }, listener) =>
      withLive(lookup, hostKey, (s) => s.client["continuity.watch"]({}), listener),
    "plan-limits": ({ hostKey }, listener) =>
      withLive(
        lookup,
        hostKey,
        (s) =>
          s.client["usage.watch"]({}).pipe(
            Stream.filter((item) => !UsageStreamItem.guards.UsageChanged(item))
          ),
        listener
      ),
    "host.stats": ({ hostKey }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        "host.stats",
        (s) => s.client["host.stats.watch"]({}),
        listener,
        toIpcError,
        true
      ),
    "review.watchRiskSummary": ({ hostKey, summaryId }, listener) =>
      withLive(
        lookup,
        hostKey,
        (s) => s.client["review.watchRiskSummary"]({ summaryId }),
        listener
      ),
    constellation: ({ hostKey, ...payload }, listener) =>
      withLive(
        lookup,
        hostKey,
        (s) => s.client["constellation.subscribe"](payload),
        listener,
        constellationError
      ),
    "constellation.logbook": ({ hostKey, ...payload }, listener) =>
      withLive(
        lookup,
        hostKey,
        (s) => s.client["constellation.logbook.subscribe"](payload),
        listener,
        constellationError
      ),
    "git.commit": ({ hostKey, ...payload }, listener) =>
      withLive(lookup, hostKey, (s) => s.client["git.commit"](payload), listener),
    "git.watch": ({ hostKey, ...payload }, listener) =>
      withLive(lookup, hostKey, (s) => s.client["git.watch"](payload), listener),
    "git.sync": ({ hostKey, ...payload }, listener) =>
      withLive(lookup, hostKey, (s) => s.client["git.sync"](payload), listener),
    "commit.suggestMessage": ({ hostKey, ...payload }, listener) =>
      withLive(
        lookup,
        hostKey,
        (s) => s.client["commit.suggestMessage"](payload),
        listener,
        (e) =>
          Predicate.isTagged(e, "CommitMessageError") && Predicate.isString(e.reason)
            ? { code: e.reason, message: e.message }
            : toIpcError(e)
      ),
    "data.query.stream": ({ hostKey, ...input }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        DATA_CAPABILITY,
        (s) => s.client["data.query.stream"](input),
        listener,
        toDataIpcError
      ),
    "data.sources.watch": ({ hostKey, ...input }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        DATA_CAPABILITY,
        (s) => s.client["data.sources.watch"](input),
        listener,
        toDataIpcError,
        true
      ),
    "data.queryLog.watch": ({ hostKey, ...input }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        DATA_CAPABILITY,
        (s) => s.client["data.queryLog.watch"](input),
        listener,
        toDataIpcError,
        true
      ),
    "traces.watch": ({ hostKey, ...input }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        TRACES_CAPABILITY,
        (s) => s.client["traces.watch"](input),
        listener,
        toTracesIpcError
      ),
    "profiles.watch": ({ hostKey, ...input }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        TRACES_PROFILES_CAPABILITY,
        (s) => s.client["profiles.watch"](input),
        listener,
        toTracesIpcError
      ),
    "requests.watch": ({ hostKey, ...input }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        REQUESTS_CAPABILITY,
        (s) => s.client["requests.watch"](input),
        listener,
        toRequestsIpcError
      ),
    "requests.sendLog.watch": ({ hostKey, ...input }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        REQUESTS_CAPABILITY,
        (s) => s.client["requests.sendLog.watch"](input),
        listener,
        toRequestsIpcError
      ),
    "vulnerabilities.watch": ({ hostKey, ...input }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        input.checkout === undefined ? VULNERABILITIES_CAPABILITY : VULNERABILITY_BOOKS_CAPABILITY,
        (s) => s.client["vulnerabilities.watch"](input),
        listener,
        toVulnerabilitiesIpcError
      ),
    "exposure.watch": ({ hostKey, ...input }, listener) =>
      withCapLive(
        lookup,
        hostKey,
        EXPOSURE_CAPABILITY,
        (s) => s.client["exposure.watch"](input),
        listener,
        toExposureIpcError
      ),
  };

  return <K extends SubscriptionKind>(
    kind: K,
    input: SubscriptionInput<K>,
    listener: SubscriptionListener<SubscriptionItem<K>>
  ): (() => void) => {
    const opener = openers[kind];

    if (opener === undefined || SUBSCRIPTION_CLASSIFICATION[kind].web === "hidden") {
      queueMicrotask(() => listener.end?.(unsupportedError(kind)));

      return () => {};
    }

    return opener(input, listener);
  };
};
