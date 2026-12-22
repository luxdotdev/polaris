import { homedir } from "node:os";
import { join } from "node:path";

export const pinTestEnvironment = (env: NodeJS.ProcessEnv, home: string, polarisHome: string) => {
  // Preserve toolchain lookup when replacing HOME; PATH still locates platform tools.
  const callerHome = env.HOME || env.USERPROFILE || homedir();

  env.CARGO_HOME ??= join(callerHome, ".cargo");
  env.RUSTUP_HOME ??= join(callerHome, ".rustup");
  env.QUINT_HOME ??= join(callerHome, ".quint");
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
