/**
 * Live Harness facts per Host: availability (`harness.watchAvailability`) and
 * Plan Limits (`usage.watch`), each one shared feed per Host while any view
 * needs it, and Models (`harness.models`), asked once per Host and Harness
 * until the user refreshes.
 */
import type { HarnessKind, PlanEvidence } from "@polaris/protocol";
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { HostView, IpcError, Plain } from "../../../shared/api.ts";
import { useApp } from "../../shell/hooks.ts";
import { feedRefused, hasClientCapability, polaris } from "../bridge.ts";
import { applyPlanEvidenceChange, applyPlanLimitChange } from "@polaris/protocol";
import { type LimitData, withoutCodexBar } from "./model/limits.ts";
import {
  fetchModels,
  listingKey,
  listings,
  modelsStateOf,
  NOT_ASKED,
  resetListings,
} from "./listings.ts";
import { type AvailabilityCheck, availabilityCheckOf } from "./model/check.ts";
import { type AvailabilityReport, type HarnessOption, harnessOptions } from "./model/options.ts";

interface LiveState {
  readonly reports: Readonly<Record<string, AvailabilityReport>>;
  readonly limits: Readonly<Record<string, ReadonlyArray<LimitData>>>;
  /** The newest named plan per account; it outlives the windows, and CodexBar's switch (ADR 0130). */
  readonly plans: Readonly<Record<string, ReadonlyArray<Plain<PlanEvidence>>>>;
  /** Hosts whose CodexBar switch is confirmed off. */
  readonly codexBarOff: Readonly<Record<string, boolean>>;
}

const NOTHING: LiveState = { reports: {}, limits: {}, plans: {}, codexBarOff: {} };

const live = createStore<LiveState>(() => NOTHING);

interface Held {
  refs: number;
  close: () => void;
}

type FeedEnd = (error: IpcError | null) => void;

const feeds = new Map<string, Held>();

/** Reopens waiting out REOPEN_MS, so a reset can cancel them. */
const reopening = new Set<ReturnType<typeof setTimeout>>();

/** A held feed that ended (its connection dropped before or after it opened) opens again after this. */
const REOPEN_MS = 1_000;

/**
 * Keeps a feed open while any view holds it; the last release closes it. `open` gets a
 * callback for the feed's end. A dropped feed reopens, a refused one stays closed.
 */
const hold = (key: string, open: (ended: FeedEnd) => () => void) => {
  const existing = feeds.get(key);

  if (existing !== undefined) existing.refs++;
  else {
    const held: Held = { refs: 1, close: () => undefined };

    const start = () => {
      held.close = open((error) => {
        if (feeds.get(key) !== held || feedRefused(error)) return;

        const timer = setTimeout(() => {
          reopening.delete(timer);

          if (feeds.get(key) === held) start();
        }, REOPEN_MS);

        reopening.add(timer);
      });
    };

    feeds.set(key, held);
    start();
  }

  return () => {
    const held = feeds.get(key);

    if (held === undefined || --held.refs > 0) return;
    feeds.delete(key);
    held.close();
  };
};

const setReport = (hostKey: string, report: AvailabilityReport) =>
  live.setState((s) => ({ reports: { ...s.reports, [hostKey]: report } }));

/**
 * The watch, plus a plain ask: a watch whose first attempt was interrupted before its first
 * report can hang on some connections (see FX-settings report), and the ask always answers.
 */
const openAvailability = (hostKey: string) => (ended: FeedEnd) => {
  let open = true;

  void polaris()
    .request("harness.availability", { hostKey, refresh: false })
    .then((result) => {
      if (open && result.ok) setReport(hostKey, result.value);
    });

  if (!hasClientCapability("localHostRpcs"))
    return () => {
      open = false;
    };

  const close = polaris().subscribe(
    "harness.availability",
    { hostKey },
    { items: (items) => items.forEach((report) => setReport(hostKey, report)), end: ended }
  );

  return () => {
    open = false;
    close();
  };
};

const openLimits = (hostKey: string) => (ended: FeedEnd) =>
  polaris().subscribe(
    "plan-limits",
    { hostKey },
    {
      end: ended,
      items: (items) =>
        live.setState((s) => ({
          limits: {
            ...s.limits,
            [hostKey]: withoutCodexBar(
              items.reduce(applyPlanLimitChange, s.limits[hostKey] ?? []),
              s.codexBarOff[hostKey] === true
            ),
          },
          plans: {
            ...s.plans,
            [hostKey]: items.reduce(applyPlanEvidenceChange, s.plans[hostKey] ?? []),
          },
        })),
    }
  );

/** What the Host confirmed for its CodexBar switch; off drops its CodexBar readings at once. */
export const setCodexBarOff = (hostKey: string, off: boolean) =>
  live.setState((s) => ({
    codexBarOff: { ...s.codexBarOff, [hostKey]: off },
    limits: { ...s.limits, [hostKey]: withoutCodexBar(s.limits[hostKey] ?? [], off) },
  }));

const keepKeys = <A>(perHost: Readonly<Record<string, A>>, hostKeys: ReadonlySet<string>) =>
  Object.fromEntries(Object.entries(perHost).filter(([hostKey]) => hostKeys.has(hostKey)));

/** Forgets every other Host's Plan Limits, plans and CodexBar switch. */
export const keepPlanLimitHosts = (hostKeys: ReadonlySet<string>) =>
  live.setState((s) => ({
    limits: keepKeys(s.limits, hostKeys),
    plans: keepKeys(s.plans, hostKeys),
    codexBarOff: keepKeys(s.codexBarOff, hostKeys),
  }));

const useHostView = (hostKey: string): HostView | undefined =>
  useApp((s) => s.hosts.find((h) => h.key === hostKey));

const has = (host: HostView | undefined, capability: string) =>
  host?.status.capabilities.some((c) => c === capability) ?? false;

/** Probes the Host's Harnesses again (after a sign-in, or on request); why it failed, or null. */
export const refreshAvailability = async (hostKey: string): Promise<string | null> => {
  const result = await polaris().request("harness.availability", { hostKey, refresh: true });

  if (!result.ok) return result.error.message;
  setReport(hostKey, result.value);

  return null;
};

export interface Availability {
  readonly options: ReadonlyArray<HarnessOption>;
  /** Still waiting for the Host's first report. */
  readonly loading: boolean;
  /** Whether the report is in, still out, or can't come (not connected, an older Daemon). */
  readonly check: AvailabilityCheck;
  /** Asks again; resolves to why it failed, or null. */
  readonly refresh: () => Promise<string | null>;
}

/** A Host's Harnesses, live; without the capability, its drivers (status unknown). */
export const useAvailability = (hostKey: string): Availability => {
  const host = useHostView(hostKey);
  const connected = host?.status.state === "connected";
  const canWatch = connected && has(host, "harness.availability");
  const report = useStore(live, (s) => s.reports[hostKey]);

  useEffect(() => {
    return canWatch ? hold(`availability:${hostKey}`, openAvailability(hostKey)) : undefined;
  }, [canWatch, hostKey]);

  return {
    options: harnessOptions(canWatch ? (report ?? null) : null, host?.status.capabilities ?? []),
    loading: canWatch && report === undefined,
    check: availabilityCheckOf({ canWatch, reported: report !== undefined }),
    refresh: () => refreshAvailability(hostKey),
  };
};

const NO_REPORTS: Readonly<Record<string, AvailabilityReport>> = {};

/**
 * The raw reports (versions, sign-in argv) of several Hosts, live, for Settings → Harnesses;
 * pass only Hosts that are connected with `harness.availability`. Missing until the first report.
 */
export const useAvailabilityReports = (
  hostKeys: ReadonlyArray<string>
): Readonly<Record<string, AvailabilityReport>> => {
  const joined = hostKeys.join("\u0000");

  useEffect(() => {
    const keys = joined === "" ? [] : joined.split("\u0000");
    const releases = keys.map((k) => hold(`availability:${k}`, openAvailability(k)));

    return () => {
      for (const release of releases) release();
    };
  }, [joined]);

  return useStore(live, (s) => s.reports) ?? NO_REPORTS;
};

/** A Harness's `connectedProviders` on a Host (fx), live; null until reported or for others. */
export const useConnectedProviders = (
  hostKey: string,
  harness: string
): ReadonlyArray<string> | null => {
  useAvailability(hostKey);

  return useStore(
    live,
    (s) =>
      s.reports[hostKey]?.harnesses.find((h) => h.harness === harness)?.connectedProviders ?? null
  );
};

const NO_LIMITS: ReadonlyArray<LimitData> = [];

/** A Host's Plan Limits, live (capability `usage`); empty where the Daemon has none. */
export const usePlanLimits = (hostKey: string): ReadonlyArray<LimitData> => {
  const host = useHostView(hostKey);

  const canWatch =
    hasClientCapability("localHostRpcs") &&
    host?.status.state === "connected" &&
    has(host, "usage");

  useEffect(() => {
    return canWatch ? hold(`limits:${hostKey}`, openLimits(hostKey)) : undefined;
  }, [canWatch, hostKey]);

  return useStore(live, (s) => s.limits[hostKey]) ?? NO_LIMITS;
};

const NO_PLANS: ReadonlyArray<Plain<PlanEvidence>> = [];

/** The Host's named plans, from the feed `usePlanLimits` holds; empty from an older Daemon. */
export const usePlanEvidence = (hostKey: string): ReadonlyArray<Plain<PlanEvidence>> =>
  useStore(live, (s) => s.plans[hostKey]) ?? NO_PLANS;

/** Session States in which a Harness is running a Turn, and so refreshing its Plan Limits. */
const RUNNING: ReadonlySet<string> = new Set(["starting", "working", "needs-you"]);

/**
 * Whether a session of `harness` is running on `hostKey` (on any Host when null): only then
 * does a fresh Plan Limit read "live" (`limitAge`).
 */
export const useHarnessRunning = (hostKey: string | null, harness: HarnessKind): boolean =>
  useApp((s) =>
    Object.entries(s.hostModels).some(
      ([key, model]) =>
        (hostKey === null || key === hostKey) &&
        [...model.sessions.values()].some(
          (e) => e.session.harness === harness && RUNNING.has(e.session.state)
        )
    )
  );

/** The Harnesses with a session running on any Host, e.g. for Settings → Usage's Plan Limits. */
export const useRunningHarnesses = (): ReadonlySet<string> => {
  const joined = useApp((s) =>
    [
      ...new Set(
        Object.values(s.hostModels).flatMap((model) =>
          [...model.sessions.values()].flatMap((e) =>
            RUNNING.has(e.session.state) ? [e.session.harness] : []
          )
        )
      ),
    ]
      .sort()
      .join("\u0000")
  );

  return new Set(joined === "" ? [] : joined.split("\u0000"));
};

/** Cached Models, with `load` on demand or `refresh` to ask the Harness again. */
export const useHarnessModels = (
  hostKey: string,
  harness: HarnessKind,
  enabled: boolean | "cached" = true
) => {
  const key = listingKey(hostKey, harness);
  const entry = useStore(listings, (s) => s[key]);

  useEffect(() => {
    if (enabled === true) void fetchModels(hostKey, harness, false);
  }, [enabled, hostKey, harness]);

  const asked = enabled === true || entry !== undefined;

  return {
    ...(enabled === false || !asked ? NOT_ASKED : modelsStateOf(entry)),
    /** The listing as the picker's Models list reads it (`model/listing.ts`). */
    entry: enabled === false ? undefined : entry,
    load: () => void fetchModels(hostKey, harness, false),
    refresh: () => void fetchModels(hostKey, harness, true),
  };
};

/** For tests: closes every held feed, cancels pending reopens and forgets every report. */
export const resetLive = () => {
  for (const timer of reopening) clearTimeout(timer);
  reopening.clear();

  for (const held of feeds.values()) held.close();
  feeds.clear();
  live.setState(NOTHING);
  resetListings();
};
