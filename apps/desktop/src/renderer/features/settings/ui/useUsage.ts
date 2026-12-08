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
  refreshCodexBar,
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
  /** Still waiting on at least one Host's query. */
  readonly loading: boolean;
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

export const useUsage = (days: RangeDays): UsageData => {
  const appHosts = useApp((s) => s.hosts);
  const hostKeys = connectedWith(appHosts, "usage");
  const sourceKeys = connectedWith(appHosts, "usage.plan-limit-sources");
  const [buckets, setBuckets] = useState<PerHost<ReadonlyArray<Bucket>>>({});
  const [limits, setLimits] = useState<PerHost<ReadonlyArray<Limit>>>({});
  const [queried, setQueried] = useState<string>("");
  const [changes, setChanges] = useState(0);
  const [indexing, setIndexing] = useState<PerHost<boolean>>({});
  const [found, setFound] = useState<PerHost<boolean>>({});

  useEffect(() => {
    let live = true;
    const hosts = splitKeys(hostKeys);
    const range = rangeWindow(days, Date.now());

    void Promise.all(
      hosts.map((hostKey) =>
        polaris()
          .request("usage.query", { hostKey, ...range, harness: null, sessionId: null })
          .then((result) => ({ hostKey, view: result.ok ? result.value : null }))
      )
    ).then((answers) => {
      if (!live) return;
      setBuckets(
        Object.fromEntries(answers.map((a) => [a.hostKey, a.view === null ? [] : priced(a.view)]))
      );
      setIndexing(
        Object.fromEntries(answers.map((a) => [a.hostKey, a.view?.report.indexing ?? false]))
      );
      setFound(
        Object.fromEntries(answers.map((a) => [a.hostKey, a.view?.report.codexbarFound === true]))
      );
      setQueried(`${days}|${hostKeys}`);
    });

    return () => {
      live = false;
    };
  }, [days, hostKeys, changes]);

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

      setIndexing((i) => ({ ...i, [hostKey]: action === "indexing" }));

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
            for (const item of items) {
              Match.value(item).pipe(
                Match.tagsExhaustive({
                  PlanLimitChanged: (limit) => applyLimit(hostKey, limit),
                  PlanLimitRemoved: (limit) => applyLimit(hostKey, limit),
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
  }, [hostKeys]);

  const hosts = useMemo(
    () =>
      splitKeys(hostKeys).map((key) => ({
        key,
        buckets: buckets[key] ?? [],
        limits: limits[key] ?? [],
        indexing: indexing[key] === true,
        codexbarFound: found[key] === true && splitKeys(sourceKeys).includes(key),
      })),
    [hostKeys, buckets, limits, indexing, found, sourceKeys]
  );

  const foundKeys = joinKeys(hosts.filter((h) => h.codexbarFound).map((h) => h.key));
  const settings = useCodexBarSettings();

  useEffect(() => {
    for (const hostKey of splitKeys(foundKeys)) refreshCodexBar(hostKey);
  }, [foundKeys]);

  return {
    ...scopeOf(hosts, null),
    hosts,
    loading: hosts.length > 0 && queried !== `${days}|${hostKeys}`,
    codexbar: codexBarSwitches(hosts, settings),
    setCodexbar: flipCodexBar,
  };
};
