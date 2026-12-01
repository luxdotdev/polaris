import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionId } from "@polaris/protocol";
import { Effect, Exit, Scope } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { bridgeFiles } from "./bridgeFiles.ts";

const sessionId = SessionId.make("ses/1");

const URL_A = `http://127.0.0.1:4100/mcp/${"a1".repeat(32)}`;

const URL_B = `http://127.0.0.1:4100/mcp/${"b2".repeat(32)}`;

const hold = async (files: ReturnType<typeof bridgeFiles>, name: string, url: string) => {
  const scope = Effect.runSync(Scope.make());
  const entry = await Effect.runPromise(Scope.provide(files.hold(sessionId, name, url), scope));

  return {
    entry,
    file: entry.args.at(-1) ?? "",
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
};

test("an entry runs this binary's mcp-bridge on a user-only file holding the URL, and nothing else names it", async () => {
  const dir = join(tempDir("polaris-bridge-files-"), "mcp-bridge");
  const files = bridgeFiles(dir, undefined, ["/opt/polaris/bin/polaris"]);
  const { entry, file } = await hold(files, "polaris", URL_A);

  expect(entry).toEqual({
    name: "polaris",
    command: "/opt/polaris/bin/polaris",
    args: ["mcp-bridge", file],
    env: [],
  });
  expect(JSON.stringify(entry)).not.toContain("a1a1");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ url: URL_A });

  if (process.platform !== "win32") {
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  }
});

test("a session reopened before its old open closes keeps its new file when the old one goes", async () => {
  const dir = tempDir("polaris-bridge-files-");
  const files = bridgeFiles(dir);
  const old = await hold(files, "polaris", URL_A);
  const fresh = await hold(files, "polaris", URL_B);

  await old.close();

  expect(existsSync(old.file)).toBe(false);
  expect(JSON.parse(readFileSync(fresh.file, "utf8"))).toEqual({ url: URL_B });

  await fresh.close();
  expect(readdirSync(dir)).toEqual([]);
});

test("files an earlier Daemon left behind are removed by the first write", async () => {
  const dir = tempDir("polaris-bridge-files-");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "ses-old.polaris.0011223344556677.json"), JSON.stringify({ url: URL_A }));

  const { file } = await hold(bridgeFiles(dir), "polaris_desktop", URL_B);

  expect(readdirSync(dir).map((name) => join(dir, name))).toEqual([file]);
});
