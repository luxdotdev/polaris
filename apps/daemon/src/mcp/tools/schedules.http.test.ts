/**
 * `schedules` and `schedule` end to end (ENG-1512): agent sessions call them over real MCP HTTP
 * against a real store and the in-memory `Schedules`, on a fixed Host clock in New York.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  AttemptId,
  CommandId,
  ConstellationId,
  DomainEvent,
  NotGranted,
  ScheduleId,
  SchedulePlacement,
  ScheduleRule,
  ScheduleTarget,
  ScheduleTooOften,
  SessionId,
  TaskId,
  Workspace,
  WorkspaceId,
  WorktreeId,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, Schema, type Scope } from "effect";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { FOREIGN_CHAIN_REFUSAL } from "../../schedules/authority.ts";
import { Schedules } from "../../schedules/service.ts";
import { command, schedulesTest, TEST_NOW } from "../../schedules/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/patch.ts";
import { fixtureSession } from "../../vulnerabilities/service.testing.ts";
import { McpBinding } from "../binding.ts";
import { mcpHttp } from "../http.ts";
import { REMOTE_TOOLS } from "../remote/index.ts";
import { fakeCommands } from "../testing.ts";
import { McpTokens } from "../tokens.ts";
import { unavailableSessions } from "../sessions/index.ts";
import { attachSessionTools } from "./index.ts";
import { ScheduleHostTime, sessionScheduleTools } from "./schedules.ts";

const WEBAPP = WorkspaceId.make("ws-webapp");

const AGENT = SessionId.make("s-agent");

/** Works in a worktree: its repeating firings work there too. */
const TREE = SessionId.make("s-tree");

const OTHER = SessionId.make("s-other");

/** Works in a Workspace whose name runs to 20,000 characters. */
const LONG = SessionId.make("s-long");

const LONG_SPACE = WorkspaceId.make("ws-long");

/** The user declined its make-Schedules Grant. */
const DENIED = SessionId.make("s-denied");

/** A message the fake book refuses as another Starter chain's change. */
const FOREIGN = "Injected";

const seed = Effect.flatMap(EventStore, (store) =>
  store.commit({
    commandId: CommandId.make("seed"),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WEBAPP,
            path: "/code/webapp",
            name: "webapp",
            isGitRepo: true,
            worktreeRoot: "/code/webapp.worktrees",
            hidden: false,
            registeredAt: TEST_NOW,
          }),
        }),
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: LONG_SPACE,
            path: "/code/long",
            name: "very-long-workspace-name-".repeat(800),
            isGitRepo: true,
            worktreeRoot: "/code/long.worktrees",
            hidden: false,
            registeredAt: TEST_NOW,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(LONG, LONG_SPACE, "claude", "claude-opus-5-5"),
        }),
        ...[AGENT, OTHER, DENIED].map((id) =>
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(id, WEBAPP, "claude", "claude-opus-5-5"),
          })
        ),
        DomainEvent.cases.SessionCreated.make({
          session: patchSession(
            fixtureSession(TREE, WEBAPP, "codex", "gpt-6-sol", {
              cwd: "/code/webapp.worktrees/fix",
              worktreeId: WorktreeId.make("wt-fix"),
            }),
            { daybreak: true }
          ),
        }),
      ]),
  })
);

/** The contract's in-memory book, where every `* * * * *` is too often and DENIED is refused. */
const schedulesLayer = (agentLimit: number) =>
  Layer.effect(
    Schedules,
    Effect.map(Schedules, (inner) =>
      Schedules.of({
        ...inner,
        create: (input, by, commandId) =>
          by.kind === "agentSession" && by.sessionId === DENIED
            ? Effect.fail(new NotGranted({ what: "schedules.create", needed: "schedule" }))
            : inner.create(input, by, commandId),
        change: (ref, change, by, commandId) =>
          change.message === FOREIGN
            ? Effect.fail(
                new NotGranted({
                  what: "schedules.change",
                  needed: null,
                  reason: FOREIGN_CHAIN_REFUSAL,
                })
              )
            : inner.change(ref, change, by, commandId),
      })
    )
  ).pipe(
    Layer.provide(
      schedulesTest({
        agentLimit,
        refuse: ({ rule }) =>
          Predicate.isTagged(rule, "Cron") && rule.expression === "* * * * *"
            ? new ScheduleTooOften({ minimumMinutes: 5 })
            : undefined,
      })
    )
  );

const layers = (root: string, agentLimit: number) =>
  Layer.mergeAll(
    EventStore.layerSqlite(":memory:"),
    schedulesLayer(agentLimit),
    McpTokens.layer(join(root, "tokens.sqlite")),
    Layer.succeed(ScheduleHostTime, {
      zone: () => "America/New_York",
      now: () => new Date(TEST_NOW),
    })
  );

const textParts = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

interface Said {
  readonly error: boolean;
  readonly text: string;
}

type Call = (name: string, input: Readonly<Record<string, Schema.Json>>) => Promise<Said>;

type World = {
  readonly as: (sessionId: SessionId) => Promise<Call>;
  readonly tools: (binding: McpBinding) => Promise<ReadonlyArray<string>>;
  readonly listed: (sessionId: SessionId) => ReturnType<Client["listTools"]>;
};

const plain = (sessionId: SessionId) =>
  McpBinding.cases.Plain.make({
    sessionId,
    constellationId: ConstellationId.make(`c-${sessionId}`),
    workspaceId: WEBAPP,
  });

/** A Daemon's MCP endpoint over the seeded store: `as` is a session's own connection to it. */
const daemon = <A>(
  use: (world: World) => Effect.Effect<A, unknown, Schedules | EventStore | Scope.Scope>,
  agentLimit = 1000
) => {
  const root = newTempDir("pl-m-sched-", { short: true });
  const clients: Array<Client> = [];

  const program = Effect.gen(function* () {
    yield* seed;
    const { origin } = yield* mcpHttp(fakeCommands().commands);
    const tokens = yield* McpTokens;

    const connect = async (binding: McpBinding) => {
      const token = await Effect.runPromise(tokens.issue(binding));
      const client = new Client({ name: `schedules-${binding.sessionId}`, version: "1" });
      clients.push(client);
      // SAFETY: the SDK's optional sessionId differs only under exactOptionalPropertyTypes.
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${origin}/mcp/${token}`)) as Transport
      );

      return client;
    };

    return yield* use({
      tools: async (binding) =>
        (await (await connect(binding)).listTools()).tools.map((tool) => tool.name),
      listed: async (sessionId) => (await connect(plain(sessionId))).listTools(),
      as: async (sessionId) => {
        const client = await connect(plain(sessionId));

        return async (name, input) => {
          const result = await client.callTool({ name, arguments: input });

          return {
            error: result.isError === true,
            text: textParts(result.content)
              .map((part) => part.text)
              .join("\n"),
          };
        };
      },
    });
  });

  return Effect.runPromise(
    Effect.scoped(program).pipe(Effect.provide(layers(root, agentLimit)))
  ).finally(async () => {
    await Promise.all(clients.map((client) => client.close()));
    removeTempDir(root);
  });
};

const say = (call: Call, name: string, input: Readonly<Record<string, Schema.Json>>) =>
  Effect.promise(() => call(name, input));

const book = Effect.flatMap(Schedules, (schedules) =>
  Effect.map(schedules.list({}, { kind: "user" }), (list) => list.schedules)
);

test("both tools are on a local agent's catalog, and on neither the Inspector's nor the Remote one", () =>
  daemon(({ tools, listed }) =>
    Effect.gen(function* () {
      const local = yield* Effect.promise(() => listed(AGENT));
      const read = local.tools.find((tool) => tool.name === "schedules");
      const act = local.tools.find((tool) => tool.name === "schedule");

      expect(read?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
      expect(act?.annotations?.readOnlyHint).not.toBe(true);
      expect(Object.keys(act?.inputSchema.properties ?? {}).toSorted()).toEqual(
        [
          "at",
          "cancel",
          "change",
          "cron",
          "message",
          "pause",
          "requestId",
          "resume",
          "run",
          "target",
          "timezone",
        ].toSorted()
      );
      expect(act?.description).toContain("rather than your Harness's own scheduling");
      expect(act?.description).toContain("may raise an Approval");

      const inspector = yield* Effect.promise(() =>
        tools(
          McpBinding.cases.Inspector.make({
            sessionId: AGENT,
            constellationId: ConstellationId.make("c1"),
            attemptId: AttemptId.make("attempt-1"),
            inspectionId: "c1:1:inspection",
          })
        )
      );

      expect(inspector.filter((name) => name.startsWith("schedule"))).toEqual([]);
      expect(REMOTE_TOOLS.filter((name) => name.startsWith("schedule"))).toEqual([]);
    })
  ));

/** AGENT's own Harness, Model, permission mode and checkout. */
const SAME_START = ScheduleTarget.cases.NewSession.make({
  start: {
    harness: "claude",
    model: "claude-opus-5-5",
    effort: null,
    permissionMode: "supervised",
    placement: SchedulePlacement.cases.InPlace.make({}),
  },
});

test("create, change, pause, resume, run and cancel each answer in the Schedule's own local time", () =>
  daemon(({ as }) =>
    Effect.gen(function* () {
      const agent = yield* Effect.promise(() => as(AGENT));

      // Host clock: 10:00 in New York. A one-off defaults to a Turn in this session.
      expect(yield* say(agent, "schedule", { message: "Check CI", at: "in 2h" })).toEqual({
        error: false,
        text: 'Scheduled s1: once, Dec 10 12:00 America/New_York, a Turn in this session. Cancel with schedule {cancel: "s1"}.',
      });

      // A repeat defaults to a new session with this session's start options.
      expect(
        yield* say(agent, "schedule", { message: "Triage new issues", cron: "0 12 * * 0" })
      ).toEqual({
        error: false,
        text: 'Scheduled s2: Sundays at 12:00 America/New_York, a new session in webapp. Next: Dec 13 12:00. Cancel with schedule {cancel: "s2"}.',
      });

      // An ISO time without an offset is read on the zone's wall clock.
      expect(
        (yield* say(agent, "schedule", {
          message: "Ship it",
          at: "2026-12-14T09:30",
          timezone: "Europe/Berlin",
          target: "new",
        })).text
      ).toStartWith("Scheduled s3: once, Dec 14 09:30 Europe/Berlin, a new session in webapp.");

      const made = yield* book;

      expect(made.map((s) => s.rule)).toEqual([
        ScheduleRule.cases.Once.make({ at: "2026-12-10T17:00:00.000Z" }),
        ScheduleRule.cases.Cron.make({ expression: "0 12 * * 0" }),
        ScheduleRule.cases.Once.make({ at: "2026-12-14T08:30:00.000Z" }),
      ]);
      expect(made.map((s) => s.target)).toEqual([
        ScheduleTarget.cases.OwnSession.make({ sessionId: AGENT }),
        SAME_START,
        SAME_START,
      ]);

      expect((yield* say(agent, "schedule", { change: "s2", cron: "0 9 * * 1-5" })).text).toBe(
        'Changed s2: Weekdays at 09:00 America/New_York, a new session in webapp. Next: Dec 11 09:00. Cancel with schedule {cancel: "s2"}.'
      );
      expect((yield* say(agent, "schedule", { pause: "s2" })).text).toBe(
        'Paused s2: it won\'t fire until you resume it with schedule {resume: "s2"}.'
      );
      expect((yield* say(agent, "schedule", { resume: "s2" })).text).toStartWith(
        "Resumed s2: Weekdays at 09:00 America/New_York"
      );
      expect((yield* say(agent, "schedule", { run: "s1" })).text).toBe(
        "Ran s1 now: queued as this session's next Turn."
      );
      expect((yield* say(agent, "schedule", { cancel: "s3" })).text).toBe(
        "Cancelled s3. It won't fire again."
      );

      const listing = yield* say(agent, "schedules", {});

      expect(listing.text.split("\n").slice(0, 3)).toEqual([
        "2 Schedules:",
        `s1 · once, Dec 10 12:00 America/New_York · a Turn in this session · next Dec 10 12:00 · last Dec 10 10:00 queued as this session's next Turn · "Check CI"`,
        's2 · Weekdays at 09:00 America/New_York · a new session in webapp · next Dec 11 09:00 · "Triage new issues"',
      ]);
      expect((yield* say(agent, "schedules", { id: "s2" })).text).toEndWith(
        "Message:\nTriage new issues"
      );
    })
  ));

test("a repeat from a worktree session fires in that worktree with its Harness, Model and Daybreak", () =>
  daemon(({ as }) =>
    Effect.gen(function* () {
      const tree = yield* Effect.promise(() => as(TREE));
      yield* say(tree, "schedule", { message: "Rebase on main", cron: "30 8 * * *" });

      expect((yield* book)[0]?.target).toEqual(
        ScheduleTarget.cases.NewSession.make({
          start: {
            harness: "codex",
            model: "gpt-6-sol",
            effort: null,
            daybreak: true,
            permissionMode: "supervised",
            placement: SchedulePlacement.cases.ExistingWorktree.make({
              path: "/code/webapp.worktrees/fix",
            }),
          },
        })
      );
    })
  ));

const FIX = /\nFix: \S/;

test("each refusal names its code and ends in a fix, with isError set", () =>
  daemon(
    ({ as }) =>
      Effect.gen(function* () {
        const agent = yield* Effect.promise(() => as(AGENT));
        const denied = yield* Effect.promise(() => as(DENIED));
        const other = yield* Effect.promise(() => as(OTHER));

        const refusals: ReadonlyArray<
          readonly [Call, Readonly<Record<string, Schema.Json>>, string]
        > = [
          [denied, { message: "Nightly build", cron: "0 2 * * *" }, "E-NOT-GRANTED"],
          [agent, { message: "Later", at: "next tuesday afternoon" }, "E-SCHEDULE-TIME"],
          [agent, { message: "Later", at: "2026-12-09T09:00" }, "E-SCHEDULE-TIME"],
          [agent, { message: "Later", at: "in 0m" }, "E-SCHEDULE-TIME"],
          [agent, { message: "Often", cron: "0 0 12 * * 0" }, "E-SCHEDULE-TIME"],
          [agent, { message: "Later", at: "in 2h", timezone: "Mars/Olympus" }, "E-SCHEDULE-TIME"],
          [agent, { message: "Later", at: "in 2h", cron: "0 9 * * *" }, "E-SCHEDULE-TIME"],
          [agent, { message: "Later" }, "E-SCHEDULE-TIME"],
          [agent, { message: "Spin", cron: "* * * * *" }, "E-SCHEDULE-TOO-OFTEN"],
          [agent, { pause: "s99" }, "E-SCHEDULE-UNKNOWN"],
          [agent, { change: "s1" }, "E-INPUT"],
          [agent, { pause: "s1", cancel: "s1" }, "E-INPUT"],
        ];

        yield* say(other, "schedule", { message: "Mine", at: "in 1h" });

        for (const [call, input, code] of refusals) {
          const said = yield* say(call, "schedule", input);

          expect([input, said.error, said.text.split(":")[0]]).toEqual([input, true, code]);
          expect([input, FIX.test(said.text)]).toEqual([input, true]);
        }

        yield* say(agent, "schedule", { message: "Mine", at: "in 1h" });
        expect(yield* say(agent, "schedule", { change: "s2", message: FOREIGN })).toEqual({
          error: true,
          text: `E-NOT-GRANTED: ${FOREIGN_CHAIN_REFUSAL}\nFix: Pause or cancel it (schedule {pause: "s3"} or {cancel: "s3"}), or ask the session that made it, or the user, to change it.`,
        });
        expect((yield* say(agent, "schedule", { cancel: "s2" })).error).toBe(false);

        // Another agent's Schedule is as unknown as a missing one, to read and to change.
        for (const input of [{ cancel: "s1" }, { run: "s1" }])
          expect((yield* say(agent, "schedule", input)).text).toBe(
            "E-SCHEDULE-UNKNOWN: There is no Schedule s1 that this session can see.\nFix: Call schedules for the short ids you can act on."
          );
        expect((yield* say(agent, "schedules", { id: "s1" })).error).toBe(true);
        expect((yield* say(agent, "schedules", {})).text).toStartWith("You have no Schedules.");

        yield* say(agent, "schedule", { message: "One", at: "in 1h" });
        yield* say(agent, "schedule", { message: "Two", at: "in 2h" });
        const limited = yield* say(agent, "schedule", { message: "Three", at: "in 3h" });

        expect(limited).toEqual({
          error: true,
          text: 'E-SCHEDULE-LIMIT: This session and its Starters already have 2 active or paused Schedules.\nFix: Cancel one you no longer need (schedules lists them; schedule {cancel: "s3"}), or ask the user to raise schedules.agentLimit.',
        });
      }),
    2
  ));

test("a requestId makes a retry answer the first call instead of acting again", () =>
  daemon(({ as }) =>
    Effect.gen(function* () {
      const agent = yield* Effect.promise(() => as(AGENT));
      const create = { message: "Check CI", at: "in 2h", requestId: "make-1" };

      const first = yield* say(agent, "schedule", create);

      expect(yield* say(agent, "schedule", create)).toEqual(first);
      expect((yield* book).length).toBe(1);

      // A new key is a new call: a second Schedule.
      yield* say(agent, "schedule", { ...create, requestId: "make-2" });
      expect((yield* book).map((s): string => s.shortId)).toEqual(["s1", "s2"]);

      const cancel = { cancel: "s1", requestId: "cancel-1" };

      expect((yield* say(agent, "schedule", cancel)).text).toBe(
        "Cancelled s1. It won't fire again."
      );
      expect((yield* say(agent, "schedule", cancel)).text).toBe(
        "Cancelled s1. It won't fire again."
      );
      expect(
        (yield* say(agent, "schedule", { ...cancel, requestId: "cancel-2" })).text
      ).toStartWith("E-SCHEDULE-UNKNOWN:");
    })
  ));

test("the list and one Schedule in full stay within 16,000 characters and say what was cut", () =>
  daemon(({ as }) =>
    Effect.gen(function* () {
      const schedules = yield* Schedules;
      const by = { kind: "agentSession", sessionId: AGENT } as const;

      for (let n = 1; n <= 150; n++)
        yield* schedules.create(
          {
            scheduleId: ScheduleId.make(`bulk-${n}`),
            workspaceId: WEBAPP,
            message: `${"Summarise what changed overnight in the webapp. ".repeat(n === 1 ? 700 : 4)}`,
            rule: ScheduleRule.cases.Cron.make({ expression: `${n % 60} 9 * * 1-5` }),
            zone: "America/New_York",
            target: ScheduleTarget.cases.OwnSession.make({ sessionId: AGENT }),
          },
          by,
          command()
        );

      const agent = yield* Effect.promise(() => as(AGENT));
      const listing = (yield* say(agent, "schedules", {})).text;

      expect(listing.length).toBeLessThanOrEqual(16_000);
      expect(listing).toStartWith("150 Schedules:");

      const [, cut, last] =
        /\n(\d+) more not shown\. Next page: schedules \{after: "(s\d+)"\}/.exec(listing) ?? [];

      expect(Number(cut)).toBeGreaterThan(0);

      // Each page starts right after the last one shown, until every Schedule has been read once.
      const shown = (text: string) => [...text.matchAll(/^(s\d+) · /gm)].map((m) => m[1]);
      const read = [...shown(listing)];
      let after = last;

      expect(read).toHaveLength(150 - Number(cut));

      for (let page = 0; after !== undefined && page < 10; page++) {
        const next = (yield* say(agent, "schedules", { after })).text;

        expect(next.length).toBeLessThanOrEqual(16_000);
        expect(next).toStartWith(`150 Schedules; ${150 - read.length} after ${after}:`);
        read.push(...shown(next));
        after = /Next page: schedules \{after: "(s\d+)"\}/.exec(next)?.[1];
      }

      expect(new Set(read).size).toBe(150);
      expect(read).toHaveLength(150);
      expect((yield* say(agent, "schedules", { state: "paused" })).text).toBe(
        "You have no paused Schedules. Call schedules without state for all of them."
      );
      expect((yield* say(agent, "schedules", { after: "s999" })).text).toStartWith(
        "E-SCHEDULE-UNKNOWN: There is no Schedule s999 in this list to page after."
      );

      const full = (yield* say(agent, "schedules", { id: "s1" })).text;

      expect(full.length).toBeLessThanOrEqual(16_000);
      expect(full).toMatch(/\[Message cut at \d+ of 33600 characters\.\]$/);
    })
  ));

test("long metadata keeps every answer within 16,000 characters, its short id and next action", () =>
  daemon(({ as }) =>
    Effect.gen(function* () {
      const long = yield* Effect.promise(() => as(LONG));
      const message = "Rebuild the search index and report. ".repeat(500);

      const created = yield* say(long, "schedule", { message, cron: "0 9 * * 1-5" });

      expect(created.error).toBe(false);
      expect(created.text.length).toBeLessThanOrEqual(16_000);
      expect(created.text).toStartWith("Scheduled s1: Weekdays at 09:00 America/New_York");
      expect(created.text).toEndWith('Cancel with schedule {cancel: "s1"}.');

      const cancel = 'Cancel with schedule {cancel: "s1"}.';

      for (const [input, prefix, suffix] of [
        [{ change: "s1", message: `${message}!` }, "Changed s1: Weekdays at 09:00", cancel],
        [{ pause: "s1" }, "Paused s1:", 'resume it with schedule {resume: "s1"}.'],
        [{ resume: "s1" }, "Resumed s1: Weekdays at 09:00", cancel],
        [{ run: "s1" }, "Ran s1 now: started session fired-s1.", "Next: Dec 11 09:00."],
      ] as const) {
        const said = yield* say(long, "schedule", input);

        expect(said.error).toBe(false);
        expect(said.text.length).toBeLessThanOrEqual(16_000);
        expect(said.text).toStartWith(prefix);
        expect(said.text).toEndWith(suffix);
      }

      const full = (yield* say(long, "schedules", { id: "s1" })).text;

      expect(full.length).toBeLessThanOrEqual(16_000);
      expect(full).toStartWith("s1: Weekdays at 09:00");
      expect(full).toMatch(/\nMessage:\n[^]*\[Message cut at \d+ of 18501 characters\.\]$/);
    })
  ));

test("a date that doesn't exist, a local time the clocks skip, and a repeat under 5 elapsed minutes are refused", () =>
  daemon(({ as }) =>
    Effect.gen(function* () {
      const agent = yield* Effect.promise(() => as(AGENT));

      const said = (input: Readonly<Record<string, Schema.Json>>) =>
        Effect.map(say(agent, "schedule", { message: "Later", ...input }), (r) => [
          r.error,
          r.text.split("\nFix:")[0],
        ]);

      expect(yield* said({ at: "2027-02-30T09:00" })).toEqual([
        true,
        'E-SCHEDULE-TIME: "2027-02-30T09:00" names a date that doesn\'t exist.',
      ]);
      expect(yield* said({ at: "2027-03-14T02:30" })).toEqual([
        true,
        'E-SCHEDULE-TIME: "2027-03-14T02:30" doesn\'t happen exactly once in America/New_York: the clocks skip or repeat it at an offset change.',
      ]);
      expect(yield* said({ at: "2027-11-07T01:30" })).toEqual([
        true,
        'E-SCHEDULE-TIME: "2027-11-07T01:30" doesn\'t happen exactly once in America/New_York: the clocks skip or repeat it at an offset change.',
      ]);
      // 01:59 EST then 03:00 EDT on Mar 14 2027: one elapsed minute apart.
      expect((yield* said({ cron: "0,59 1,3 * * *" }))[1]).toStartWith("E-SCHEDULE-TOO-OFTEN:");
      expect((yield* said({ cron: "0,59 1,3 * * *", timezone: "UTC" }))[0]).toBe(false);
      expect((yield* said({ at: "2027-03-14T03:30-04:00" }))[0]).toBe(false);
      expect(yield* book).toHaveLength(2);
    })
  ));

test("a paired Sweep's session calling a cached schedule tool gets the Sweep's refusal, not a missing tool", () => {
  const root = newTempDir("pl-m-sched-sweep-", { short: true });
  let pairedIn: ReadonlyArray<TaskId> = [];

  const program = Effect.gen(function* () {
    yield* seed;
    const { commands } = fakeCommands();
    const { origin } = yield* mcpHttp(commands);
    const store = yield* EventStore;

    const live = sessionScheduleTools(store, yield* Schedules, {
      zone: () => "America/New_York",
      now: () => new Date(TEST_NOW),
    });

    attachSessionTools(commands, {
      ...unavailableSessions,
      schedules: {
        ...live,
        context: (id) => Effect.map(live.context(id), (context) => ({ ...context, pairedIn })),
      },
    });

    const token = yield* (yield* McpTokens).issue(plain(AGENT));
    const client = new Client({ name: "schedules-sweep", version: "1" });
    yield* Effect.addFinalizer(() => Effect.promise(() => client.close()));
    // SAFETY: the SDK's optional sessionId differs only under exactOptionalPropertyTypes.
    yield* Effect.promise(() =>
      client.connect(
        new StreamableHTTPClientTransport(new URL(`${origin}/mcp/${token}`)) as Transport
      )
    );

    const listed = yield* Effect.promise(() => client.listTools());

    expect(listed.tools.map((tool) => tool.name)).toContain("schedule");

    // The pair's Sweep starts after the Harness cached the catalog.
    pairedIn = [TaskId.make("R1")];

    const result = yield* Effect.promise(() =>
      client.callTool({ name: "schedule", arguments: { message: "Report back", at: "in 1h" } })
    );

    expect(result.isError).toBe(true);
    expect(textParts(result.content)[0]?.text).toBe(
      "E-SWEEP-INDEPENDENT: This session is a pair of R1's paired Sweeps and works alone until they settle: it can't schedule work\nFix: Finish the Sweep in this Turn; nothing scheduled may carry it past the review."
    );

    const other = yield* Effect.promise(() =>
      client.callTool({ name: "no_such_tool", arguments: {} })
    );

    expect(textParts(other.content)[0]?.text).toStartWith("E-NO-TOOL:");
  });

  return Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(layers(root, 1000)))).finally(
    () => removeTempDir(root)
  );
});
