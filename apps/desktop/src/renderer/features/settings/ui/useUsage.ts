/**
 * Usage and Plan Limits across every Host that reports them (capability
 * `usage`): `usage.query` for the chosen range, priced in main, and
 * `usage.watch` for Plan Limits (every known one first) and indexing passes
 * (`model/indexing.ts`): a short pass re-queries after a quiet moment, a long
 * pass shows "Indexing usage…" and re-queries when it ends. Opening the page subscribes
 * `usage.watch` afresh (`feeds.ts` doesn't share it), which asks each Daemon for a refresh.
 */
import { Match } from "effect";
import { upsertLimit } from "../../harness/model/limits.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Capability } from "@polaris/protocol";
import type { HostView, RequestOutput } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { usageChangeAction } from "../model/indexing.ts";
import {
  type CodexBarSetting,
  type CodexBarSwitch,
  codexBarSwitches,
  canFlip,
  flipped,
  PENDING,
  readSettled,
  writeSettled,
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

/**
 * Each Host's stored `usage.codexbar`, read only where CodexBar is found and written only on a
 * flip, one write at a time. A refused write shows what the Host last confirmed.
 */
const useCodexBarSettings = (found: string) => {
  const [settings, setSettings] = useState<PerHost<CodexBarSetting>>({});
  const flips = useRef<Record<string, number>>({});
  const writing = useRef(new Set<string>());

  useEffect(() => {
    let live = true;

    for (const hostKey of splitKeys(found)) {
      const askedAt = flips.current[hostKey] ?? 0;

      void polaris()
        .request("usage.codexbar", { hostKey })
        .then((result) => {
          if (!live) return;

          const answer = result.ok
            ? ({ ok: true, value: result.value } as const)
            : ({ ok: false } as const);

          setSettings((s) => ({
            ...s,
            [hostKey]: readSettled(s[hostKey] ?? PENDING, askedAt, answer),
          }));
        });
    }

    return () => {
      live = false;
    };
  }, [found]);

  const set = (hostKey: string, enabled: boolean) => {
    const before = settings[hostKey] ?? PENDING;

    if (!canFlip(before) || writing.current.has(hostKey)) return;
    writing.current.add(hostKey);
    flips.current[hostKey] = before.flips + 1;
    setSettings((s) => ({ ...s, [hostKey]: flipped(s[hostKey] ?? PENDING, enabled) }));
    void polaris()
      .request("usage.setCodexbar", { hostKey, enabled })
      .then((result) => {
        writing.current.delete(hostKey);

        const answer = result.ok
          ? ({ ok: true } as const)
          : ({ ok: false, message: result.error.message } as const);

        setSettings((s) => ({ ...s, [hostKey]: writeSettled(s[hostKey] ?? PENDING, answer) }));
      });
  };

  return [settings, set] as const;
};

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

    const offs = splitKeys(hostKeys).map((hostKey) =>
      polaris().subscribe(
        "usage",
        { hostKey },
        {
          items: (items) => {
            for (const item of items) {
              Match.value(item).pipe(
                Match.tagsExhaustive({
                  PlanLimitChanged: ({ limit }) =>
                    setLimits((l) => ({
                      ...l,
                      [hostKey]: upsertLimit(l[hostKey] ?? [], limit),
                    })),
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
  const [settings, setCodexbar] = useCodexBarSettings(foundKeys);

  return {
    ...scopeOf(hosts, null),
    hosts,
    loading: hosts.length > 0 && queried !== `${days}|${hostKeys}`,
    codexbar: codexBarSwitches(hosts, settings),
    setCodexbar,
  };
};
