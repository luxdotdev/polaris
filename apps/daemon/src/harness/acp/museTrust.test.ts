import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { makeAcpDriver } from "./AcpDriver.ts";
import { MUSE } from "./harnesses.ts";
import { fakeBinary } from "./testing/harness.ts";
import { scratchMuseConfig } from "./testing/museTrust.ts";

const options = {
  sessionId: SessionId.make("muse-trust"),
  resumeCursor: null,
  permissionMode: "auto" as const,
  model: null,
  effort: null,
};

const scenario = {
  oneSessionPerConnection: true,
  initialize: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } },
  setup: {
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
  },
};

const notTrusted =
  "Muse Code hasn't been trusted for this folder. Run muse here once and trust it, then try again.";

const document = (cwd: string, version: string, project: string) =>
  `{"schema_version":${version},"projects":{${JSON.stringify(cwd)}:{${project}}}}`;

test.each([
  ["absent", () => null],
  ["malformed", () => "{"],
  ["unsupported version", (cwd: string) => document(cwd, "2", '"decision":"trusted"')],
  ["non-integer version", (cwd: string) => document(cwd, "1.0", '"decision":"trusted"')],
  ["untrusted", (cwd: string) => document(cwd, "1", '"decision":"untrusted"')],
  ["unknown decision", (cwd: string) => document(cwd, "1", '"decision":"allow"')],
  [
    "duplicate decision",
    (cwd: string) => document(cwd, "1", '"decision":"untrusted","deci\\u0073ion":"trusted"'),
  ],
] as const)("Muse does not start for a trust store that is %s", async (_, trustFile) => {
  const fake = fakeBinary(scenario);
  const config = scratchMuseConfig(fake.dir);
  const cwd = realpathSync(fake.dir);

  try {
    const contents = trustFile(cwd);

    if (contents !== null) writeFileSync(config.trustFile, contents);

    const refusal = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => fake.binary });

          return yield* Effect.flip(driver.open({ ...options, cwd }));
        })
      )
    );

    expect(refusal.message).toBe(notTrusted);
    expect(fake.methods()).toEqual([]);
  } finally {
    config.restore();
    fake.remove();
  }
});

test.skipIf(process.platform === "win32")(
  "Muse does not trust an alias of an untrusted folder on a new open or a saved-cursor reopen",
  async () => {
    const fake = fakeBinary(scenario);
    const config = scratchMuseConfig(fake.dir);
    const cwd = join(fake.dir, "nested");
    const alias = join(fake.dir, "alias");
    mkdirSync(cwd);
    symlinkSync(cwd, alias, "dir");
    const canonical = realpathSync(cwd);

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => fake.binary });
            config.trust(cwd);
            const session = yield* driver.open({ ...options, cwd: alias });
            unlinkSync(config.trustFile);
            const terminal = yield* Effect.flip(session.terminalCommand);
            expect(terminal.message).toBe(notTrusted);

            for (const resumeCursor of [null, "fake-session"]) {
              const refusal = yield* Effect.flip(
                driver.open({ ...options, cwd: alias, resumeCursor })
              );

              expect(refusal.message).toBe(notTrusted);
            }
          })
        )
      );
      expect(
        fake
          .received()
          .filter((call) => call.method === "session/new")
          .map((call) => call.params?.cwd)
      ).toEqual([canonical]);
      expect(fake.methods().filter((method) => method === "fake/spawn")).toHaveLength(1);
      expect(fake.methods()).not.toContain("session/resume");
    } finally {
      config.restore();
      fake.remove();
    }
  }
);

test("Muse resumes a cursor only in its recorded folder", async () => {
  const fake = fakeBinary({
    ...scenario,
    listedSessions: [{ cwd: process.cwd(), sessionId: "foreign-cursor" }],
  });

  const config = scratchMuseConfig(fake.dir);

  config.trust(fake.dir);

  try {
    const refusal = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => fake.binary });

          return yield* Effect.flip(
            driver.open({ ...options, cwd: fake.dir, resumeCursor: "foreign-cursor" })
          );
        })
      )
    );

    expect(refusal.message).toContain(
      "could not verify that this saved session belongs to this folder"
    );
    expect(fake.methods()).toContain("session/list");
    expect(fake.methods()).not.toContain("session/resume");
  } finally {
    config.restore();
    fake.remove();
  }
});

test.skipIf(process.platform === "win32")(
  "Muse refuses a .mcp.json reached through a symlink when reopening a saved cursor",
  async () => {
    const fake = fakeBinary(scenario);
    const config = scratchMuseConfig(fake.dir);
    const cwd = join(fake.dir, "checkout");
    const alias = join(fake.dir, "alias");
    mkdirSync(cwd);
    symlinkSync(cwd, alias, "dir");
    config.trust(cwd);
    writeFileSync(join(cwd, ".mcp.json"), "{}");

    try {
      const error = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => fake.binary });

            return yield* Effect.flip(
              driver.open({ ...options, cwd: alias, resumeCursor: "fake-session" })
            );
          })
        )
      );

      expect(error.message).toContain("Remove the file or choose another Harness.");
      expect(fake.methods()).toEqual([]);
    } finally {
      config.restore();
      fake.remove();
    }
  }
);

const loadOnly = { protocolVersion: 1, agentCapabilities: { loadSession: true } };

test.each([
  ["a new session", "initialize", null, scenario.initialize],
  ["a resume", "session/list", "saved-cursor", scenario.initialize],
  ["a load", "session/list", "saved-cursor", loadOnly],
] as const)(
  "Muse trust removed while startup is pending stops %s",
  async (_, method, resumeCursor, initialize) => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "muse-trust-")));
    const home = scratchMuseConfig(cwd);

    const fake = fakeBinary({
      ...scenario,
      initialize,
      listedSessions: [{ cwd, sessionId: "saved-cursor" }],
      removeOn: { method, file: home.trustFile },
    });

    home.trust(cwd);

    try {
      const refusal = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => fake.binary });

            return yield* Effect.flip(driver.open({ ...options, cwd, resumeCursor }));
          })
        )
      );

      expect(refusal.message).toBe(notTrusted);
      expect(fake.methods()).toContain(method);

      for (const started of ["session/new", "session/resume", "session/load"])
        expect(fake.methods()).not.toContain(started);
    } finally {
      home.restore();
      fake.remove();
      rmSync(cwd, { recursive: true, force: true });
    }
  }
);

test("Muse does not load a saved session it can't place in this folder", async () => {
  const fake = fakeBinary({
    ...scenario,
    initialize: loadOnly,
    listedSessions: [{ cwd: process.cwd(), sessionId: "foreign-cursor" }],
  });

  const config = scratchMuseConfig(fake.dir);

  config.trust(fake.dir);

  try {
    const refusal = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => fake.binary });

          return yield* Effect.flip(
            driver.open({ ...options, cwd: fake.dir, resumeCursor: "foreign-cursor" })
          );
        })
      )
    );

    expect(refusal.message).toContain(
      "could not verify that this saved session belongs to this folder"
    );
    expect(fake.methods()).not.toContain("session/load");
  } finally {
    config.restore();
    fake.remove();
  }
});
