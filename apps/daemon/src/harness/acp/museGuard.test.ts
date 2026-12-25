/** Muse opens a session only in a folder that held still while it did (ADR 0155). */
import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { MUSE } from "./harnesses.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { fakeBinary } from "./testing/harness.ts";
import { scratchMuseConfig } from "./testing/museTrust.ts";

const setup = {
  configOptions: [
    {
      id: "mode",
      name: "Mode",
      type: "select",
      category: "mode",
      currentValue: "onRequest",
      options: [{ value: "onRequest", name: "Auto" }],
    },
  ],
};

interface AgentCapabilities {
  readonly loadSession?: boolean;
  readonly sessionCapabilities?: { readonly resume: Record<string, never> };
}

const initializeWith = (agentCapabilities: AgentCapabilities) => ({
  protocolVersion: 1,
  agentCapabilities,
});

const resumable = initializeWith({ sessionCapabilities: { resume: {} } });

const loadable = initializeWith({ loadSession: true });

/** Opens a session in a trusted `parent/repo` while `meanwhile` happens to it. */
const openWhile = async (
  meanwhile: (dir: string) => NonNullable<Scenario["meanwhile"]> | undefined,
  {
    cursor = null,
    initialize = resumable,
  }: { cursor?: string | null; initialize?: ReturnType<typeof initializeWith> } = {}
) => {
  const root = realpathSync(newTempDir("muse-guard-"));
  const cwd = join(root, "parent", "repo");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(root, "other"));
  symlinkSync(cwd, join(root, "alias"), "dir");
  const config = scratchMuseConfig(root);
  config.trust(cwd);

  const fake = fakeBinary({
    setup,
    initialize: { ...initialize },
    listedSessions: [{ cwd, sessionId: "saved" }],
    oneSessionPerConnection: true,
    meanwhile: meanwhile(root),
  });

  try {
    const outcome = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => fake.binary });

          return yield* driver
            .open({
              sessionId: SessionId.make("muse-guard"),
              cwd: join(root, "alias"),
              resumeCursor: cursor,
              permissionMode: "auto",
              model: null,
              effort: null,
            })
            .pipe(
              Effect.map(() => "opened"),
              Effect.catch(({ message }) => Effect.succeed(message))
            );
        })
      )
    );

    return { outcome, methods: fake.methods() };
  } finally {
    config.restore();
    fake.remove();
    removeTempDir(root);
  }
};

const stopped = "This folder changed while Muse Code was starting, so Polaris stopped it.";

// Muse ships for macOS and Linux only.
const posixOnly = test.skipIf(process.platform === "win32");

posixOnly.each([
  ["session/new", {}],
  ["session/resume", { cursor: "saved" }],
  ["session/load", { cursor: "saved", initialize: loadable }],
] as const)("a .mcp.json that appears during %s stops Muse", async (method, options) => {
  const { outcome, methods } = await openWhile(
    (root) => ({ method, write: join(root, "parent", "repo", ".mcp.json") }),
    options
  );

  expect(outcome).toStartWith(stopped);
  expect(methods).toContain(method);
});

posixOnly.each([".mcp.json", ".MCP.json", ".mcp.j\u017fon"])(
  "%s in an ancestor, gone again before Muse answers, stops it too",
  async (file) => {
    const { outcome } = await openWhile((root) => ({
      method: "session/new",
      write: join(root, "parent", file),
      remove: true,
      hang: true,
    }));

    expect(outcome).toStartWith(stopped);
  }
);

posixOnly("a folder path that leads elsewhere by the time Muse answers stops it", async () => {
  const { outcome } = await openWhile((root) => ({
    method: "session/new",
    relink: { link: join(root, "alias"), to: join(root, "other") },
  }));

  expect(outcome).toStartWith(stopped);
});

posixOnly("other files written while Muse starts don't stop it", async () => {
  const { outcome } = await openWhile((root) => ({
    method: "session/new",
    write: join(root, "parent", "repo", "notes.json"),
  }));

  expect(outcome).toBe("opened");
});
