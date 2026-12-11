/**
 * Settings → Hosts' resources and worker cap, over C1-R's RPCs (`host.resources.get`,
 * `.declare`, `.remove`, `.release`, `host.workers.setCap`); every call answers with the
 * Host's whole snapshot. The IPC client by default; previews swap in a fake.
 */
import {
  createLatest,
  feedEnd,
  feedStart,
  feedValue,
  RefusableView,
  refusableOf,
} from "@polaris/view-state";
import { Data, Option } from "effect";
import { useCallback, useEffect, useState } from "react";
import type { IpcError, Result } from "../../../shared/api.ts";
import { useApp } from "../../shell/hooks.ts";
import { polaris } from "../bridge.ts";
import { showRefusal } from "../session/dispatch.ts";
import { newCommandId } from "../sessions/constellationApi.ts";
import type { HostResourcesSnapshot, WorkerCap } from "./model/resources.ts";

export interface ResourcesClient {
  readonly get: (hostKey: string) => Promise<Result<HostResourcesSnapshot>>;
  readonly declare: (
    hostKey: string,
    input: { readonly name: string; readonly capacity?: number; readonly holdLimitMs?: number }
  ) => Promise<Result<HostResourcesSnapshot>>;
  readonly remove: (hostKey: string, name: string) => Promise<Result<HostResourcesSnapshot>>;
  readonly release: (hostKey: string, leaseId: string) => Promise<Result<HostResourcesSnapshot>>;
  readonly setCap: (hostKey: string, cap: number | null) => Promise<Result<HostResourcesSnapshot>>;
}

/** The Daemon's own answers, over the IPC bridge; a Daemon without `host.resources` refuses. */
const ipcClient: ResourcesClient = {
  get: (hostKey) => polaris().request("host.resources.get", { hostKey }),
  declare: (hostKey, input) =>
    polaris().request("host.resources.declare", { hostKey, commandId: newCommandId(), ...input }),
  remove: (hostKey, name) =>
    polaris().request("host.resources.remove", { hostKey, commandId: newCommandId(), name }),
  release: (hostKey, leaseId) =>
    polaris().request("host.resources.release", { hostKey, commandId: newCommandId(), leaseId }),
  setCap: (hostKey, cap) =>
    polaris().request("host.workers.setCap", { hostKey, commandId: newCommandId(), cap }),
};

let client: ResourcesClient = ipcClient;

/** Swaps the client: a preview's fake. */
export const setResourcesClient = (next: ResourcesClient) => {
  client = next;
};

/** What a Host's resources show: an Unsupported refusal is a Daemon without resources. */
export type ResourcesView = RefusableView<HostResourcesSnapshot, IpcError>;

const isRefusal = (error: IpcError) => error.code === "Unsupported";

/** The snapshot on show: the newest read, or the last good one under a failed refetch. */
export const shownSnapshot = (view: ResourcesView): Option.Option<HostResourcesSnapshot> =>
  RefusableView.$match(view, {
    Loading: () => Option.none(),
    Empty: () => Option.none(),
    Ready: ({ value }) => Option.some(value),
    Failed: ({ last }) => last,
    Refused: () => Option.none(),
    Away: ({ last }) => last,
  });

/** One Host's line under Workers at once. */
export type WorkersFact = Data.TaggedEnum<{
  Slots: { readonly cap: WorkerCap };
  Reading: Record<never, never>;
  /** The read failed and nothing was read before. */
  Failed: { readonly message: string };
  /** The Daemon refused `host.resources`: it doesn't run workers. */
  NoWorkers: Record<never, never>;
  /** The Host is away with nothing read: its row says Offline. */
  Away: Record<never, never>;
}>;

export const WorkersFact = Data.taggedEnum<WorkersFact>();

export const workersFactOf = (view: ResourcesView): WorkersFact =>
  Option.match(shownSnapshot(view), {
    onSome: ({ workerCap }) => WorkersFact.Slots({ cap: workerCap }),
    onNone: () =>
      RefusableView.$match(view, {
        Loading: () => WorkersFact.Reading(),
        Empty: () => WorkersFact.Reading(),
        Ready: () => WorkersFact.Reading(),
        Failed: ({ error }) => WorkersFact.Failed({ message: error.message }),
        Refused: () => WorkersFact.NoWorkers(),
        Away: () => WorkersFact.Away(),
      }),
  });

/**
 * One Host's resources, read when shown and again when its feed moves them (never polled). A
 * read and a mutation share one slot: only the newest one's answer lands (13-9).
 */
export const useHostResources = (hostKey: string) => {
  const [feed, setFeed] = useState(() => ({
    hostKey,
    feed: feedStart<HostResourcesSnapshot, IpcError>(),
  }));

  const [latest] = useState(() => createLatest<"resources">());

  const live = useApp((s) => s.hostModels[hostKey]?.resources);
  const connection = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.status.state);

  const current =
    feed.hostKey === hostKey ? feed.feed : feedStart<HostResourcesSnapshot, IpcError>();

  const land = useCallback(
    (result: Result<HostResourcesSnapshot>) =>
      setFeed((f) => {
        const base = f.hostKey === hostKey ? f.feed : feedStart<HostResourcesSnapshot, IpcError>();

        return {
          hostKey,
          feed: result.ok
            ? feedEnd(feedValue(base, result.value), null)
            : feedEnd(base, result.error),
        };
      }),
    [hostKey]
  );

  const read = useCallback(
    () =>
      latest
        .run("resources", () => client.get(hostKey))
        .then((answer) => {
          if (Option.isSome(answer)) land(answer.value);
        }),
    [hostKey, land, latest]
  );

  // Read when shown and each time the feed moves; the answer lands after the effect.
  useEffect(() => {
    void read();
  }, [read, live]);

  useEffect(() => () => latest.cancel("resources"), [hostKey, latest]);

  /**
   * Runs a mutation; its answer replaces the snapshot unless a newer read went out since, a
   * refusal is toasted and read again. Answers whether the Host took it.
   */
  const run = useCallback(
    async (title: string, call: (c: ResourcesClient) => Promise<Result<HostResourcesSnapshot>>) => {
      const ticket = latest.begin("resources");
      const result = await call(client);

      if (result.ok) {
        if (latest.isCurrent(ticket)) land(result);
      } else {
        showRefusal(title, result.error);
        // A read it superseded may have carried a feed change.
        void read();
      }

      return result.ok;
    },
    [land, latest, read]
  );

  return { view: refusableOf(current, connection, { isRefusal }), run };
};
