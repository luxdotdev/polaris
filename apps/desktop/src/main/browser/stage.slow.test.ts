/**
 * On macOS each case also waits until nothing keeps the display awake, so a leaked hold times out.
 * An agent's screenshots of tabs nobody is looking at, in real Electron (ENG-1851). Skipped in CI,
 * which has no display, and without Electron.
 */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { Schema } from "effect";
import {
  newTempDir,
  removeTempDirSettled,
} from "../../../../daemon/src/platform/tempDir.testing.ts";

const desktop = resolve(import.meta.dir, "../../..");

const electron = join(desktop, "node_modules/.bin/electron");

const decodeResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ name: Schema.String, got: Schema.String, home: Schema.Boolean })
  )
);

const real = existsSync(electron) && process.env.CI === undefined ? test : test.skip;

real(
  "a screenshot comes from a tab off screen, a stuck one fails, and none keeps the display awake",
  async () => {
    const root = newTempDir("polaris-stage-", { short: true });
    const bundle = join(root, "main.mjs");

    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response("<!doctype html><h1>Hello</h1>", { headers: { "content-type": "text/html" } }),
    });

    try {
      const built = Bun.spawnSync(
        [
          "bun",
          "build",
          join(import.meta.dir, "stage.electron.testing.ts"),
          "--target=node",
          "--format=esm",
          "--external=electron",
          `--outfile=${bundle}`,
        ],
        { cwd: desktop, stdout: "pipe", stderr: "pipe" }
      );

      expect({ code: built.exitCode, stderr: built.stderr.toString() }).toMatchObject({ code: 0 });
      const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env;

      const child = Bun.spawn(
        [electron, bundle, "--use-mock-keychain", `--user-data-dir=${join(root, "electron")}`],
        {
          cwd: root,
          env: { ...env, POLARIS_STAGE_URL: `http://127.0.0.1:${server.port}/` },
          stdout: "pipe",
          stderr: "ignore",
          timeout: 60_000,
        }
      );

      const lines = (await new Response(child.stdout).text()).split("\n");

      const results = lines
        .filter((line) => line.startsWith("RESULT "))
        .map((line) => decodeResult(line.slice("RESULT ".length)));

      const ok = (name: string) => ({ name, got: "png", home: true });

      expect(lines.filter((line) => line.startsWith("FAILED"))).toEqual([]);
      expect(results).toEqual([
        ok("neverShown"),
        ok("shownThenHidden"),
        ok("hiddenWindow"),
        ok("minimizedWindow"),
        ok("onScreen"),
        {
          ...ok("busyPage"),
          got: "The tab drew nothing for 3 s, so there is no screenshot. Its page may be busy or showing a dialog.",
        },
        { ...ok("agentLeaves"), got: "left" },
      ]);
      expect(lines).toContain("DONE");
    } finally {
      await removeTempDirSettled(root);
    }
  },
  120_000
);
