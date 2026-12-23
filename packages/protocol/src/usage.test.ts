import { expect, test } from "bun:test";
import { Schema } from "effect";
import { SessionId } from "./ids.ts";
import {
  applyPlanEvidenceChange,
  applyPlanLimitChange,
  codexBarProviderHarness,
  codexBarEnabled,
  type PlanEvidence,
  PlanLimit,
  planLimitKindForWindow,
  planLimitWindowAbsent,
  TokenCounts,
  UsageBucket,
  usageShare,
  UsageReport,
  UsageStreamItem,
  withPlanEvidence,
} from "./usage.ts";

const bucket = (sessionId: string | null, output: number) =>
  new UsageBucket({
    hour: "2026-09-01T10:00:00Z",
    harness: "claude",
    model: "claude-opus-5-5",
    sessionId: sessionId === null ? null : SessionId.make(sessionId),
    tokens: new TokenCounts({
      input: 1,
      cacheRead: 2,
      cacheWrite: 3,
      output,
      reasoning: 0,
      cacheWrite1h: 1,
    }),
    reportedCost: null,
    longContext: [],
  });

test("usageShare splits the tokens Polaris drove from all of them", () => {
  const share = usageShare([bucket("s1", 10), bucket(null, 30), bucket("s2", 5)]);

  expect(share.all.output).toBe(45);
  expect(share.polaris.output).toBe(15);
  expect(share.polaris.input).toBe(2);
  expect(share.all.cacheWrite1h).toBe(3);
  expect(usageShare([]).all.output).toBe(0);
});

const legacy = {
  harness: "claude",
  kind: "five-hour",
  scope: null,
  windowMinutes: 300,
  usedPercent: 40,
  status: "ok",
  resetsAt: "2026-12-07T15:00:00Z",
  observedAt: "2026-12-07T12:30:00Z",
  plan: "max",
} as const;

const codec = Schema.toCodecJson(UsageStreamItem.cases.PlanLimitChanged);

const decode = Schema.decodeUnknownSync(codec);

const encode = Schema.encodeSync(codec);

const feedItem = <T extends Schema.JsonObject>(limit: T) => ({
  _tag: "PlanLimitChanged" as const,
  limit,
});

test("a Plan Limit from an older Daemon gets the Harness identity and source", () => {
  const decoded = decode(feedItem(legacy));

  const normalized = feedItem({
    ...legacy,
    provider: "claude",
    account: null,
    source: "harness",
    weeklyPerSession: null,
  } as const);

  expect(decoded).toEqual(normalized);
  expect(encode(decoded)).toEqual(normalized);
});

test("a Plan Limit for a provider without a Harness round-trips on the wire", () => {
  const modern = feedItem({
    ...legacy,
    harness: null,
    provider: "example-provider",
    account: "opaque-hash",
    source: "codexbar",
    weeklyPerSession: null,
  });

  expect(encode(decode(modern))).toEqual(modern);
  expect(() => Schema.decodeUnknownSync(PlanLimit)({ ...legacy, harness: null })).toThrow();
});

test.each(["codex", "claude", "antigravity", "cursor", "copilot", "opencode"])(
  "maps CodexBar's %s provider to its Harness id",
  (provider) => expect(codexBarProviderHarness(provider)).toBe(provider)
);

test("does not invent a Harness for a provider without one", () => {
  expect(codexBarProviderHarness("example-provider")).toBeNull();
});

test("normalizes shared window kinds and passes other kinds through", () => {
  expect(planLimitKindForWindow(300, "primary")).toBe("five-hour");
  expect(planLimitKindForWindow(10_080, "secondary")).toBe("weekly");
  expect(planLimitKindForWindow(1_440, "daily")).toBe("daily");
  expect(planLimitKindForWindow(null, "monthly")).toBe("monthly");
});

test("Ultra removes five-hour windows only for its own provider and account", () => {
  const max = PlanLimit.make({ ...legacy, provider: "claude", account: "a", source: "harness" });
  const ultra = PlanLimit.make({ ...max, kind: "weekly", windowMinutes: 10_080, plan: "ultra" });
  const otherAccount = PlanLimit.make({ ...max, account: null });
  const otherProvider = PlanLimit.make({ ...max, provider: "antigravity", harness: "antigravity" });
  const windows = [ultra, otherAccount, otherProvider, max];

  expect(windows.filter(planLimitWindowAbsent(windows))).toEqual([max]);
  expect(windows.filter(planLimitWindowAbsent(windows.toReversed()))).toEqual([max]);
});

test("an Ultra-labelled placeholder never counts, even after a switch back to Max", () => {
  const max = PlanLimit.make({ ...legacy, provider: "claude", account: null, source: "harness" });
  const ultra = PlanLimit.make({ ...max, plan: "ultra", observedAt: "2026-12-07T11:00:00Z" });
  const windows = [ultra, max];

  expect(windows.filter(planLimitWindowAbsent(windows))).toEqual([ultra]);
});

test("a refreshed measurement keeps its plan evidence's original date on the wire", () => {
  const ultra = PlanLimit.make({
    ...legacy,
    provider: "claude",
    account: null,
    source: "harness",
    plan: "ultra",
    observedAt: "2026-12-07T11:00:00Z",
  });

  const measurement = PlanLimit.make({
    ...ultra,
    plan: null,
    observedAt: "2026-12-07T13:00:00Z",
  });

  const fresh = withPlanEvidence(measurement, ultra);
  const read = decode(encode(UsageStreamItem.cases.PlanLimitChanged.make({ limit: fresh }))).limit;
  const laterMax = PlanLimit.make({ ...ultra, ...legacy, kind: "weekly", windowMinutes: 10_080 });

  expect(read).toMatchObject({ plan: "ultra", planObservedAt: ultra.observedAt });
  expect(planLimitWindowAbsent([read, laterMax])(read)).toBe(false);
});

test("an older Usage report does not claim CodexBar was found", () => {
  const report = Schema.decodeUnknownSync(UsageReport)({ buckets: [], indexedAt: null });

  expect(report.codexbarFound).toBe(false);
});

test.each([
  [true, undefined, true],
  [true, null, true],
  [true, true, true],
  [true, false, false],
  [false, undefined, false],
  [false, null, false],
  [false, true, false],
  [false, false, false],
] as const)("CodexBar found=%s, Host setting=%s → enabled=%s", (found, setting, expected) => {
  expect(codexBarEnabled(found, setting)).toBe(expected);
});

test("a removal drops only that provider and account's five-hour window", () => {
  const limit = (provider: string, account: string | null, kind: "five-hour" | "weekly") =>
    PlanLimit.make({
      ...legacy,
      provider,
      account,
      kind,
      source: "codexbar",
      harness: null,
      windowMinutes: kind === "five-hour" ? 300 : 10_080,
    });

  const limits = [
    limit("claude", "a", "five-hour"),
    limit("claude", "a", "weekly"),
    limit("claude", "b", "five-hour"),
    limit("claude", null, "five-hour"),
    limit("codex", "a", "five-hour"),
  ];

  const left = applyPlanLimitChange(
    limits,
    UsageStreamItem.cases.PlanLimitRemoved.make({
      provider: "claude",
      account: "a",
      kind: "five-hour",
    })
  );

  expect(left.map((l) => [l.provider, l.account, l.kind])).toEqual([
    ["claude", "a", "weekly"],
    ["claude", "b", "five-hour"],
    ["claude", null, "five-hour"],
    ["codex", "a", "five-hour"],
  ]);
});

test("plan evidence keeps the newest plan of each account, whatever order it arrives in", () => {
  const named = (account: string | null, plan: string, observedAt: string) => ({
    provider: "claude",
    account,
    plan,
    observedAt,
  });

  const ultra = named("a", "ultra", "2026-12-07T10:00:00Z");
  const other = named("b", "max", "2026-12-07T09:00:00Z");
  const upgraded = named("b", "pro", "2026-12-07T11:00:00Z");

  const plans = [ultra, other, named("a", "max", "2026-12-07T08:00:00Z"), upgraded]
    .map((evidence) => UsageStreamItem.cases.PlanEvidenceChanged.make({ evidence }))
    .reduce<ReadonlyArray<PlanEvidence>>(applyPlanEvidenceChange, []);

  expect(plans).toEqual([ultra, upgraded]);
});
