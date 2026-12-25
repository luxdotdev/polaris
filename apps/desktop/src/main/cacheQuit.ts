/** The Host snapshots' last write at quit: the app's windows hand over what they still hold first. */
import { appWindows, broadcast } from "./appWindows.ts";
import type { SnapshotCache } from "./snapshotCache.ts";

const CACHE_QUIT_TIMEOUT_MS = 2000;

/** The renderers' pending Hosts, then the cache file, before anything shuts down. */
export const flushCacheForQuit = (cache: SnapshotCache | null) =>
  cache?.flushForQuit((id) => {
    if (appWindows().length === 0) cache.rendererFlushed(id);
    broadcast({ kind: "cache-flush", id });
  }, CACHE_QUIT_TIMEOUT_MS) ?? Promise.resolve();
