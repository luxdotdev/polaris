/**
 * Each connected Host's Reviewer settings (`review.reviewerSettings`), and writing them
 * back. A change shows at once, then the Host is asked again for what it now resolves.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { takesDaybreakChoices, withoutDaybreakPicks } from "../model/daybreakHosts.ts";
import type { HostReviewer, Settings } from "../model/reviewer.ts";

const CAPABILITY = "review.reviewer-settings";

const LOADING: HostReviewer = { kind: "loading" };

const staticState = (host: HostView): HostReviewer | null => {
  if (host.status.state !== "connected")
    return { kind: "unavailable", reason: "Host not connected" };

  return host.status.capabilities.includes(CAPABILITY)
    ? null
    : { kind: "unavailable", reason: "This host's daemon can't run a reviewer" };
};

const takes = (host: HostView) => takesDaybreakChoices(host.status.capabilities);

const load = async (hostKey: string): Promise<HostReviewer> => {
  const result = await polaris().request("review.reviewerSettings", { hostKey, workspaceId: null });

  return result.ok
    ? { kind: "loaded", settings: result.value.settings, resolved: result.value.resolved }
    : { kind: "unavailable", reason: "Couldn't read this host's reviewer" };
};

export const useReviewers = () => {
  const hosts = useApp((s) => s.hosts);
  const [loaded, setLoaded] = useState<Readonly<Record<string, HostReviewer>>>({});
  const capable = hosts.filter((h) => staticState(h) === null).map((h) => h.key);
  const capableKey = capable.join("\u0000");

  const refresh = useCallback((hostKey: string) => {
    void load(hostKey).then((state) => setLoaded((s) => ({ ...s, [hostKey]: state })));
  }, []);

  useEffect(() => {
    for (const key of capableKey === "" ? [] : capableKey.split("\u0000")) refresh(key);
  }, [capableKey, refresh]);

  const reviewers = useMemo(
    (): Readonly<Record<string, HostReviewer>> =>
      // Hosts that take every pick first: the page shows the first one's as the shared choice.
      Object.fromEntries(
        [...hosts.filter(takes), ...hosts.filter((h) => !takes(h))].map(
          (h): readonly [string, HostReviewer] => [
            h.key,
            staticState(h) ?? loaded[h.key] ?? LOADING,
          ]
        )
      ),
    [hosts, loaded]
  );

  const save = useCallback(
    (hostKey: string, next: Settings) => {
      const host = hosts.find((h) => h.key === hostKey);
      const held = reviewers[hostKey];
      let settings = next;

      if (host !== undefined && !takes(host) && held?.kind === "loaded") {
        settings = withoutDaybreakPicks(next, held.settings);

        // Only a Daybreak pick changed, and this Host doesn't get it.
        if (JSON.stringify(settings) === JSON.stringify(held.settings)) return;
      }

      setLoaded((s) => {
        const current = s[hostKey];

        return current?.kind === "loaded" ? { ...s, [hostKey]: { ...current, settings } } : s;
      });
      void polaris()
        .request("review.setReviewerSettings", { hostKey, settings })
        .then(() => refresh(hostKey));
    },
    [hosts, reviewers, refresh]
  );

  /** The loaded Hosts a Daybreak pick isn't written to. */
  const older = hosts.filter((h) => !takes(h) && reviewers[h.key]?.kind === "loaded");

  return { reviewers, older, save };
};
