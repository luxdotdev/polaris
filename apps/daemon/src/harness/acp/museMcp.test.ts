import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApprovalDecision, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { DesktopMcp } from "../desktop/service.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { MUSE } from "./harnesses.ts";
import { musePreApprovalServers } from "./museMcp.ts";
import { fakeBinary } from "./testing/harness.ts";
import { scratchMuseConfig } from "./testing/museTrust.ts";

const writeUserServer = (configDir: string, name: string) =>
  writeFileSync(
    join(configDir, "settings.json"),
    JSON.stringify({ schema_version: 1, mcpServers: { [name]: { command: "unused-fixture" } } })
  );

test.each([
  ["polaris.desktop", ["polaris"]],
  ["polaris desktop", ["polaris"]],
  ["polaris@desktop", ["polaris"]],
  ["polaris/desktop", ["polaris"]],
  ["polaris:desktop", ["polaris"]],
  ["polaris+desktop", ["polaris"]],
  ["polaris—desktop", ["polaris"]],
  ["polaris𐐀desktop", ["polaris"]],
  ["polaris_!neighbor", ["polaris_desktop"]],
  ["Polaris.desktop", ["polaris", "polaris_desktop"]],
  ["polaris.sidecar", ["polaris", "polaris_desktop"]],
] as const)("Muse pre-approval with user server %s", async (name, expected) => {
  const root = newTempDir("muse-collision-");
  const config = scratchMuseConfig(root);

  try {
    writeUserServer(config.dir, name);

    const eligible = await Effect.runPromise(
      musePreApprovalServers(["polaris", "polaris_desktop"])
    );

    expect([...eligible]).toEqual([...expected]);
  } finally {
    config.restore();
    removeTempDir(root);
  }
});

const permission = (name: string) => ({
  permission: {
    toolCall: { toolCallId: name, name, kind: "other", status: "pending" },
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "deny", name: "Reject once", kind: "reject_once" },
    ],
  },
});

const sessionId = SessionId.make("muse-collision-routing");

const colliding = "mcp__polaris_desktop__snapshot";

const unrelated = "mcp__polaris__visualize";

const desktop = DesktopMcp.of({
  bindRequests: () => Effect.void,
  forSession: () =>
    Effect.succeed({
      url: Effect.succeed("http://127.0.0.1:9/desktop-fixture"),
      tools: [],
      instructions: "",
      callSeconds: 60,
    }),
});

// Muse ships for macOS and Linux only: a Windows .cmd shim refuses its -c JSON argv.
const posixOnly = process.platform === "win32" ? test.skip : test;

posixOnly(
  "Muse routes a colliding ACP tool to Approval and pre-approves an unrelated tool",
  async () => {
    const fake = fakeBinary({
      setup: {
        configOptions: [
          {
            id: "mode",
            category: "mode",
            name: "Mode",
            type: "select",
            currentValue: "onRequest",
            options: [{ value: "onRequest", name: "On request" }],
          },
        ],
      },
      prompts: [{ steps: [permission(colliding), permission(unrelated)] }],
    });

    const config = scratchMuseConfig(fake.dir);

    try {
      config.trust(fake.dir);
      writeUserServer(config.dir, "polaris.desktop");

      const events = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({
              harness: MUSE,
              binaryPath: () => fake.binary,
              bridgeDir: join(fake.dir, "bridge"),
              desktop,
            });

            const session = yield* driver.open({
              sessionId,
              cwd: fake.dir,
              permissionMode: "auto",
              model: null,
              effort: null,
              resumeCursor: null,
              constellations: [
                {
                  sessionId,
                  url: "http://127.0.0.1:9/polaris-fixture",
                  role: "Plain",
                  tools: [],
                  instructions: "",
                },
              ],
            });

            yield* session.sendTurn({
              turnId: TurnId.make("muse-collision-turn"),
              prompt: "Check which calls need approval; do not execute any tools.",
              attachments: [],
              model: null,
              effort: null,
            });

            return yield* session.events.pipe(
              Stream.tap((event) =>
                HarnessEvent.$is("ApprovalRequested")(event)
                  ? session.respond(
                      event.requestId,
                      ApprovalDecision.cases.Deny.make({ reason: null })
                    )
                  : Effect.void
              ),
              Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
              Stream.runCollect
            );
          })
        ).pipe(Effect.timeout("15 seconds"))
      );

      expect(
        events.filter(HarnessEvent.$is("ApprovalRequested")).map(({ title }) => title)
      ).toEqual([colliding]);
      expect(events.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({ status: "completed" });
      expect(
        fake.received().flatMap(({ method, result }) => (method === undefined ? [result] : []))
      ).toEqual([
        { outcome: { outcome: "selected", optionId: "deny" } },
        { outcome: { outcome: "selected", optionId: "allow" } },
      ]);
    } finally {
      config.restore();
      fake.remove();
    }
  },
  60_000
);
