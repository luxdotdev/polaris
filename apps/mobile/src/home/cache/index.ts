/**
 * This phone's Home cache: files the native module keeps under complete data protection and out of
 * backups. Null where the module is missing: nothing is then kept.
 */
import { requireOptionalNativeModule } from "expo";
import { AppState } from "react-native";
import { type CacheFiles, createHomeCache, type HomeCache } from "./homeCache.ts";

const files = requireOptionalNativeModule<CacheFiles>("PolarisHomeCache");

const started = (native: CacheFiles): HomeCache => {
  const cache = createHomeCache(native);

  AppState.addEventListener("change", (state) => {
    if (state === "background") void cache.flush();
  });

  return cache;
};

export const homeCache: HomeCache | null = files === null ? null : started(files);
