/**
 * Settings each Host keeps, read from its Daemon when shown and changed one at a time. Kept outside
 * any page, so a save outlives it. No Host's value reaches another.
 */
import type { ConnectionState } from "@polaris/protocol";
import {
  createLatest,
  feedEnd,
  type FeedState,
  feedStart,
  feedValue,
  type RefusableView,
  refusableOf,
} from "@polaris/view-state";
import { Option } from "effect";
import { createStore } from "zustand/vanilla";
import type { IpcError, Result } from "../../../shared/api.ts";

export interface SettingChange<S> {
  readonly key: keyof S;
  readonly value: unknown;
}

export interface HostSettingsClient<S, C extends SettingChange<S>> {
  readonly read: (hostKey: string) => Promise<Result<{ readonly settings: S }>>;
  readonly change: (hostKey: string, change: C) => Promise<Result<null>>;
}

interface Pending<C> {
  readonly seq: number;
  readonly change: C;
}

export interface HostSettingsEntry<S, C> {
  readonly feed: FeedState<S, IpcError>;
  /** Changes sent and not yet answered, the newest per setting; shown over what was read. */
  readonly pending: ReadonlyArray<Pending<C>>;
}

/** Nothing read yet. */
export const entryStart = <S, C>(): HostSettingsEntry<S, C> => ({ feed: feedStart(), pending: [] });

/** A Host whose Daemon has no such settings; `message` says so. */
export const entryRefused = <S, C>(message: string): HostSettingsEntry<S, C> => ({
  feed: feedEnd(feedStart(), { code: "Unsupported", message }),
  pending: [],
});

const isRefusal = (error: IpcError) => error.code === "Unsupported";

/** The Host's settings as a page shows them: what was read, under the changes on their way. */
export const settingsViewOf = <S extends object, C extends SettingChange<S>>(
  entry: HostSettingsEntry<S, C>,
  connection: ConnectionState | undefined
): RefusableView<S, IpcError> => {
  const changed = Object.fromEntries(
    entry.pending.map(({ change }) => [change.key, change.value] as const)
  );

  const value = Option.map(entry.feed.value, (held): S => ({ ...held, ...changed }));

  return refusableOf({ ...entry.feed, value }, connection, { isRefusal });
};

const rejected = (cause: unknown): Result<never> => ({
  ok: false,
  error: { code: "Unknown", message: cause instanceof Error ? cause.message : String(cause) },
});

export const createHostSettings = <S extends object, C extends SettingChange<S>>(
  client: HostSettingsClient<S, C>
) => {
  type Entry = HostSettingsEntry<S, C>;

  const store = createStore<Readonly<Record<string, Entry>>>(() => ({}));
  const latest = createLatest<string>();
  /** Changes out per Host; a read waits for them, so it can't answer from before one. */
  const out = new Map<string, number>();
  let seqs = 0;

  const entry = (hostKey: string) => store.getState()[hostKey] ?? entryStart<S, C>();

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
  const change = async (hostKey: string, next: C): Promise<IpcError | null> => {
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
