/** The Home cache's files, from functions the widgets' native module gained in ENG-1821. */
import type { CacheFiles } from "./homeCache.ts";

export interface HomeCacheModule {
  readonly homeCacheRead: CacheFiles["read"];
  readonly homeCacheWrite: CacheFiles["write"];
  readonly homeCacheRemove: CacheFiles["remove"];
  readonly homeCacheList: CacheFiles["list"];
}

/** Null where the module, or an older build of it, can't keep files: nothing is kept then. */
export const cacheFilesOf = (native: Partial<HomeCacheModule> | null): CacheFiles | null => {
  const { homeCacheRead, homeCacheWrite, homeCacheRemove, homeCacheList } = native ?? {};

  if (!homeCacheRead || !homeCacheWrite || !homeCacheRemove || !homeCacheList) return null;

  return {
    read: homeCacheRead,
    write: homeCacheWrite,
    remove: homeCacheRemove,
    list: homeCacheList,
  };
};
