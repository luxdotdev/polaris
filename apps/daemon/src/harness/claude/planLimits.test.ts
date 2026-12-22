import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type PlanLimit, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Exit, Schema, Scope } from "effect";
import type { PlanLimitObservation } from "../../services.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { collectEvents, FakeClaude, init, rateLimitEvent, result } from "./fakeClaude.ts";
import { emptyClaudeLimitContext } from "../limits/claude.ts";
import { claudePlanLimitReader, USAGE_REFRESH_MS } from "./planLimits.ts";

const getUsage = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
  readFileSync(join(import.meta.dir, "../limits/fixtures/claude-get-usage.json"), "utf8")
);

/** A Claude session on the fake SDK whose Plan Limits land in `reported`. */
const open = async (options: { readonly reply?: FakeClaude["usageReply"] } = {}) => {
  const fake = new FakeClaude();
  const reported: Array<PlanLimit> = [];
  const absent: Array<PlanLimitObservation> = [];
  const reportWaiters = new Set<() => void>();

  if (options.reply !== undefined) fake.usageReply = options.reply;

  const driver = makeClaudeDriver({
    query: fake.query,
    claudePath: () => "/opt/bin/claude",
    planLimits: {
      report: (limits, noFiveHour) => {
        reported.push(...limits);

        if (noFiveHour !== undefined) absent.push(noFiveHour);

        for (const notify of Array.from(reportWaiters)) notify();
      },
    },
  });

  const scope = Effect.runSync(Scope.make());

  const session = await Effect.runPromise(
    driver
      .open({
        sessionId: SessionId.make("session-1"),
        cwd: "/work/repo",
        permissionMode: "supervised",
        model: null,
        effort: null,
        resumeCursor: null,
      })
      .pipe(Scope.provide(scope))
  );

  const collector = collectEvents(session.events);

  const waitReported = (predicate: () => boolean, label: string) => {
    if (predicate()) return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      const done = () => {
        if (!predicate()) return;
        clearTimeout(timer);
        reportWaiters.delete(done);
        resolve();
      };

      const timer = setTimeout(() => {
        reportWaiters.delete(done);
        reject(new Error(`timed out waiting for ${label}`));
      }, 15_000);

      reportWaiters.add(done);
    });
  };

  const close = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await collector.join();
  };

  return {
    fake,
    session,
    reported,
    absent,
    events: collector.events,
    waitEvent: collector.waitFor,
    waitReported,
    drain: collector.drain,
    close,
  };
};

describe("Claude Plan Limits", () => {
  test("asks get_usage once when a session opens and reports every window", async () => {
    const { fake, reported, waitReported, close } = await open({ reply: getUsage });

    try {
      await waitReported(() => reported.length === 3, "the get_usage limits");
      expect(fake.usageCalls).toBe(1);
      expect(reported.map((l) => [l.harness, l.kind, l.scope, l.usedPercent, l.plan])).toEqual([
        ["claude", "five-hour", null, 16, "max"],
        ["claude", "weekly", null, 4, "max"],
        ["claude", "weekly", "Fable", 0, "max"],
      ]);
    } finally {
      await close();
    }
  });

  test("a complete Ultra reply tells the reporter there is no five-hour window", async () => {
    const { reported, absent, waitReported, close } = await open({
      reply: {
        subscription_type: "ultra",
        rate_limits_available: true,
        rate_limits: { five_hour: null, seven_day: { utilization: 21 } },
      },
    });

    try {
      await waitReported(() => reported.length > 0, "the Ultra reply");
      expect(reported).toMatchObject([{ kind: "weekly", plan: "ultra" }]);
      expect(absent).toMatchObject([{ provider: "claude", account: null, source: "harness" }]);
      expect(absent[0]?.observedAt).toBe(reported[0]?.observedAt);
    } finally {
      await close();
    }
  });

  test("reports rate_limit_event measurements without claiming fresh plan evidence", async () => {
    const { fake, session, reported, events, waitEvent, waitReported, close } = await open({
      reply: getUsage,
    });

    try {
      await waitReported(() => reported.length === 3, "the get_usage limits");
      await Effect.runPromise(
        session.sendTurn({
          turnId: TurnId.make("turn-1"),
          prompt: "hi",
          attachments: [],
          model: null,
          effort: null,
        })
      );

      const input = await fake.nextInput(0);
      fake.emit(init("claude-1"));
      fake.emit(
        rateLimitEvent({
          status: "allowed_warning",
          rateLimitType: "five_hour",
          resetsAt: 1790671800,
          unifiedWindows: {
            five_hour: { utilization: 0.81, resetsAt: 1790671800 },
            seven_day: { utilization: 0.05, resetsAt: 1791255600 },
          },
        })
      );
      fake.emit(result([input.uuid ?? ""]));

      await waitEvent(() => events.some(HarnessEvent.$is("TurnEnded")), "the Turn's end");
      expect(reported.slice(3).map((l) => [l.kind, l.usedPercent, l.status, l.plan])).toEqual([
        ["five-hour", 81, "warning", null],
        ["weekly", 5, "ok", null],
      ]);
      // The reply at open is fresh, so the Turn's end doesn't ask again.
      expect(fake.usageCalls).toBe(1);
    } finally {
      await close();
    }
  });

  test("a Turn that fails at a rejected limit says so, with the reset; a later one doesn't", async () => {
    const { fake, session, events, waitEvent, close } = await open();

    try {
      const turn = (id: string) =>
        Effect.runPromise(
          session.sendTurn({
            turnId: TurnId.make(id),
            prompt: "hi",
            attachments: [],
            model: null,
            effort: null,
          })
        );

      await turn("turn-1");
      const first = await fake.nextInput(0);
      fake.emit(init("claude-1"));
      fake.emit(
        rateLimitEvent({ status: "rejected", rateLimitType: "five_hour", resetsAt: 1790671800 })
      );
      fake.emit(result([first.uuid ?? ""], { isError: true, text: "You've hit your limit" }));
      await waitEvent(() => events.some(HarnessEvent.$is("TurnEnded")), "the first Turn's end");

      await turn("turn-2");
      const second = await fake.nextInput(1);
      fake.emit(result([second.uuid ?? ""], { isError: true, text: "API Error: 500" }));
      await waitEvent(
        () => events.filter(HarnessEvent.$is("TurnEnded")).length === 2,
        "the second end"
      );

      expect(events.filter(HarnessEvent.$is("TurnEnded")).map((e) => e.limit)).toEqual([
        { resetsAt: "2026-09-29T08:50:00.000Z" },
        undefined,
      ]);
    } finally {
      await close();
    }
  });

  test("an SDK without get_usage, or one that fails it, only means no value", async () => {
    const failing = await open({ reply: new Error("unsupported control request") });

    try {
      await failing.fake.waitUsage(1);
      await failing.drain();
      expect(failing.reported).toEqual([]);
    } finally {
      await failing.close();
    }
  });

  test("after a Turn, asks get_usage again only once the last answer is a few minutes old", () => {
    let calls = 0;
    let clock = 0;

    const query = {
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => {
        calls++;

        return new Promise<never>(() => {});
      },
    };

    const sink = { report: () => {} };
    const context = emptyClaudeLimitContext();
    const reader = claudePlanLimitReader({ sink, context }, query, () => clock);

    reader.read();
    clock = USAGE_REFRESH_MS - 1;
    reader.refresh();
    expect(calls).toBe(1);

    clock = USAGE_REFRESH_MS;
    reader.refresh();
    expect(calls).toBe(2);
  });
});
