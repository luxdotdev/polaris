/**
 * Each Host's own Constellation defaults (ENG-1724), read from its Daemon when shown and changed
 * one setting at a time. Kept outside the page, so a save outlives it. Nothing is written until
 * the user changes a setting, and no Host's value reaches another.
 */
import type { ConnectionState } from "@polaris/protocol";
import {
  createLatest,
  feedEnd,
  type FeedState,
  feedStart,
  feedValue,
  RefusableView,
  refusableOf,
} from "@polaris/view-state";
import { useEffect } from "react";
import { Option } from "effect";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { HostView, IpcError, Result } from "../../../shared/api.ts";
import { polaris } from "../bridge.ts";
import type { DefaultChange, HostDefaults } from "./model/constellationDefaults.ts";

export interface HostDefaultsClient {
  readonly read: (hostKey: string) => Promise<Result<{ readonly settings: HostDefaults }>>;
  readonly change: (hostKey: string, change: DefaultChange) => Promise<Result<null>>;
}

const ipcClient: HostDefaultsClient = {
  read: async (hostKey) => polaris().request("constellation.defaults.get", { hostKey }),
  change: async (hostKey, change) =>
    polaris().request("constellation.defaults.change", { hostKey, change }),
};

interface Pending {
  readonly seq: number;
  readonly change: DefaultChange;
}

interface Entry {
  readonly feed: FeedState<HostDefaults, IpcError>;
  /** Changes sent and not yet answered, the newest per setting; shown over what was read. */
  readonly pending: ReadonlyArray<Pending>;
}

const START: Entry = { feed: feedStart(), pending: [] };

/** One Host's defaults as the page shows them. */
export type HostDefaultsView = RefusableView<HostDefaults, IpcError>;

const isRefusal = (error: IpcError) => error.code === "Unsupported";

export const defaultsViewOf = (
  entry: Entry,
  connection: ConnectionState | undefined
): HostDefaultsView => {
  const changed = Object.fromEntries(
    entry.pending.map(({ change }) => [change.key, change.value] as const)
  );

  const value = Option.map(entry.feed.value, (held): HostDefaults => ({ ...held, ...changed }));

  return refusableOf({ ...entry.feed, value }, connection, { isRefusal });
};

/** The defaults on show: what the Host holds, or held when it went away. */
export const shownDefaults = (view: HostDefaultsView): Option.Option<HostDefaults> =>
  RefusableView.$match(view, {
    Loading: () => Option.none(),
    Empty: () => Option.none(),
    Ready: ({ value }) => Option.some(value),
    Failed: () => Option.none(),
    Refused: () => Option.none(),
    Away: ({ last }) => last,
  });

const rejected = (cause: unknown): Result<never> => ({
  ok: false,
  error: { code: "Unknown", message: cause instanceof Error ? cause.message : String(cause) },
});

export const createHostDefaults = (client: HostDefaultsClient) => {
  const store = createStore<Readonly<Record<string, Entry>>>(() => ({}));
  const latest = createLatest<string>();
  /** Changes out per Host; a read waits for them, so it can't answer from before one. */
  const out = new Map<string, number>();
  let seqs = 0;

  const entry = (hostKey: string) => store.getState()[hostKey] ?? START;

  const update = (hostKey: string, next: (entry: Entry) => Entry) =>
    store.setState({ [hostKey]: next(entry(hostKey)) });

  /** Reads the Host; dropped once a newer read goes out, as one does after each change. */
  const read = async (hostKey: string) => {
    if ((out.get(hostKey) ?? 0) > 0) return;
    const answer = await latest.run(hostKey, () => client.read(hostKey).catch(rejected));

    if (Option.isNone(answer)) return;
    const result = answer.value;

    update(hostKey, (e) => ({
      ...e,
      feed: result.ok
        ? feedEnd(feedValue(e.feed, result.value.settings), null)
        : feedEnd(e.feed, result.error),
    }));
  };

  /** Shows the change at once and writes that setting alone; answers why when the Host refused. */
  const change = async (hostKey: string, next: DefaultChange): Promise<IpcError | null> => {
    const seq = ++seqs;

    out.set(hostKey, (out.get(hostKey) ?? 0) + 1);
    update(hostKey, (e) => ({
      ...e,
      pending: [...e.pending.filter((p) => p.change.key !== next.key), { seq, change: next }],
    }));

    const result = await client.change(hostKey, next).catch(rejected);
    const newest = entry(hostKey).pending.some((p) => p.seq === seq);

    update(hostKey, (e) => ({
      pending: e.pending.filter((p) => p.seq !== seq),
      feed:
        result.ok && newest && Option.isSome(e.feed.value)
          ? feedEnd(feedValue(e.feed, { ...e.feed.value.value, [next.key]: next.value }), null)
          : e.feed,
    }));
    out.set(hostKey, (out.get(hostKey) ?? 1) - 1);
    void read(hostKey);

    return result.ok || !newest ? null : result.error;
  };

  return {
    store,
    read,
    change,
    /** Forgets every Host, so a test starts from none. */
    reset: () => {
      latest.clear();
      out.clear();
      store.setState({}, true);
    },
  };
};

export const hostDefaults = createHostDefaults(ipcClient);

const TOO_OLD: Entry = {
  feed: feedEnd(feedStart(), {
    code: "Unsupported",
    message: "Constellation defaults need a newer daemon on this host",
  }),
  pending: [],
};

/** The Host's defaults, read when shown, on each connection and when the window is focused. */
export const useHostDefaults = (host: HostView | undefined): HostDefaultsView => {
  const key = host?.key;
  const state = host?.status.state;
  const epoch = host?.status.epoch;
  const supported = host?.status.capabilities.includes("constellation.defaults") === true;
  const entry = useStore(hostDefaults.store, (s) => (key === undefined ? undefined : s[key]));
  const readable = state === "connected" && supported ? key : undefined;

  useEffect(() => {
    if (readable === undefined) return undefined;
    // An agent or the `polaris` command may have changed them since.
    const read = () => void hostDefaults.read(readable);

    read();
    window.addEventListener("focus", read);

    return () => window.removeEventListener("focus", read);
  }, [readable, epoch]);

  return defaultsViewOf(supported ? (entry ?? START) : TOO_OLD, state);
};
