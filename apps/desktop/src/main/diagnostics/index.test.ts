import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCrashLog } from "../crashes/log.ts";
import { crashLogText } from "./index.ts";
import { zip } from "./zip.ts";

const HOME = "/Users/planted-user";

const SECRET = "planted-desktop-secret-55";

test("the crash log goes in redacted: no planted secret, token or home path", () => {
  const logsDir = mkdtempSync(join(tmpdir(), "diagnostics-"));
  const log = createCrashLog({ dir: logsDir, version: "0.12.3" });
  log.write({
    process: "renderer",
    kind: "error",
    message: `fetch failed with sk-ant-api03-PLANTEDplantedPLANTED and ${SECRET}`,
    stack: `at render (${HOME}/code/polaris/out/renderer/index.js:10:2)`,
  });

  const text = crashLogText({ logsDir, redaction: { home: HOME, secrets: [SECRET] } });

  expect([SECRET, "PLANTED", HOME].filter((planted) => text.includes(planted))).toEqual([]);
  expect(text).toContain("~/code/polaris/out/renderer/index.js");
  expect(text).toContain('"kind":"error"');
});

test("an app with no crashes says so", () => {
  const logsDir = mkdtempSync(join(tmpdir(), "diagnostics-"));

  expect(crashLogText({ logsDir, redaction: { home: HOME, secrets: [] } })).toBe(
    "No crashes recorded.\n"
  );
});

test("the zip opens with unzip and holds each file as written", () => {
  const dir = mkdtempSync(join(tmpdir(), "diagnostics-zip-"));
  const path = join(dir, "bundle.zip");
  const csv = "session_id,status\r\ns1,interrupted\r\n";
  writeFileSync(
    path,
    zip(
      [
        { name: "turns.csv", text: csv },
        { name: "daemon.err.log", text: "é ünïcode\n".repeat(500) },
      ],
      new Date(2026, 11, 5, 12, 30, 10)
    )
  );

  const listing = Bun.spawnSync(["unzip", "-Z1", path]).stdout.toString();
  expect(listing.trim().split("\n")).toEqual(["turns.csv", "daemon.err.log"]);
  expect(Bun.spawnSync(["unzip", "-p", path, "turns.csv"]).stdout.toString()).toBe(csv);
  expect(Bun.spawnSync(["unzip", "-tq", path]).exitCode).toBe(0);
});
