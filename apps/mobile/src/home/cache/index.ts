/**
 * This phone's Home cache: files the widgets' native module keeps under complete data protection and out of
 * backups. Null where it is missing or older: nothing is then kept.
 */
import { requireOptionalNativeModule } from "expo";
import { AppState } from "react-native";
import { type CacheFiles, createHomeCache, type HomeCache } from "./homeCache.ts";
import { cacheFilesOf, type HomeCacheModule } from "./native.ts";

const files = cacheFilesOf(requireOptionalNativeModule<Partial<HomeCacheModule>>("PolarisWidgets"));

const started = (native: CacheFiles): HomeCache => {
  const cache = createHomeCache(native);

  AppState.addEventListener("change", (state) => {
    if (state === "background") void cache.flush();
  });

  return cache;
};

export const homeCache: HomeCache | null = files === null ? null : started(files);
