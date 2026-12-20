/**
 * Settings → Hosts' resources and worker cap, over C1-R's RPCs (`host.resources.get`,
 * `.declare`, `.remove`, `.release`, `host.workers.setCap`); every call answers with the
 * Host's whole snapshot. The IPC client by default; previews swap in a fake.
 */
import type { ConnectionState } from "@polaris/protocol";
import {
  createLatest,
  feedEnd,
  type FeedState,
  feedStart,
  feedValue,
  type Latest,
  RefusableView,
  refusableOf,
} from "@polaris/view-state";
import { Data, Option } from "effect";
import { useCallback, useEffect, useMemo, useState } from "react";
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

/** A test's teardown: the IPC client again. */
export const resetResourcesClient = () => {
  client = ipcClient;
};

/** What a Host's resources show: an Unsupported refusal is a Daemon without resources. */
export type ResourcesView = RefusableView<HostResourcesSnapshot, IpcError>;

const isRefusal = (error: IpcError) => error.code === "Unsupported";

/** A Host's resources as the page shows them, from its reads and its Connection State. */
export const resourcesViewOf = (
  feed: FeedState<HostResourcesSnapshot, IpcError>,
  connection: ConnectionState | undefined
): ResourcesView => refusableOf(feed, connection, { isRefusal });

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

/** A Host away never counts its last slots: they may be gone by now (13-9 row 5). */
export const workersFactOf = (view: ResourcesView): WorkersFact =>
  RefusableView.$is("Away")(view)
    ? WorkersFact.Away()
    : Option.match(shownSnapshot(view), {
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

const rejected = (cause: unknown): Result<never> => ({
  ok: false,
  error: { code: "Unknown", message: cause instanceof Error ? cause.message : String(cause) },
});

type Call = (c: ResourcesClient) => Promise<Result<HostResourcesSnapshot>>;

export interface ResourcesRunner {
  /** Reads the Host's snapshot; lands unless a newer read or mutation went out since. */
  readonly read: () => Promise<void>;
  /**
   * Runs a mutation; its answer replaces the snapshot unless a newer read or mutation went out
   * since. A refusal is toasted, and read again only while nothing newer is out. Answers ok.
   */
  readonly run: (title: string, call: Call) => Promise<boolean>;
}

/** One Host's reads and mutations in one slot (13-9); the hook's logic, without React. */
export const createResourcesRunner = (deps: {
  readonly hostKey: string;
  readonly client: () => ResourcesClient;
  readonly latest: Latest<"resources">;
  readonly land: (result: Result<HostResourcesSnapshot>) => void;
  readonly refuse: (title: string, error: IpcError) => void;
}): ResourcesRunner => {
  const { hostKey, latest, land } = deps;

  const read = async () => {
    const answer = await latest.run("resources", () => deps.client().get(hostKey).catch(rejected));

    if (Option.isSome(answer)) land(answer.value);
  };

  const run = async (title: string, call: Call) => {
    const ticket = latest.begin("resources");
    const result = await call(deps.client()).catch(rejected);
    const current = latest.isCurrent(ticket);

    if (result.ok) {
      if (current) land(result);
    } else {
      deps.refuse(title, result.error);

      // A read it superseded may have carried a feed change; anything newer brings it instead.
      if (current) void read();
    }

    return result.ok;
  };

  return { read, run };
};

/**
 * One Host's resources, read when shown and again when its feed moves them (never polled), and
 * only while it is connected. A read and a mutation share one slot: only the newest one lands.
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

  const { read, run } = useMemo(
    () =>
      createResourcesRunner({ hostKey, client: () => client, latest, land, refuse: showRefusal }),
    [hostKey, latest, land]
  );

  // Read when shown, each time the feed moves, and on reconnect; the answer lands after.
  useEffect(() => {
    if (connection === "connected") void read();
  }, [read, live, connection]);

  useEffect(() => () => latest.cancel("resources"), [hostKey, latest]);

  return { view: resourcesViewOf(current, connection), run };
};
