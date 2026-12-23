/**
 * Usage and Plan Limits across every Host that reports them (capability
 * `usage`): `usage.query` for the chosen range, priced in main, and
 * `usage.watch` for Plan Limits (every known one first) and indexing passes
 * (`model/indexing.ts`): a short pass re-queries after a quiet moment, a long
 * pass shows "Indexing usage…" and re-queries when it ends. Opening the page subscribes
 * `usage.watch` afresh (`feeds.ts` doesn't share it), which asks each Daemon for a refresh.
 */
import { Match } from "effect";
import { applyPlanLimitChange } from "@polaris/protocol";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { Capability } from "@polaris/protocol";
import type { HostView, RequestOutput } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { usageChangeAction } from "../model/indexing.ts";
import { withoutCodexBar } from "../../harness/index.ts";
import {
  codexBarOffAt,
  codexBarStore,
  flipCodexBar,
  showCodexBar,
  useCodexBarSettings,
} from "../codexBar.ts";
import {
  type CodexBarSwitch,
  codexBarSwitches,
  type HostUsage,
  scopeOf,
  type UsageScope,
} from "../model/byHost.ts";
import type { Limit } from "../model/planLimits.ts";
import { type Bucket, type RangeDays, rangeWindow } from "../model/usage.ts";
import {
  feedChanged,
  feedHeard,
  feedSeen,
  HostQuery,
  hostQueryOf,
  NO_QUERIES,
  pendingAsk,
  queryAnswered,
  queryFor,
  type UsageQueries,
} from "./usageQueries.ts";

type PerHost<A> = Readonly<Record<string, A>>;

/** Usage changes while an Agent Session works; re-querying on each would be wasteful. */
const REQUERY_MS = 5_000;

const joinKeys = (keys: ReadonlyArray<string>) => keys.join("\u0000");

const splitKeys = (joined: string) => (joined === "" ? [] : joined.split("\u0000"));

const priced = (view: RequestOutput<"usage.query">): ReadonlyArray<Bucket> =>
  view.report.buckets.map((bucket, i) => {
    const estimate = view.estimates[i];

    if (estimate === undefined) return bucket;
    const { hour, harness, model, sessionId, tokens, reportedCost, longContext } = bucket;

    return { hour, harness, model, sessionId, tokens, reportedCost, longContext, estimate };
  });

/** Every Host together (`hostCount` Hosts report Usage), and each Host on its own for the Host filter. */
export interface UsageData extends UsageScope {
  readonly hosts: ReadonlyArray<HostUsage>;
  /** Each Host's query for the range on show: loading, failed, or answered. */
  readonly queries: Readonly<Record<string, HostQuery>>;
  /** Hosts heard from since the page opened, for any range: their Plan Limits are in. */
  readonly heard: Readonly<Record<string, true>>;
  /** "Read limits from CodexBar", one per Host where CodexBar is found. */
  readonly codexbar: ReadonlyArray<CodexBarSwitch>;
  readonly setCodexbar: (hostKey: string, enabled: boolean) => void;
}

const connectedWith = (hosts: ReadonlyArray<HostView>, capability: Capability) =>
  joinKeys(
    hosts.flatMap((h) =>
      h.status.state === "connected" && h.status.capabilities.includes(capability) ? [h.key] : []
    )
  );

/** Each connected Host's key and connection epoch, joined so a reconnect changes it. */
const epochsOf = (hosts: ReadonlyArray<HostView>, keys: string) =>
  joinKeys(
    splitKeys(keys).map((key) => String(hosts.find((h) => h.key === key)?.status.epoch ?? 0))
  );

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export const useUsage = (days: RangeDays): UsageData => {
  const appHosts = useApp((s) => s.hosts);
  const hostKeys = connectedWith(appHosts, "usage");
  const epochs = epochsOf(appHosts, hostKeys);
  const sourceKeys = connectedWith(appHosts, "usage.plan-limit-sources");
  const [limits, setLimits] = useState<PerHost<ReadonlyArray<Limit>>>({});
  const [changes, setChanges] = useState(0);
  // Each Host's asks, outside React state so an ask and its answer read the same value.
  const [store] = useState(() => createStore<UsageQueries>(() => NO_QUERIES));
  const queries = useStore(store);

  useEffect(() => {
    const range = rangeWindow(days, Date.now());
    const epochOf = splitKeys(epochs);

    for (const [i, hostKey] of splitKeys(hostKeys).entries()) {
      const input = { hostKey, epoch: Number(epochOf[i] ?? 0), days, change: changes };
      const before = store.getState();
      const after = queryFor(before, input);

      // Already asked for this Host, range and change: its answer is on the way or landed.
      if (after.asks[hostKey] === before.asks[hostKey]) continue;
      store.setState(after, true);
      const ask = pendingAsk(after, input);
      const seen = feedSeen(after, hostKey);

      void polaris()
        .request("usage.query", { hostKey, ...range, harness: null, sessionId: null })
        .catch((cause: unknown) => ({ ok: false as const, error: { message: messageOf(cause) } }))
        .then((result) =>
          store.setState(
            (q) =>
              queryAnswered(
                q,
                ask,
                result.ok
                  ? {
                      ok: true,
                      value: {
                        buckets: priced(result.value),
                        indexing: result.value.report.indexing,
                        codexbarFound: result.value.report.codexbarFound === true,
                        feedSeen: seen,
                      },
                    }
                  : { ok: false, error: result.error.message }
              ),
            true
          )
        );
    }
  }, [days, hostKeys, epochs, changes, store]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;

    const requery = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      setChanges((n) => n + 1);
    };

    const changed = (
      hostKey: string,
      change: { indexing: boolean; buckets: ReadonlyArray<unknown> }
    ) => {
      const action = usageChangeAction(change);

      store.setState((q) => feedChanged(q, hostKey, action === "indexing"), true);

      if (action === "requery-now") requery();
      else if (action === "requery-soon") timer ??= setTimeout(requery, REQUERY_MS);
    };

    const applyLimit = (hostKey: string, change: Parameters<typeof applyPlanLimitChange>[1]) =>
      setLimits((l) => ({
        ...l,
        [hostKey]: withoutCodexBar(
          applyPlanLimitChange(l[hostKey] ?? [], change),
          codexBarOffAt(hostKey)
        ),
      }));

    // A Host confirming CodexBar off drops its CodexBar rows at once; a refresh brings them back.
    const offCodexBar = codexBarStore.subscribe(() =>
      setLimits((l) =>
        Object.fromEntries(
          Object.entries(l).map(([key, list]) => [key, withoutCodexBar(list, codexBarOffAt(key))])
        )
      )
    );

    const offs = splitKeys(hostKeys).map((hostKey) =>
      polaris().subscribe(
        "usage",
        { hostKey },
        {
          items: (items) => {
            store.setState((q) => feedHeard(q, hostKey), true);

            for (const item of items) {
              Match.value(item).pipe(
                Match.tagsExhaustive({
                  PlanLimitChanged: (limit) => applyLimit(hostKey, limit),
                  PlanLimitRemoved: (limit) => applyLimit(hostKey, limit),
                  // The page draws each window as reported; only decisions read plans.
                  PlanEvidenceChanged: () => undefined,
                  UsageChanged: (change) => changed(hostKey, change),
                })
              );
            }
          },
        }
      )
    );

    return () => {
      if (timer !== null) clearTimeout(timer);
      offCodexBar();

      for (const off of offs) off();
    };
  }, [hostKeys, store]);

  const perHost = useMemo(() => {
    const epochOf = splitKeys(epochs);

    return Object.fromEntries(
      splitKeys(hostKeys).map((key, i) => [
        key,
        hostQueryOf(queries, {
          hostKey: key,
          epoch: Number(epochOf[i] ?? 0),
          days,
          change: changes,
        }),
      ])
    );
  }, [hostKeys, epochs, queries, days, changes]);

  const hosts = useMemo(
    () =>
      splitKeys(hostKeys).map((key): HostUsage => {
        const query = perHost[key] ?? HostQuery.Loading();
        const answer = HostQuery.$is("Answered")(query) ? query : null;

        return {
          key,
          buckets: answer?.buckets ?? [],
          limits: limits[key] ?? [],
          indexing: answer?.indexing ?? queries.feed[key]?.indexing ?? false,
          codexbarFound: answer?.codexbarFound === true && splitKeys(sourceKeys).includes(key),
        };
      }),
    [hostKeys, perHost, limits, queries.feed, sourceKeys]
  );

  const foundKeys = joinKeys(hosts.filter((h) => h.codexbarFound).map((h) => h.key));
  const settings = useCodexBarSettings();

  const foundEpochs = epochsOf(appHosts, foundKeys);

  useEffect(() => {
    const epochOf = splitKeys(foundEpochs);

    const offs = splitKeys(foundKeys).map((hostKey, i) =>
      showCodexBar(hostKey, Number(epochOf[i] ?? 0))
    );

    return () => {
      for (const off of offs) off();
    };
  }, [foundKeys, foundEpochs]);

  return {
    ...scopeOf(hosts, null),
    hosts,
    queries: perHost,
    heard: queries.heard,
    codexbar: codexBarSwitches(hosts, settings),
    setCodexbar: flipCodexBar,
  };
};
