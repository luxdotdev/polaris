/**
 * Exposure over the Daemon's Requests and Origin Approvals: scans a checkout on demand, keeps
 * each Service's latest probe in memory, and re-sends the snapshot after code or a probe changes.
 */
import { realpath } from "node:fs/promises";
import {
  ExposureError,
  type ExposureService,
  type ExposureSnapshot,
  type RouteProbe,
} from "@polaris/protocol";
import { Clock, Duration, Effect, Layer, PubSub, Stream } from "effect";
import { FileSearch } from "../files/FileSearch.ts";
import {
  originLocality,
  parseOrigin,
  type LocalityProbes,
} from "../requests/approvals/locality.ts";
import { OriginApprovals } from "../requests/approvals/service.ts";
import { scopeAllows } from "../requests/approvals/store.ts";
import { RequestSends } from "../requests/sendsService.ts";
import { loadAstGrep } from "../rules/patterns/native.ts";
import { probeService, routeKey, type ProbeDeps } from "./probe.ts";
import { affectsScan, scanCheckout } from "./scan/index.ts";
import { Exposure } from "./service.ts";

/** Quiet time after the last relevant change before a watch rescans. */
export const EXPOSURE_SETTLE_MS = 300;

export interface ExposureOptions {
  readonly probes?: LocalityProbes;
  readonly settleMs?: number;
  readonly budgetMs?: number;
}

interface Probed {
  readonly at: number;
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

    if (last === undefined) return service;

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
  JSON.stringify(a.services) === JSON.stringify(b.services);

export const exposureLayer = (options: ExposureOptions = {}) =>
  Layer.effect(
    Exposure,
    Effect.gen(function* () {
      const sends = yield* RequestSends;
      const approvals = yield* OriginApprovals;
      const search = yield* FileSearch;
      const probed = new Map<string, Map<string, Probed>>();
      const changes = yield* PubSub.sliding<string>(64);
      yield* Effect.addFinalizer(() => PubSub.shutdown(changes));

      const rootOf = (checkout: string) =>
        Effect.tryPromise({ try: () => realpath(checkout), catch: unavailable });

      const scan = (root: string) =>
        Effect.tryPromise({
          try: async () => scanCheckout(await loadAstGrep(), root),
          catch: unavailable,
        });

      const snapshotOf = (root: string, services: ReadonlyArray<ExposureService>) =>
        Effect.map(Clock.currentTimeMillis, (scannedAt) => ({
          services: withProbes(services, probed.get(root)),
          scannedAt,
        }));

      const userMay: ProbeDeps["userMay"] = (origin) =>
        Effect.gen(function* () {
          const parsed = parseOrigin(origin);

          if (parsed === undefined) return false;

          if ((yield* Effect.promise(() => originLocality(parsed, options.probes))) === "local")
            return true;
          const rules = yield* approvals.rules.pipe(Effect.orElseSucceed(() => []));

          return scopeAllows(rules.find((rule) => rule.origin === parsed.origin)?.scope, false);
        });

      const deps: ProbeDeps = {
        sends,
        userMay,
        ...(options.budgetMs === undefined ? undefined : { budgetMs: options.budgetMs }),
      };

      const snapshot = (checkout: string) =>
        Effect.flatMap(rootOf(checkout), (root) =>
          Effect.flatMap(scan(root), (services) => snapshotOf(root, services))
        );

      const probe = Effect.fn("Exposure.probeService")(function* (
        checkout: string,
        id: string,
        by: Parameters<Exposure["Service"]["probe"]>[2]
      ) {
        const root = yield* rootOf(checkout);
        const services = yield* scan(root);
        const service = services.find((candidate) => candidate.id === id);

        if (service === undefined)
          return yield* new ExposureError({
            code: "E-NOT-FOUND",
            message: `No Service "${id}" in this checkout.`,
            fix: `Use one of: ${services.map((candidate) => candidate.id).join(", ") || "(none found)"}.`,
          });

        const report = yield* probeService(deps, checkout, service, by);
        const at = yield* Clock.currentTimeMillis;
        const byService = probed.get(root) ?? new Map<string, Probed>();
        byService.set(id, { at, results: report.results });
        probed.set(root, byService);
        yield* PubSub.publish(changes, root);
        const [merged] = withProbes([service], byService);

        return { service: merged ?? service, approval: report.approval };
      });

      const watch = (checkout: string) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const root = yield* rootOf(checkout);
            const probes = yield* PubSub.subscribe(changes);
            let services = yield* scan(root);
            const first = yield* snapshotOf(root, services);

            const rescans = search.watch(root).pipe(
              Stream.mapError(unavailable),
              Stream.filter((batch) => batch.some((change) => affectsScan(change.path))),
              Stream.debounce(Duration.millis(options.settleMs ?? EXPOSURE_SETTLE_MS)),
              Stream.mapEffect(() =>
                Effect.map(scan(root), (next) => {
                  services = next;
                })
              )
            );

            const probesHere = Stream.fromSubscription(probes).pipe(
              Stream.filter((changed) => changed === root),
              Stream.as(undefined)
            );

            const updates = Stream.merge(rescans, probesHere).pipe(
              Stream.mapEffect(() => Effect.suspend(() => snapshotOf(root, services)))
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
