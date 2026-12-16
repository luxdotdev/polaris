import { Effect, Stream, SubscriptionRef } from "effect";
import type { HostView } from "../../shared/api.ts";
import type { CrashNotice } from "../crashes/prompt.ts";
import { CRASH_PROMPT_INTERVAL_MS } from "../crashes/prompt.ts";
import { HostDirectory } from "../hosts.ts";

type Offer = (notice: CrashNotice) => void;

type View = Pick<HostView, "key" | "label" | "shared"> & {
  readonly status: Pick<HostView["status"], "state" | "host">;
};

/** A reconnect to the same Daemon replays its snapshot, not a new crash. */
export const daemonCrashSource = (offer: Offer) => {
  const seen = new Map<string, Set<string>>();

  return ({ key, label, shared, status }: View) => {
    if (shared || status.state !== "connected" || !status.host?.recentCrashes) return;
    const { hostId, recentCrashes } = status.host;
    const previous = seen.get(hostId);
    const current = new Set<string>();

    for (const { signature, at } of recentCrashes) {
      const id = `${at}:${signature}`;

      if (current.has(id)) continue;
      current.add(id);

      if (!previous?.has(id) && Date.now() - at < CRASH_PROMPT_INTERVAL_MS)
        offer({ hostKey: key, hostLabel: label, process: "daemon", signature });
    }

    seen.set(hostId, current);
  };
};

export const followDaemonCrashes = (offer: Offer) =>
  HostDirectory.use(({ views }) => {
    const observe = daemonCrashSource(offer);

    return Stream.runForEach(SubscriptionRef.changes(views), (hosts) =>
      Effect.sync(() => hosts.forEach(observe))
    );
  });
