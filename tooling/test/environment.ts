import { homedir } from "node:os";
import { join } from "node:path";

// Match the installed Electron downloader's per-platform cache, without moving other XDG caches.
const electronCache = (env: NodeJS.ProcessEnv, home: string) => {
  if (process.platform === "darwin") return join(home, "Library", "Caches", "electron");

  if (process.platform === "win32")
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "electron", "Cache");

  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "electron");
};

export const pinTestEnvironment = (env: NodeJS.ProcessEnv, home: string, polarisHome: string) => {
  // Preserve toolchain lookup when replacing HOME; PATH still locates platform tools.
  const callerHome = env.HOME || env.USERPROFILE || homedir();

  env.CARGO_HOME ??= join(callerHome, ".cargo");
  env.RUSTUP_HOME ??= join(callerHome, ".rustup");
  env.QUINT_HOME ??= join(callerHome, ".quint");
  env.BUN_INSTALL_CACHE_DIR ??= join(
    env.BUN_INSTALL || join(callerHome, ".bun"),
    "install",
    "cache"
  );
  env.electron_config_cache ??= electronCache(env, callerHome);
  // Only live nightly tests read this one. The watchdog's child pins again, so the first call wins.
  env.POLARIS_TEST_CALLER_HOME ??= callerHome;
  env.HOME = home;

  if (process.platform === "win32") env.USERPROFILE = home;
  env.XDG_CONFIG_HOME = join(home, ".config");
  env.TZ = "UTC";
  env.LANG = "en_US.UTF-8";
  env.LC_ALL = "C";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.POLARIS_HOME = polarisHome;

  for (const name of [
    "LANGUAGE",
    "GIT_CONFIG",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_SYSTEM",
    "POLARIS_HOST_SOCKET",
    "POLARIS_SESSION_ID",
  ])
    delete env[name];
};
