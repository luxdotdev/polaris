import { homedir } from "node:os";
import { join } from "node:path";

/** The home a live test's caller has; the test preload replaces HOME and keeps it here. */
export const callerHome = (): string => process.env.POLARIS_TEST_CALLER_HOME || homedir();

/**
 * Gives a live `*.nightly.test.ts` file its caller's home, where the Harness is signed in, until
 * the returned function runs. Git keeps the empty test home's config, so it neither signs nor
 * runs the caller's hooks. Pass `env: process.env` to `Bun.spawn`, which else keeps the old HOME.
 */
export const useCallerHome = (): (() => void) => {
  const home = callerHome();

  const next = {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    GIT_CONFIG_GLOBAL: join(homedir(), ".gitconfig"),
  };

  const names = ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL"] as const;
  const saved = names.map((name) => [name, process.env[name]] as const);

  Object.assign(process.env, next);

  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
};
