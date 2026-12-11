/**
 * Probing a Service (06-8, ADR 0145): one machine per Service, environment and connection epoch,
 * kept outside the view, so a probe answers only where it was sent; and the pure view of the
 * header, the rows and the sidebar while it runs.
 */
import type { ExposureRoute, ExposureService } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { Data, Option } from "effect";
import { useSyncExternalStore } from "react";
import { createMachine, type SnapshotFrom, types } from "xstate";
import { isRead, routeKey } from "./routes.ts";
import { type ExposureAt, atKey } from "./store.ts";

/** Each read route's last answer (`probe.at`, by the Host's clock) when the probe went out. */
export type ProbeBefore = Readonly<Record<string, number | null>>;

export interface ProbeContext {
  readonly attempt: number;
  readonly before: ProbeBefore;
  readonly error: string | null;
}

export const probeMachine = createMachine({
  id: "exposure-probe",
  schemas: {
    context: types<ProbeContext>(),
    events: {
      probe: types<{ readonly attempt: number; readonly before: ProbeBefore }>(),
      answer: types<{ readonly attempt: number }>(),
      refuse: types<{ readonly attempt: number; readonly message: string }>(),
    },
  },
  context: { attempt: 0, before: {}, error: null },
  initial: "idle",
  states: {
    idle: {
      on: {
        probe: ({ event }) => ({
          target: "probing",
          context: { attempt: event.attempt, before: event.before, error: null },
        }),
      },
    },
    probing: {
      on: {
        answer: ({ context, event }) =>
          event.attempt === context.attempt
            ? { target: "idle", context: { ...context, before: {} } }
            : undefined,
        refuse: ({ context, event }) =>
          event.attempt === context.attempt
            ? { target: "refused", context: { ...context, before: {}, error: event.message } }
            : undefined,
      },
    },
    refused: {
      on: {
        probe: ({ event }) => ({
          target: "probing",
          context: { attempt: event.attempt, before: event.before, error: null },
        }),
      },
    },
  },
});

export type ProbeSnapshot = SnapshotFrom<typeof probeMachine>;

const probes = createMachineStore(probeMachine);

let attempts = 0;

/** Where a probe goes: the Service in one environment, over one connection. */
export interface ProbeTarget {
  readonly at: ExposureAt;
  readonly service: string;
  readonly environment: string | null;
  readonly epoch: number;
}

export const probeKey = (t: ProbeTarget) =>
  [atKey(t.at), t.service, t.environment ?? "", String(t.epoch)].join("\u0000");

/** The target's snapshot now, outside React (the Tear model reads it). */
export const probeSnapshot = (target: ProbeTarget): ProbeSnapshot => probes.get(probeKey(target));

const beforeOf = (service: ExposureService): ProbeBefore =>
  Object.fromEntries(service.routes.map((r) => [routeKey(r), r.probe?.at ?? null]));

export type ProbeCall = () => Promise<
  { readonly ok: true } | { readonly ok: false; readonly message: string }
>;

/** Sends one probe unless one is out for the same target; its answer lands only on that target. */
export const runProbe = async (target: ProbeTarget, service: ExposureService, call: ProbeCall) => {
  const key = probeKey(target);
  const attempt = ++attempts;

  if (!probes.send(key, { type: "probe", attempt, before: beforeOf(service) })) return;

  // A call that throws before it returns a promise ends the probe too.
  const result = await (async () => {
    try {
      return await call();
    } catch (cause) {
      return {
        ok: false as const,
        message: cause instanceof Error ? cause.message : String(cause),
      };
    }
  })();

  probes.send(
    key,
    result.ok ? { type: "answer", attempt } : { type: "refuse", attempt, message: result.message }
  );
};

/** Tests share the store. */
export const resetProbes = () => probes.clear();

export type ProbeOff = "no-routes" | "away" | "switching" | "no-origin";

export type ProbeView = Data.TaggedEnum<{
  /** Nothing can be probed now; a probe still out or its refusal says nothing either. */
  Off: { readonly reason: ProbeOff };
  Ready: { readonly refusal: Option.Option<string> };
  Probing: { readonly before: ProbeBefore };
}>;

export const ProbeView = Data.taggedEnum<ProbeView>();

export interface ProbeInput {
  readonly probe: ProbeSnapshot["value"];
  readonly context: ProbeContext;
  readonly away: boolean;
  /** The chosen environment's snapshot has arrived. */
  readonly current: boolean;
  readonly hasOrigin: boolean;
  /** The Service's last scan found routes; with none there is nothing to probe. */
  readonly hasRoutes: boolean;
}

const offReason = ({ away, current, hasOrigin, hasRoutes }: ProbeInput): ProbeOff | null => {
  if (!hasRoutes) return "no-routes";

  if (away) return "away";

  if (!current) return "switching";

  return hasOrigin ? null : "no-origin";
};

export const probeViewOf = (input: ProbeInput): ProbeView => {
  const off = offReason(input);

  if (off !== null) return ProbeView.Off({ reason: off });

  if (input.probe === "probing") return ProbeView.Probing({ before: input.context.before });

  return ProbeView.Ready({
    refusal: input.probe === "refused" ? Option.fromNullishOr(input.context.error) : Option.none(),
  });
};

/** A read route the running probe hasn't answered yet: its answer is the one it had before. */
export const isQueued = (view: ProbeView, route: ExposureRoute) =>
  ProbeView.$is("Probing")(view) &&
  isRead(route) &&
  (route.probe?.at ?? null) === (view.before[routeKey(route)] ?? null);

/** Where the panel stands: the Workspace's checkout, its environment and connection. */
export interface ProbeScene {
  readonly at: ExposureAt;
  readonly environment: string | null;
  readonly epoch: number;
  readonly away: boolean;
  readonly current: boolean;
}

export const targetOf = (scene: ProbeScene, service: string): ProbeTarget => ({
  at: scene.at,
  service,
  environment: scene.environment,
  epoch: scene.epoch,
});

const viewFrom = (snapshot: ProbeSnapshot, scene: ProbeScene, service: ExposureService) =>
  probeViewOf({
    probe: snapshot.value,
    context: snapshot.context,
    away: scene.away,
    current: scene.current,
    hasOrigin: service.origin !== null,
    hasRoutes: service.routes.length > 0,
  });

const viewIn = (scene: ProbeScene, service: ExposureService) =>
  viewFrom(probes.get(probeKey(targetOf(scene, service.id))), scene, service);

export const useProbeView = (scene: ProbeScene, service: ExposureService): ProbeView => {
  const key = probeKey(targetOf(scene, service.id));
  const snapshot = useSyncExternalStore(probes.subscribe, () => probes.get(key));

  return viewFrom(snapshot, scene, service);
};

/** The Services whose probe is running, as each one's panel would say it. */
export const useProbingServices = (
  scene: ProbeScene,
  services: ReadonlyArray<ExposureService>
): ReadonlySet<string> => {
  const joined = useSyncExternalStore(probes.subscribe, () =>
    services
      .flatMap((s) => (ProbeView.$is("Probing")(viewIn(scene, s)) ? [s.id] : []))
      .join("\u0000")
  );

  return new Set(joined === "" ? [] : joined.split("\u0000"));
};
