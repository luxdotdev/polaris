/**
 * An `ExposureApi` over an in-memory snapshot, as the Daemon answers: the snapshot on watch, and
 * after a probe the Service's read routes answered and the snapshot sent again. `hold` keeps
 * every probe running, for the probing scene. It records the probes it was asked for.
 */
import type { ExposureService, ExposureSnapshot } from "@polaris/protocol";
import type { ExposureApi, Watch } from "../data/api.ts";
import { isRead } from "../model/routes.ts";

export interface FixtureApi extends ExposureApi {
  readonly probes: ReadonlyArray<{ readonly service: string; readonly environment: string | null }>;
  /** Sends a held environment's snapshot to its watchers. */
  readonly release: (environment: string) => void;
  /** Ends every watch with `error`, as a dropped connection does. */
  readonly drop: () => void;
}

export interface FixtureOptions {
  readonly hold?: boolean;
  readonly environments?: ReadonlyArray<string>;
  /** Each environment's origin for every Service, as its `<name>.origin` variable sets it. */
  readonly origins?: Readonly<Record<string, string>>;
  /** Environments whose snapshot waits for `release`. */
  readonly held?: ReadonlyArray<string>;
}

const inEnvironment = (
  snapshot: ExposureSnapshot,
  environment: string | null,
  origins: Readonly<Record<string, string>>
): ExposureSnapshot => {
  const origin = environment === null ? undefined : origins[environment];

  return origin === undefined
    ? snapshot
    : {
        ...snapshot,
        services: snapshot.services.map((s) => ({ ...s, origin, originSource: "environment" })),
      };
};

const probed = (service: ExposureService, at: number): ExposureService => ({
  ...service,
  probedAt: at,
  routes: service.routes.map((r) =>
    !isRead(r) || r.probe !== null
      ? r
      : {
          ...r,
          probe: {
            outcome: r.signIn === "required" ? "sign-in" : "open",
            status: r.signIn === "required" ? 401 : 200,
            url: `${service.origin ?? ""}${r.path}`,
            sendId: null,
            at,
          },
        }
  ),
});

export const fixtureExposureApi = (
  initial: ExposureSnapshot,
  options: FixtureOptions = {}
): FixtureApi => {
  let current = initial;
  const watchers = new Map<Watch<ExposureSnapshot>, string | null>();
  const probes: Array<{ service: string; environment: string | null }> = [];
  const held = new Set(options.held ?? []);
  const origins = options.origins ?? {};

  const send = (on: Watch<ExposureSnapshot>, env: string | null) =>
    on.next(inEnvironment(current, env, origins));

  return {
    probes,
    release: (environment) => {
      held.delete(environment);

      for (const [on, env] of watchers) if (env === environment) send(on, env);
    },
    drop: () => {
      for (const on of watchers.keys())
        on.end?.({ code: "Disconnected", message: "The connection closed" });
      watchers.clear();
    },
    watch: (_, environment, on) => {
      watchers.set(on, environment);

      if (environment === null || !held.has(environment))
        queueMicrotask(() => send(on, environment));

      return () => void watchers.delete(on);
    },
    environments: (_, on) => {
      queueMicrotask(() => on.next(options.environments ?? ["staging"]));

      return () => undefined;
    },
    probe: async (_, id, environment) => {
      probes.push({ service: id, environment });

      if (options.hold === true) return new Promise(() => undefined);
      const found = current.services.find((s) => s.id === id);

      if (found === undefined)
        return { ok: false, error: { code: "E-NOT-FOUND", message: "No such service" } };
      const next = probed(found, Date.now());

      current = { ...current, services: current.services.map((s) => (s.id === id ? next : s)) };

      for (const [on, env] of watchers) send(on, env);

      return { ok: true, value: next };
    },
  };
};
