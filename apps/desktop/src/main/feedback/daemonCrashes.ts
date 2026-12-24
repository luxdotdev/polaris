import { Effect, Stream, SubscriptionRef } from "effect";
import type { HostView } from "../../shared/api.ts";
import type { CrashNotice } from "../crashes/prompt.ts";
import { CRASH_PROMPT_INTERVAL_MS } from "../crashes/prompt.ts";
import { telemetryHandlers } from "../ipc/telemetry.ts";
import { HostDirectory } from "../hosts.ts";

type Offer = (notice: CrashNotice) => void;

type View = Pick<HostView, "key" | "label" | "kind" | "shared"> & {
  readonly status: Pick<HostView["status"], "state" | "host">;
};

/** A reconnect to the same Daemon replays its snapshot, not a new crash. */
export const daemonCrashSource = (offer: Offer, clock: () => number = Date.now) => {
  const seen = new Map<string, Set<string>>();

  return ({ key, label, kind, shared, status }: View) => {
    if (shared || status.state !== "connected" || !status.host?.recentCrashes) return;
    const previous = seen.get(key);
    const current = new Set<string>();
    const now = clock();
    let newest: { at: number; signature: CrashNotice["signature"] } | undefined;

    for (const { signature, at } of status.host.recentCrashes) {
      if (!/^[0-9a-f]{32}$/.test(signature)) continue;
      const id = `${at}:${signature}`;
      current.add(id);
      const time = Math.min(at, now);

      if (previous?.has(id) || now - time >= CRASH_PROMPT_INTERVAL_MS) continue;

      if (!newest || time >= newest.at) newest = { at: time, signature };
    }

    seen.set(key, current);

    if (newest)
      offer({
        hostKey: key,
        hostLabel: label,
        process: "daemon",
        signature: newest.signature,
        origin: kind === "local" ? "this-computer" : "host",
      });
  };
};

export const followDaemonCrashes = (offer: Offer) =>
  HostDirectory.use(({ views }) => {
    const pending: CrashNotice[] = [];
    const observe = daemonCrashSource((notice) => pending.push(notice));

    return Stream.runForEach(SubscriptionRef.changes(views), (hosts) =>
      Effect.suspend(() => {
        hosts.forEach(observe);

        return Effect.forEach(
          pending.splice(0),
          (notice) =>
            telemetryHandlers["telemetry.status"]({ hostKey: notice.hostKey }).pipe(
              Effect.timeout("2 seconds"),
              Effect.catch(() => Effect.succeed(undefined)),
              Effect.tap((telemetry) => Effect.sync(() => offer({ ...notice, telemetry })))
            ),
          { concurrency: "unbounded", discard: true }
        );
      })
    );
  });
