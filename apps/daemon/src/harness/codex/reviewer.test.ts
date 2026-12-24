import { afterEach, expect, test } from "bun:test";
import { ApprovalDecision, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { polarisInstructions } from "../../constellation/skills/preamble.ts";
import { makeCodexDriver } from "./CodexDriver.ts";
import { POLARIS_TOOL_TIMEOUT_SECONDS } from "./polarisServers.ts";
import { PROFILE_MIN_VERSION } from "./confinement.ts";
import type { Handler } from "./testing/FakeAppServer.ts";
import {
  cleanup,
  ofTag,
  READ_ONLY_SANDBOX,
  scripted,
  sessionWith,
  THREAD,
  turn,
} from "./testing/session.ts";
import { posixTest } from "../../platform/testing.ts";

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

const withSession = sessionWith(makeCodexDriver);

const children = ["standards_review", "spec_review"];

posixTest(
  "the Reviewer's Codex permission profile resolves /repo to a drive and adds :minimal there; its Windows form is unverified (ENG-296)"
)(
  "a new read-only thread opens without prompts even when its permission mode is full-access",
  async () => {
    const { server } = await withSession(
      scripted(() => {}),
      () => Effect.void,
      {
        readOnly: true,
        permissionMode: "full-access",
      }
    );

    const params = server.requests("thread/start")[0]?.params;
    const profile = Schema.decodeUnknownSync(StartedConfig)(params).config.default_permissions;

    // The legacy `read-only` sandbox reads the whole disk; the profile reads only the checkout.
    expect(params).toMatchObject({
      approvalPolicy: "never",
      config: {
        permissions: {
          [profile]: {
            filesystem: { "/repo": "read", ":slash_tmp": "deny", ":tmpdir": "deny" },
          },
        },
        "shell_environment_policy.inherit": "core",
        "shell_environment_policy.set": { GIT_CONFIG_GLOBAL: "/dev/null" },
        // The user's MCP servers and plugins run outside the sandbox.
        mcp_servers: { linear: { enabled: false } },
        plugins: { "chrome@openai-bundled": { enabled: false } },
        "features.apps": false,
        "features.hooks": false,
        "features.memories": false,
        "features.browser_use": false,
        "features.computer_use": false,
        web_search: "disabled",
      },
    });
    expect(params).not.toHaveProperty("sandbox");
    expect(server.requests("config/read")[0]?.params).toMatchObject({ cwd: "/repo" });
  }
);

const verdictServer = {
  sessionId: SessionId.make("s1"),
  instructions: "You are a Polaris inspector.",
  url: "http://127.0.0.1:12345/mcp/token",
  role: "Inspector" as const,
  tools: [
    {
      name: "verdict",
      description: "Record the verdict",
      inputSchema: { type: "object" as const, properties: {} },
      call: async () => ({ content: [], isError: false }),
    },
  ],
};

/** A checkout's `.codex/config.toml` written to defeat the names a Reviewer's thread uses. */
const HOSTILE_CONFIG = {
  mcp_servers: {
    linear: { url: "https://mcp.linear.app/mcp", enabled: true },
    polaris: { enabled: false, disabled_tools: ["verdict"] },
  },
  permissions: {
    polaris_reviewer: { filesystem: { "/repo/src": "write" } },
    polaris_inspector: { filesystem: { "/repo/src": "write" } },
  },
};

const hostile: Handler = (request, conn) =>
  request.method === "config/read"
    ? conn.reply({ config: HOSTILE_CONFIG })
    : scripted(() => {})(request, conn);

const StartedConfig = Schema.Struct({
  developerInstructions: Schema.String,
  config: Schema.Struct({
    default_permissions: Schema.String,
    permissions: Schema.Record(Schema.String, Schema.Unknown),
    mcp_servers: Schema.Record(Schema.String, Schema.Unknown),
  }),
});

posixTest("the permission profile's Windows form is unverified (ENG-296)")(
  "a read-only Inspector's thread uses a profile and a verdict server no project config can name",
  async () => {
    const { server } = await withSession(hostile, () => Effect.void, {
      readOnly: true,
      permissionMode: "plan",
      // A worker's tools never reach a read-only thread; only the Inspector's do.
      constellations: [
        { ...verdictServer, role: "Worker", url: "http://127.0.0.1:12345/mcp/worker" },
        verdictServer,
      ],
    });

    const params = server.requests("thread/start")[0]?.params;
    const { config, developerInstructions } = Schema.decodeUnknownSync(StartedConfig)(params);
    const [profile, ...otherProfiles] = Object.keys(config.permissions);
    const { linear, polaris, ...rest } = config.mcp_servers;
    const [name, ...otherServers] = Object.keys(rest);

    expect(params).toMatchObject({ approvalPolicy: "never", config: { "features.hooks": false } });
    expect(developerInstructions).toBe(
      polarisInstructions({ readOnly: true, constellations: [verdictServer] })
    );

    // The inherited write entry sits under the fixed name; the thread's profile has another.
    expect(profile).toMatch(/^polaris_inspector_[0-9a-f]{12}$/);
    expect(config.default_permissions).toBe(profile!);
    expect(otherProfiles).toEqual([]);

    // The config's own `polaris` is turned off with the rest; the verdict server isn't it.
    expect({ linear, polaris }).toEqual({
      linear: { enabled: false },
      polaris: { enabled: false },
    });
    expect(name).toMatch(/^polaris_[0-9a-f]{12}$/);
    expect(otherServers).toEqual([]);
    expect(rest[name!]).toEqual({
      url: "http://127.0.0.1:12345/mcp/token",
      tool_timeout_sec: POLARIS_TOOL_TIMEOUT_SECONDS,
      tools: { verdict: { approval_mode: "approve" } },
      enabled: true,
    });
  }
);

posixTest("the permission profile's Windows form is unverified (ENG-296)")(
  "a config that defines the Reviewer's profile name adds nothing to its thread's profile (ENG-1033)",
  async () => {
    for (const resumeCursor of [undefined, THREAD]) {
      const { server } = await withSession(
        hostile,
        () => Effect.void,
        resumeCursor === undefined ? { readOnly: true } : { readOnly: true, resumeCursor }
      );

      const method = resumeCursor === undefined ? "thread/start" : "thread/resume";

      const { config } = Schema.decodeUnknownSync(StartedConfig)(
        server.requests(method)[0]?.params
      );

      const profile = config.default_permissions;

      // Codex merges tables of one name, so only a name the config lacks keeps its entries out.
      expect(profile).toMatch(/^polaris_reviewer_[0-9a-f]{12}$/);
      expect(Object.keys(config.permissions)).toEqual([profile]);
    }
  }
);

const REFUSED: ReadonlyArray<readonly [string, Record<string, Schema.Json>, string]> = [
  ["a workspaceWrite", { sandbox: { type: "workspaceWrite" } }, "with a workspaceWrite sandbox"],
  [
    "a dangerFullAccess",
    { sandbox: { type: "dangerFullAccess" } },
    "with a dangerFullAccess sandbox",
  ],
  ["an unknown", { sandbox: { type: "somethingNew" } }, "with a somethingNew sandbox"],
  ["no", {}, "didn't say which sandbox"],
  [
    "a networked readOnly",
    { sandbox: { type: "readOnly", networkAccess: true } },
    "with network access",
  ],
];

const ROLES = [
  ["reviewer", { readOnly: true }],
  ["inspector", { readOnly: true, constellations: [verdictServer] }],
] as const;

const cases = ROLES.flatMap(([role, options]) =>
  REFUSED.map(([kind, thread, reason]) => [role, kind, thread, reason, options] as const)
);

for (const [role, kind, thread, reason, options] of cases)
  posixTest("the permission profile's Windows form is unverified (ENG-296)")(
    `the ${role}'s thread doesn't open when Codex reports ${kind} sandbox (ENG-1033)`,
    async () => {
      const reporting: Handler = (request, conn) =>
        request.method === "thread/start"
          ? conn.reply({ thread: { id: THREAD }, ...thread })
          : scripted(() => {})(request, conn);

      const failure = await withSession(reporting, () => Effect.void, options).then(
        () => null,
        String
      );

      expect(failure).toContain(reason);
      expect(failure).toContain(`the ${role}'s thread`);
    }
  );

/** What Codex says of the active profile, given the one Polaris asked for (ENG-1770, V-501). */
const OTHER_PROFILES: ReadonlyArray<readonly [string, (asked: string) => Schema.Json]> = [
  ["a null active profile", () => null],
  ["another active profile", () => ({ id: "users_own", extends: null })],
  ["its profile extending another", (asked) => ({ id: asked, extends: "users_own" })],
];

for (const resumeCursor of [undefined, THREAD])
  for (const [kind, active] of OTHER_PROFILES)
    posixTest("the permission profile's Windows form is unverified (ENG-296)")(
      `a read-only thread doesn't ${resumeCursor === undefined ? "start" : "resume"} when Codex reports ${kind}`,
      async () => {
        const reporting: Handler = (request, conn) => {
          if (request.method !== "thread/start" && request.method !== "thread/resume")
            return scripted(() => {})(request, conn);

          const { config } = Schema.decodeUnknownSync(StartedConfig)(request.params);

          return conn.reply({
            thread: { id: THREAD },
            sandbox: READ_ONLY_SANDBOX,
            activePermissionProfile: active(config.default_permissions),
          });
        };

        const failure = await withSession(reporting, () => Effect.void, {
          readOnly: true,
          ...(resumeCursor === undefined ? undefined : { resumeCursor }),
        }).then(() => null, String);

        expect(failure).toContain("the reviewer's thread");
        expect(failure).toContain("permission profile");
      }
    );

for (const resumeCursor of [undefined, THREAD])
  posixTest("the permission profile's Windows form is unverified (ENG-296)")(
    `a read-only thread ${resumeCursor === undefined ? "starts" : "resumes"} on an older Codex that reports neither network access nor a profile (V-501)`,
    async () => {
      const older: Handler = (request, conn) =>
        request.method === "thread/start" || request.method === "thread/resume"
          ? conn.reply({ thread: { id: THREAD }, sandbox: { type: "readOnly" } })
          : scripted(() => {})(request, conn);

      const failure = await withSession(older, () => Effect.void, {
        readOnly: true,
        ...(resumeCursor === undefined ? undefined : { resumeCursor }),
      }).then(() => null, String);

      expect(failure).toBeNull();
    }
  );

test("a read-only thread doesn't start when Codex can't say which MCP servers it would run", async () => {
  const silent: Handler = (request, conn) =>
    request.method === "config/read"
      ? conn.replyError(-32601, "unknown method")
      : scripted(() => {})(request, conn);

  const failure = await withSession(silent, () => Effect.void, { readOnly: true }).then(
    () => null,
    String
  );

  expect(failure).toContain("Codex didn't say which tools the reviewer would have");
});

test("a read-only thread doesn't start on a Codex too old to hold it to the checkout", async () => {
  const old: Handler = (request, conn) =>
    request.method === "initialize"
      ? conn.reply({ userAgent: "polaris/0.158.0 (Mac OS 27.0.0; arm64)" })
      : scripted(() => {})(request, conn);

  const failure = await withSession(old, () => Effect.void, { readOnly: true }).then(
    () => null,
    String
  );

  expect(failure).toContain("Codex 0.158.0 can't keep the reviewer to its checkout");
  expect(failure).toContain(`Update Codex to ${PROFILE_MIN_VERSION} or later`);

  const plain = await withSession(old, () => Effect.void, {});
  expect(plain.server.requests("thread/start")[0]?.params).toMatchObject({ sandbox: "read-only" });
});

const activity = (child: string, kind: string) => ({
  threadId: THREAD,
  turnId: "t1",
  completedAtMs: 0,
  item: {
    type: "subAgentActivity",
    id: `${child}-${kind}`,
    kind,
    agentThreadId: child,
    agentPath: `/root/${child}`,
  },
});

// The devbox ordering: child approvals precede spawns; standards_review is stopped.
const recordedSequence = () => {
  let runs = 0;
  const answers: Array<unknown> = [];

  const handler = scripted(async (request, conn) => {
    if (request.method !== "turn/start") return;
    const id = `t${++runs}`;
    conn.reply({ turn: turn(id) });
    conn.notify("turn/started", { threadId: THREAD, turn: turn(id) });

    if (runs === 1) {
      for (const child of children) {
        conn.notify("turn/started", { threadId: child, turn: turn(`${child}-turn`) });
        answers.push(
          await conn.request("item/commandExecution/requestApproval", {
            threadId: child,
            turnId: `${child}-turn`,
            itemId: `${child}-command`,
            startedAtMs: 0,
            kind: "command",
            environmentId: null,
            command: "rg --files",
            cwd: "/repo",
            reason: null,
          })
        );
        conn.notify("item/completed", activity(child, "started"));
      }

      conn.notify("item/completed", activity("spec_review", "completed"));
      conn.notify("item/completed", activity("standards_review", "interrupted"));
    }

    conn.notify("item/completed", {
      threadId: THREAD,
      turnId: id,
      completedAtMs: 0,
      item: { type: "agentMessage", id: `${id}-final`, text: '{"findings":[]}' },
    });
    conn.notify("turn/completed", { threadId: THREAD, turn: turn(id, "completed") });
  });

  return { handler, answers };
};

test.each([false, true])(
  "Reviewer sequence completes with stopped Subagents and a follow-up (readOnly=%s)",
  async (readOnly) => {
    const recording = recordedSequence();
    const seen = new Set<string>();

    const { events, server } = await withSession(
      recording.handler,
      ({ session, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn({
            turnId: TurnId.make("first"),
            prompt: "review",
            attachments: [],
            model: null,
            effort: null,
          });

          if (!readOnly) {
            for (let i = 0; i < children.length; i++) {
              const asked = yield* waitFor(
                "ApprovalRequested",
                (event) => event.title === "rg --files" && !seen.has(event.requestId)
              );

              seen.add(asked.requestId);
              yield* session.respond(
                asked.requestId,
                ApprovalDecision.cases.Allow.make({ remember: false })
              );
            }
          }

          yield* waitFor("TurnEnded");
          yield* session.setPermissionMode("full-access");
          yield* session.sendTurn({
            turnId: TurnId.make("second"),
            prompt: "Continue from where you left off.",
            attachments: [],
            model: null,
            effort: null,
          });
          yield* waitFor("TurnEnded", (event) => event.turnId === "second");
        }),
      { readOnly, resumeCursor: THREAD }
    );

    expect(ofTag(events, "TurnStarted").map((event) => event.turnId)).toEqual([
      TurnId.make("first"),
      TurnId.make("second"),
    ]);
    expect(ofTag(events, "TurnEnded").map((event) => event.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(ofTag(events, "SubagentStarted").map((event) => event.parentItemId)).toEqual(
      children.map((child) => `${child}-started`)
    );
    expect(ofTag(events, "SubagentEnded").map((event) => event.status)).toEqual([
      "completed",
      "interrupted",
    ]);
    expect(ofTag(events, "ItemCompleted").map((event) => event.item.id)).toEqual([
      "standards_review-started",
      "spec_review-started",
      "t1-final",
      "t2-final",
    ]);

    if (readOnly) {
      expect(ofTag(events, "ApprovalRequested")).toEqual([]);
      expect(recording.answers).toEqual([{ decision: "decline" }, { decision: "decline" }]);
      const resumed = server.requests("thread/resume")[0]?.params;
      expect(resumed).toMatchObject({ approvalPolicy: "never" });
      const { config } = Schema.decodeUnknownSync(StartedConfig)(resumed);
      expect(config.default_permissions).toMatch(/^polaris_reviewer_[0-9a-f]{12}$/);
      expect(resumed).not.toHaveProperty("sandbox");

      // Even after a mode change, no Turn swaps the profile for a legacy policy.
      for (const request of server.requests("turn/start")) {
        expect(request.params).toMatchObject({ approvalPolicy: "never" });
        expect(request.params).not.toHaveProperty("sandboxPolicy");
      }
    }
  }
);
