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

/** p6 leaves the helper from `--version`; p7 from the sign-in status command. */
const COMMANDS = { p6: "--version", p7: "sign-in status" } as const;

for (const [name, command] of Object.entries(COMMANDS))
  for (const escape of HELPER_ESCAPES)
    test.skipIf(process.platform !== "darwin")(
      `${name} ${escape}: a helper left by the availability probe's ${command} is gone once it returns (${MACOS_ONLY})`,
      async () => {
        const root = newTempDir("polaris-availability-helper-");
        dirs.push(root);
        const home = join(root, "home");
        const bin = join(root, "bin");
        mkdirSync(join(home, ".codex"), { recursive: true });
        mkdirSync(bin);
        const pidFile = helperPidFile();
        const helper = helperScript(escape, pidFile);

        shellFake(
          bin,
          "codex",
          `if [ "$1" = "--version" ]; then
${name === "p6" ? helper : ":"}
echo 'codex-cli 0.158.0'; exit 0; fi
${name === "p7" ? helper : ":"}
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
