/**
 * `schedule` retried under the same requestId after a Daemon restart (ENG-1512): over real MCP
 * HTTP against the live scheduler on a SQLite file, so only durable receipts can answer the retry.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ConstellationId, ScheduleId, SessionId, WorkspaceId } from "@polaris/protocol";
import { Effect, Layer, Schema } from "effect";
import { makeFakeDriver, makeFakes } from "../../engine/testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import {
  daemon,
  permissivePolicy,
  registerWorkspace,
  startedBy,
  startSession,
  stateFile,
  testClock,
} from "../../schedules/live.testing.ts";
import type { FireRefusal } from "../../schedules/policy.ts";
import { Schedules } from "../../schedules/service.ts";
import type { EventStore } from "../../store/EventStore.ts";
import { McpBinding } from "../binding.ts";
import { mcpHttp } from "../http.ts";
import { fakeCommands } from "../testing.ts";
import { McpTokens } from "../tokens.ts";
import { ScheduleHostTime } from "./schedules.ts";

const AGENT = SessionId.make("s-agent");

const NOW = "2026-12-10T15:00:00.000Z";

const textParts = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

interface Said {
  readonly error: boolean;
  readonly text: string;
}

type Call = (input: Readonly<Record<string, Schema.Json>>) => Promise<Said>;

/** One Daemon's life over `filename`: `schedule` as AGENT's own MCP connection to it. */
const lifetime = <A>(
  world: {
    readonly filename: string;
    readonly root: string;
    readonly clock: ReturnType<typeof testClock>;
    readonly refuse: () => FireRefusal | null;
  },
  use: (
    call: Call,
    workspace: WorkspaceId | null
  ) => Effect.Effect<A, unknown, Schedules | EventStore>,
  first: boolean
) => {
  const clients: Array<Client> = [];

  const layer = Layer.mergeAll(
    daemon({
      filename: world.filename,
      driver: makeFakeDriver("claude"),
      fakes: makeFakes(),
      clock: world.clock,
      policy: permissivePolicy(world.refuse),
    }),
    McpTokens.layer(join(world.root, "tokens.sqlite")),
    Layer.succeed(ScheduleHostTime, { zone: () => "America/New_York", now: () => new Date(NOW) })
  );

  const program = Effect.gen(function* () {
    let workspace: WorkspaceId | null = null;

    if (first) {
      workspace = yield* registerWorkspace;
      yield* startSession(workspace, AGENT);
    }

    const { origin } = yield* mcpHttp(fakeCommands().commands);
    const tokens = yield* McpTokens;

    const token = yield* tokens.issue(
      McpBinding.cases.Plain.make({
        sessionId: AGENT,
        constellationId: ConstellationId.make("c-agent"),
        workspaceId: workspace ?? WorkspaceId.make("ws"),
      })
    );

    const client = new Client({ name: "schedules-restart", version: "1" });
    clients.push(client);
    // SAFETY: the SDK's optional sessionId differs only under exactOptionalPropertyTypes.
    yield* Effect.promise(() =>
      client.connect(
        new StreamableHTTPClientTransport(new URL(`${origin}/mcp/${token}`)) as Transport
      )
    );

    const call: Call = async (input) => {
      const result = await client.callTool({ name: "schedule", arguments: input });

      return {
        error: result.isError === true,
        text: textParts(result.content)
          .map((part) => part.text)
          .join("\n"),
      };
    };

    return yield* use(call, workspace);
  });

  return Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(layer))).finally(() =>
    Promise.all(clients.map((client) => client.close()))
  );
};

const say = (call: Call, input: Readonly<Record<string, Schema.Json>>) =>
  Effect.promise(() => call(input));

const scheduleOf = (shortId: string) =>
  Effect.flatMap(Schedules, (schedules) =>
    Effect.map(schedules.list({}, { kind: "user" }), ({ schedules: all }) =>
      all.find((s) => s.shortId === shortId)!
    )
  );

const world = async () => {
  const root = newTempDir("pl-m-sched-restart-", { short: true });
  let refusal: FireRefusal | null = null;
  const clock = testClock();
  await Effect.runPromise(clock.setTime(Date.parse(NOW)));

  return {
    root,
    clock,
    filename: stateFile(),
    refuse: () => refusal,
    refuseWith: (next: FireRefusal | null) => {
      refusal = next;
    },
    [Symbol.dispose]: () => removeTempDir(root),
  };
};

test("a same-requestId run and cancel after a restart replay their receipts instead of acting again", async () => {
  using w = await world();

  const before = await lifetime(
    w,
    (call) =>
      Effect.gen(function* () {
        yield* say(call, { message: "Nightly triage", cron: "0 9 * * *", requestId: "make-1" });
        yield* say(call, { message: "Weekly report", cron: "0 9 * * 1", requestId: "make-2" });

        const ran = yield* say(call, { run: "s1", requestId: "run-1" });
        const cancelled = yield* say(call, { cancel: "s2", requestId: "cancel-1" });

        expect(ran.text).toStartWith("Ran s1 now: started session ");
        expect(cancelled).toEqual({ error: false, text: "Cancelled s2. It won't fire again." });
        expect(yield* startedBy((yield* scheduleOf("s1")).id)).toHaveLength(1);

        return { ran, cancelled };
      }),
    true
  );

  await lifetime(
    w,
    (call) =>
      Effect.gen(function* () {
        expect(yield* say(call, { run: "s1", requestId: "run-1" })).toEqual(before.ran);
        expect(yield* say(call, { cancel: "s2", requestId: "cancel-1" })).toEqual(before.cancelled);

        const s1 = yield* scheduleOf("s1");

        expect(yield* startedBy(s1.id)).toHaveLength(1);

        // A new key is a new call: it fires again, and finds s2 gone.
        yield* say(call, { run: "s1", requestId: "run-2" });
        expect(yield* startedBy(s1.id)).toHaveLength(2);
        expect((yield* say(call, { cancel: "s2", requestId: "cancel-2" })).text).toStartWith(
          "E-SCHEDULE-UNKNOWN:"
        );
      }),
    false
  );
});

test("a failed run is an error with its fix, and its retry after a restart reports it without firing again", async () => {
  using w = await world();

  const failed = await lifetime(
    w,
    (call) =>
      Effect.gen(function* () {
        yield* say(call, { message: "Nightly triage", cron: "0 9 * * *", requestId: "make-1" });
        // A detail past the protocol's 500 characters is cut when recorded, and again in the answer.
        w.refuseWith({
          reason: "limit",
          detail: `This Host already runs 8 sessions${" ".repeat(600)}.`,
        });

        return yield* say(call, { run: "s1", requestId: "run-1" });
      }),
    true
  );

  expect(failed).toEqual({
    error: true,
    text: 'E-SCHEDULE-RUN: Ran s1 now, but it failed: This Host already runs 8 sessions …. Nothing was sent.\nFix: Wait for a running session to finish, or ask the user to raise the limit, then call schedule {run: "s1"} again with a new requestId.',
  });

  w.refuseWith(null);
  await lifetime(
    w,
    (call) =>
      Effect.gen(function* () {
        expect(yield* say(call, { run: "s1", requestId: "run-1" })).toEqual(failed);
        const s1 = yield* scheduleOf("s1");

        expect(s1.consecutiveFailures).toBe(1);
        expect(yield* startedBy(ScheduleId.make(s1.id))).toHaveLength(0);
      }),
    false
  );
});
