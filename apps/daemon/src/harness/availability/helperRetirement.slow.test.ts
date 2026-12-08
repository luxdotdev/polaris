import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_CATALOGUE } from "@polaris/protocol";
import { Effect } from "effect";
import {
  helperAlive,
  helperPidFile,
  helperPids,
  helperScript,
  HELPER_ESCAPES,
  killHelpers,
  MACOS_ONLY,
} from "../acp/testing/leftHelpers.ts";
import { shellFake } from "../testing/shellFake.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { probeHarness } from "./probe.ts";

const dirs: Array<string> = [];

afterEach(() => {
  killHelpers();

  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

const codex = HARNESS_CATALOGUE.find((harness) => harness.kind === "codex")!;

/**
 * p6: `--version` leaves the helper and exits; p7: `--version` leaves a forked-off helper and
 * exits 1 s later (80e9e605 already caught B's direct child then); status: sign-in status leaves it.
 */
const COMMANDS = {
  p6: { command: "--version", after: "", escapes: HELPER_ESCAPES },
  p7: { command: "--version", after: "/bin/sleep 1", escapes: ["B3", "B4"] },
  status: { command: "sign-in status", after: "", escapes: HELPER_ESCAPES },
} as const;

for (const [name, { command, after, escapes }] of Object.entries(COMMANDS))
  for (const escape of escapes)
    test.skipIf(process.platform !== "darwin")(
      `${name} ${escape}: a helper left by the availability probe's ${command}${after && " (CLI exits 1 s later)"} is gone once it returns (${MACOS_ONLY})`,
      async () => {
        const root = newTempDir("polaris-availability-helper-");
        dirs.push(root);
        const home = join(root, "home");
        const bin = join(root, "bin");
        mkdirSync(join(home, ".codex"), { recursive: true });
        mkdirSync(bin);
        const pidFile = helperPidFile();
        const helper = `${helperScript(escape, pidFile)}\n${after}`;
        const fromVersion = command === "--version";

        shellFake(
          bin,
          "codex",
          `if [ "$1" = "--version" ]; then
${fromVersion ? helper : ":"}
echo 'codex-cli 0.158.0'; exit 0; fi
${fromVersion ? ":" : helper}
exit 0`
        );

        const result = await Effect.runPromise(probeHarness(codex, { HOME: home, PATH: bin }));
        const pids = helperPids(pidFile);

        expect(result).toMatchObject({ status: "ready", version: "0.158.0" });
        expect(pids).toHaveLength(1);
        expect(pids.filter(helperAlive)).toEqual([]);
      },
      10_000
    );
