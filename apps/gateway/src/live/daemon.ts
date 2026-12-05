/**
 * The rig's throwaway Daemon: `main.testing.ts` (file secrets, never the Keychain) on a fresh
 * short `/tmp` POLARIS_HOME. Scripted runs the bench Harness; real runs the Host's installed
 * Harnesses, which use the user's own provider sign-ins as with any Daemon.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { localEndpoint } from "@polaris/protocol/endpoint";
import { launchDaemon } from "@polaris/sdk/testing";
import { connectDesktop } from "./desktop.ts";
import { freePort } from "./services.ts";

export type RigHarness = "scripted" | "real";

const MAIN = new URL("../../../daemon/src/main.testing.ts", import.meta.url).pathname;

// Binary overrides a user may set for their own Daemon; every other POLARIS_* names a caller's Daemon.
const KEPT = new Set(["POLARIS_CLAUDE", "POLARIS_CODEX", "POLARIS_OPENCODE", "CLAUDE_CONFIG_DIR"]);

/** The caller's environment without its own Daemon's or Claude Code session's variables. */
const cleanEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => KEPT.has(name) || !/^(POLARIS_|CLAUDE)/.test(name)
    )
  );

const connectWithRetry = async (socketPath: string) => {
  const deadline = Date.now() + 60_000;

  for (;;) {
    try {
      const desktop = await connectDesktop(socketPath);
      await desktop.close();

      return;
    } catch (error) {
      if (Date.now() > deadline)
        throw new Error(`the Daemon at ${socketPath} never answered: ${String(error)}`);
      await Bun.sleep(200);
    }
  }
};

const launchReal = async () => {
  const home = mkdtempSync("/tmp/pl-rig-");
  const log = Bun.file(join(home, "rig-daemon.log"));

  const child = Bun.spawn(["bun", MAIN, "serve", "--foreground"], {
    env: { ...cleanEnv(), POLARIS_HOME: home, POLARIS_GATEWAY_PORT: String(freePort()) },
    stdio: ["ignore", log, log],
  });

  const socketPath = localEndpoint(home);

  const stop = async () => {
    child.kill("SIGTERM");
    await child.exited;
    rmSync(home, { recursive: true, force: true });
  };

  try {
    await connectWithRetry(socketPath);
  } catch (error) {
    await stop();
    throw error;
  }

  return { socketPath, stop };
};

/** Starts the throwaway Daemon; never the user's own. */
export const launchRigDaemon = async (harness: RigHarness) => {
  if (harness === "real") return launchReal();
  const daemon = await launchDaemon({ main: MAIN });

  return { socketPath: daemon.socketPath, stop: daemon.stop };
};
