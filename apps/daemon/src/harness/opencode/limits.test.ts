import { afterEach, expect, test } from "bun:test";
import type { PlanLimit } from "@polaris/protocol";
import { Effect } from "effect";
import { clientFor } from "./Client.ts";
import { limitsReader, REFRESH_AFTER_MS } from "./limits.ts";
import { events as eventsFor } from "./testing/events.ts";
import { CWD, FAKE_SESSION_ID, makeFakeServer, onCleanup } from "./testing/FakeServer.ts";
import { stopFakes, turnInput, withSession } from "./testing/FakeServer.ts";

afterEach(stopFakes);

const LIMITS = "GET /api/experimental/usage/limits";

const meter = (percent: number) => ({ percent, limited: false, resetsAt: 1_796_140_800_000 });

const GO = {
  location: { directory: CWD },
  data: {
    workspace: { id: "wrk_1", usageURL: "https://opencode.ai/workspace/wrk_1/usage" },
    go: { rolling: meter(40), weekly: meter(10), monthly: meter(2) },
    budgets: [],
  },
};

test("a session reports OpenCode's allowance when it opens, and nothing when the user isn't signed in", async () => {
  const reported: Array<ReadonlyArray<PlanLimit>> = [];
  const sink = { report: (limits: ReadonlyArray<PlanLimit>) => void reported.push(limits) };

  const signedIn = await withSession(
    ({ until }) => until(() => reported.length > 0, "the first report"),
    { deps: { planLimits: sink }, setup: (fake) => fake.respond(LIMITS, () => GO) }
  );

  expect(signedIn.fake.sent(LIMITS)[0]?.directory).toBe(CWD);
  expect(reported).toHaveLength(1);
  expect(reported[0]?.map((l) => [l.harness, l.kind, l.usedPercent])).toEqual([
    ["opencode", "five-hour", 40],
    ["opencode", "weekly", 10],
    ["opencode", "monthly", 2],
  ]);

  // Signed out, OpenCode answers `data: null`; a Turn ending minutes later asks again, no more.
  reported.length = 0;
  const ev = eventsFor(FAKE_SESSION_ID);

  const signedOut = await withSession(
    ({ session, emit, waitFor, until, fake }) =>
      Effect.gen(function* () {
        yield* until(() => fake.sent(LIMITS).length === 1, "the read at open");
        yield* session.sendTurn(turnInput("turn-1", "hi"));
        emit(ev.started(), ev.succeeded());
        yield* waitFor("TurnEnded");
      }),
    { deps: { planLimits: sink } }
  );

  expect(reported).toEqual([]);
  expect(signedOut.fake.sent(LIMITS)).toHaveLength(1);
});

test("after a Turn the allowance is read again only once the last reading is five minutes old", async () => {
  const fake = makeFakeServer();
  onCleanup(fake.stop);
  fake.respond(LIMITS, () => GO);
  const reported: Array<ReadonlyArray<PlanLimit>> = [];
  let now = 1_796_126_400_000;

  const limits = limitsReader(
    clientFor({ url: fake.url, password: fake.password, opencodePath: "opencode" }),
    CWD,
    { report: (read) => void reported.push(read) },
    () => now
  );

  await Effect.runPromise(limits.atOpen);
  now += REFRESH_AFTER_MS - 1;
  await Effect.runPromise(limits.afterTurn);
  expect(fake.sent(LIMITS)).toHaveLength(1);

  now += 1;
  await Effect.runPromise(limits.afterTurn);
  expect(fake.sent(LIMITS)).toHaveLength(2);
  expect(reported.at(-1)?.[0]?.observedAt).toBe(new Date(now).toISOString());

  // A server that fails to answer leaves the last value standing.
  fake.respond(LIMITS, () => new Response("nope", { status: 500 }));
  now += REFRESH_AFTER_MS;
  await Effect.runPromise(limits.afterTurn);
  expect(reported).toHaveLength(2);
});

test("an OpenCode Go meter with an unusable reset is still reported as reached", async () => {
  const fake = makeFakeServer();
  onCleanup(fake.stop);
  fake.respond(LIMITS, () => ({
    ...GO,
    data: {
      ...GO.data,
      go: {
        ...GO.data.go,
        rolling: { percent: 95, limited: true, resetsAt: Number.MAX_SAFE_INTEGER },
      },
    },
  }));
  const reported: Array<ReadonlyArray<PlanLimit>> = [];

  const limits = limitsReader(
    clientFor({ url: fake.url, password: fake.password, opencodePath: "opencode" }),
    CWD,
    { report: (read) => void reported.push(read) }
  );

  await Effect.runPromise(limits.atOpen);
  expect(reported[0]?.map(({ kind, status, resetsAt }) => [kind, status, resetsAt])).toEqual([
    ["five-hour", "reached", null],
    ["weekly", "ok", "2026-12-01T16:00:00.000Z"],
    ["monthly", "ok", "2026-12-01T16:00:00.000Z"],
  ]);
});
