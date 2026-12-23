/**
 * Exposure over the Daemon's Requests (whose gate holds agents' probes): scans a checkout on demand, keeps
 * each Service's latest probe in memory, and re-sends the snapshot after code or a probe changes.
 */
import { realpath } from "node:fs/promises";
import {
  ExposureError,
  type ExposureService,
  type ExposureSnapshot,
  type RouteProbe,
} from "@polaris/protocol";
import { Clock, Duration, Effect, Layer, PubSub, Queue, Result, Semaphore, Stream } from "effect";
import { FileSearch } from "../files/FileSearch.ts";
import { subscribeDirectoryChanges } from "../files/watch.ts";
import { RequestSends } from "../requests/sendsService.ts";
import { probeService, routeKey, type ProbeDeps } from "./probe.ts";
import { environmentLookup } from "./scan/environment.ts";
import {
  affectsScan,
  SCAN_LIMITS,
  scanCheckout,
  type EnvironmentOf,
  type Scanned,
} from "./scan/index.ts";
import { childExtractor } from "./scan/extractor.ts";
import { Exposure } from "./service.ts";

/** One scan at a time across the Daemon, so at most one extraction worker runs at once. */
const SCANS = Semaphore.makeUnsafe(1);

/**
 * One scan, interruptible: an interruption aborts it and waits until it has settled, so the
 * permit around it is held for as long as any of its work runs.
 */
const settledScan = (root: string, environmentOf: EnvironmentOf) =>
  Effect.uninterruptibleMask((restore) => {
    const controller = new AbortController();

    const settled = scanCheckout(
      root,
      environmentOf,
      SCAN_LIMITS,
      childExtractor(),
      controller.signal
    ).then(
      (scanned) => Result.succeed(scanned),
      (cause: unknown) => Result.fail(unavailable(cause))
    );

    return restore(Effect.promise(() => settled)).pipe(
      Effect.onInterrupt(() =>
        Effect.promise(() => {
          controller.abort(new Error("the scan was abandoned"));

          return settled;
        })
      ),
      Effect.flatMap(Effect.fromResult)
    );
  });

/** Quiet time after the last relevant change before a watch rescans. */
export const EXPOSURE_SETTLE_MS = 300;

export interface ExposureOptions {
  readonly settleMs?: number;
  readonly budgetMs?: number;
}

interface Probed {
  readonly at: number;
  /** Where these results came from: a result is only ever shown for the origin it probed. */
  readonly origin: string | null;
  readonly results: ReadonlyMap<string, RouteProbe>;
}

const unavailable = (cause: unknown) =>
  new ExposureError({
    code: "E-EXPOSURE-UNAVAILABLE",
    message: `Exposure couldn't read the checkout: ${cause instanceof Error ? cause.message : String(cause)}`,
    fix: "Check that the Agent Session's checkout still exists, then try again.",
  });

const withProbes = (
  services: ReadonlyArray<ExposureService>,
  probed: ReadonlyMap<string, Probed> | undefined
) =>
  services.map((service): ExposureService => {
    const last = probed?.get(service.id);

    // Results for another origin aren't shown; they stay, since a watch may hold an older scan.
    if (last === undefined || last.origin !== service.origin) return service;

    return {
      ...service,
      probedAt: last.at,
      routes: service.routes.map((route) => ({
        ...route,
        probe: last.results.get(routeKey(route)) ?? null,
      })),
    };
  });

const sameSnapshot = (a: ExposureSnapshot, b: ExposureSnapshot) =>
  a.listingTruncated === b.listingTruncated &&
  JSON.stringify(a.services) === JSON.stringify(b.services);

export const exposureLayer = (options: ExposureOptions = {}) =>
  Layer.effect(
    Exposure,
    Effect.gen(function* () {
      const sends = yield* RequestSends;
      const search = yield* FileSearch;
      const probed = new Map<string, Map<string, Probed>>();
      const changes = yield* PubSub.sliding<string>(64);
      yield* Effect.addFinalizer(() => PubSub.shutdown(changes));

      const rootOf = (checkout: string) =>
        Effect.tryPromise({ try: () => realpath(checkout), catch: unavailable });

      const scan = (root: string, environment: string | undefined) =>
        Effect.tryPromise({
          try: () => environmentLookup(root, environment),
          catch: unavailable,
        }).pipe(
          Effect.flatMap(Effect.fromResult),
          Effect.flatMap((environmentOf) => SCANS.withPermits(1)(settledScan(root, environmentOf)))
        );

      /** Probes are kept per checkout and environment: local and staging answer differently. */
      const probesKey = (root: string, environment: string | undefined) =>
        `${root}\u0000${environment ?? ""}`;

      const snapshotOf = (key: string, scanned: Scanned) =>
        Effect.map(Clock.currentTimeMillis, (scannedAt) => ({
          services: withProbes(scanned.services, probed.get(key)),
          listingTruncated: scanned.listingTruncated,
          scannedAt,
        }));

      const deps: ProbeDeps = {
        sends,
        ...(options.budgetMs === undefined ? undefined : { budgetMs: options.budgetMs }),
      };

      const snapshot = (checkout: string, environment?: string) =>
        Effect.flatMap(rootOf(checkout), (root) =>
          Effect.flatMap(scan(root, environment), (scanned) =>
            snapshotOf(probesKey(root, environment), scanned)
          )
        );

      const probe = Effect.fn("Exposure.probeService")(function* (
        checkout: string,
        id: string,
        by: Parameters<Exposure["Service"]["probe"]>[2],
        environment?: string
      ) {
        const root = yield* rootOf(checkout);
        const key = probesKey(root, environment);
        const { services } = yield* scan(root, environment);
        const service = services.find((candidate) => candidate.id === id);

        if (service === undefined)
          return yield* new ExposureError({
            code: "E-NOT-FOUND",
            message: `No Service "${id}" in this checkout.`,
            fix: `Use one of: ${services.map((candidate) => candidate.id).join(", ") || "(none found)"}.`,
          });

        const report = yield* probeService(deps, checkout, service, by, environment);
        const at = yield* Clock.currentTimeMillis;
        const byService = probed.get(key) ?? new Map<string, Probed>();
        byService.set(id, { at, origin: service.origin, results: report.results });
        probed.set(key, byService);
        yield* PubSub.publish(changes, key);
        const [merged] = withProbes([service], byService);

        return { service: merged ?? service, approval: report.approval };
      });

      const watch = (checkout: string, environment?: string) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const root = yield* rootOf(checkout);
            const key = probesKey(root, environment);
            const probes = yield* PubSub.subscribe(changes);
            let scanned = yield* scan(root, environment);
            const first = yield* snapshotOf(key, scanned);
            const envFiles = yield* Queue.sliding<void>(1);

            // Either watch names only the root when a change was dropped (ENG-1748).
            const mayAffect = (path: string) => path === root || affectsScan(path);

            // Env files are often gitignored, so the tree watch may not see them; watch the root's.
            const close = subscribeDirectoryChanges(root, (path) => {
              if (mayAffect(path)) Queue.offerUnsafe(envFiles, undefined);
            });

            yield* Effect.addFinalizer(() => Effect.sync(close));

            const tree = search.watch(root).pipe(
              Stream.mapError(unavailable),
              Stream.filter((batch) => batch.some((change) => mayAffect(change.path))),
              Stream.as(undefined)
            );

            const rescans = Stream.merge(tree, Stream.fromQueue(envFiles)).pipe(
              Stream.debounce(Duration.millis(options.settleMs ?? EXPOSURE_SETTLE_MS)),
              Stream.mapEffect(() =>
                Effect.map(scan(root, environment), (next) => {
                  scanned = next;
                })
              )
            );

            const probesHere = Stream.fromSubscription(probes).pipe(
              Stream.filter((changed) => changed === key),
              Stream.as(undefined)
            );

            const updates = Stream.merge(rescans, probesHere).pipe(
              Stream.mapEffect(() => Effect.suspend(() => snapshotOf(key, scanned)))
            );

            return Stream.concat(Stream.succeed(first), updates).pipe(
              Stream.changesWith(sameSnapshot)
            );
          })
        );

      return Exposure.of({ snapshot, watch, probe });
    })
  );

/** What the Daemon runs: the real listener-owner lookup behind Local Origins. */
export const ExposureLive = exposureLayer();
