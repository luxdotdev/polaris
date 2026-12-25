/**
 * The last Home feed of each linked Host on this phone (ENG-1821). A connection writes through a
 * handle; forgetting a Host kills its handles at once and deletes after any write already on its
 * way, so a late write can't bring its data back.
 */
import { storeKey } from "../../runtime/storeKey.ts";
import { type CachedHost, parseRecord, recordText } from "./record.ts";

/** The phone's files, by name; each call may take its time or fail. */
export interface CacheFiles {
  readonly read: (name: string) => Promise<string | null>;
  readonly write: (name: string, text: string) => Promise<void>;
  /** Resolves when there is nothing by that name too. */
  readonly remove: (name: string) => Promise<void>;
  readonly list: () => Promise<ReadonlyArray<string>>;
}

/** One connection's way to its Host's record. */
export interface CacheHandle {
  readonly load: () => Promise<CachedHost | null>;
  /** Keeps `host` as the latest; written at most every `SAVE_EVERY_MS`. */
  readonly save: (host: CachedHost) => void;
  /** Writes what is waiting and ends the handle. */
  readonly close: () => void;
}

export interface HomeCache {
  readonly open: (hostId: string) => CacheHandle;
  /** Deletes these Hosts' records; a handle already open for one never writes again. */
  readonly forget: (hostIds: Iterable<string>) => Promise<void>;
  /** Deletes every record but those of `hostIds` and of open handles: a forget cut short. */
  readonly sweep: (hostIds: Iterable<string>) => Promise<void>;
  /** Writes what is waiting now: the app is leaving the front. */
  readonly flush: () => Promise<void>;
}

export const SAVE_EVERY_MS = 10_000;

export const recordName = (hostId: string) => storeKey("host", hostId);

interface Open {
  readonly hostId: string;
  alive: boolean;
  waiting: CachedHost | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export const createHomeCache = (
  files: CacheFiles,
  now: () => number = Date.now,
  saveEveryMs = SAVE_EVERY_MS
): HomeCache => {
  const handles = new Set<Open>();
  // Deletes the phone refused: read as nothing, and tried again before anything else is.
  const owed = new Set<string>();
  let last: Promise<unknown> = Promise.resolve();

  /** Runs `step` after every earlier one, settled or failed. */
  const inTurn = <A>(step: () => Promise<A>, failed: A): Promise<A> => {
    const next = last.then(step).catch(() => failed);

    last = next;

    return next;
  };

  const remove = async (name: string) => {
    owed.add(name);
    await files.remove(name);
    owed.delete(name);
  };

  const settleOwed = async () => {
    for (const name of owed) await remove(name).catch(() => undefined);
  };

  const write = (handle: Open): Promise<void> => {
    if (handle.timer !== null) clearTimeout(handle.timer);
    handle.timer = null;

    return inTurn(async () => {
      const { waiting } = handle;

      handle.waiting = null;

      // Asked when its turn comes: the Host may have been forgotten since.
      if (!handle.alive || waiting === null) return;
      const name = recordName(handle.hostId);
      const text = recordText(handle.hostId, waiting, now());

      if (text === null) return remove(name);
      await files.write(name, text);
      owed.delete(name);
    }, undefined);
  };

  const kill = (handle: Open) => {
    handle.alive = false;
    handle.waiting = null;

    if (handle.timer !== null) clearTimeout(handle.timer);
    handle.timer = null;
    handles.delete(handle);
  };

  return {
    open: (hostId) => {
      const handle: Open = { hostId, alive: true, waiting: null, timer: null };

      handles.add(handle);

      return {
        load: () =>
          inTurn(async () => {
            const name = recordName(hostId);

            await settleOwed();

            if (!handle.alive || owed.has(name)) return null;
            const text = await files.read(name);
            const cached = parseRecord(hostId, text, now());

            if (cached === null && text !== null) await remove(name).catch(() => undefined);

            return handle.alive ? cached : null;
          }, null),
        save: (host) => {
          if (!handles.has(handle)) return;
          handle.waiting = host;
          handle.timer ??= setTimeout(() => void write(handle), saveEveryMs);
        },
        close: () => {
          if (!handles.delete(handle)) return;

          if (handle.waiting !== null) void write(handle);
        },
      };
    },
    forget: (hostIds) => {
      const ids = new Set(hostIds);

      for (const handle of handles) if (ids.has(handle.hostId)) kill(handle);

      return inTurn(async () => {
        for (const id of ids) await remove(recordName(id)).catch(() => undefined);
      }, undefined);
    },
    sweep: (hostIds) => {
      const kept = new Set([...hostIds].map(recordName));

      return inTurn(async () => {
        for (const name of await files.list()) {
          const open = [...handles].some((handle) => recordName(handle.hostId) === name);

          if (!kept.has(name) && !open) await remove(name).catch(() => undefined);
        }
      }, undefined);
    },
    flush: async () => {
      await Promise.all([...handles].flatMap((h) => (h.waiting === null ? [] : [write(h)])));
    },
  };
};
