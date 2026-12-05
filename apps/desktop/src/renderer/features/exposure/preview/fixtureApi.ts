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
}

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
  options: { readonly hold?: boolean; readonly environments?: ReadonlyArray<string> } = {}
): FixtureApi => {
  let current = initial;
  const watchers = new Set<Watch<ExposureSnapshot>>();
  const probes: Array<{ service: string; environment: string | null }> = [];

  return {
    probes,
    watch: (_, __, on) => {
      watchers.add(on);
      queueMicrotask(() => on.next(current));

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

      for (const w of watchers) w.next(current);

      return { ok: true, value: next };
    },
  };
};
