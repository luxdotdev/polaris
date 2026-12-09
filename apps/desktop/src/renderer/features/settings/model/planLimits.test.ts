import { describe, expect, test } from "bun:test";
import {
  type HostLimits,
  latestLimits,
  type Limit,
  limitRows as rowsOf,
  providerCount,
  providerName,
  resetPhrase,
  VISIBLE_PROVIDERS,
} from "./planLimits.ts";

const NOW = Date.parse("2026-09-30T15:00:00Z");

const limit = (patch: Partial<Limit>): Limit => ({
  harness: "claude",
  provider: "claude",
  account: null,
  source: "harness",
  kind: "five-hour",
  scope: null,
  windowMinutes: 300,
  usedPercent: 62,
  status: "ok",
  resetsAt: "2026-09-30T16:48:00Z",
  observedAt: "2026-09-30T14:58:00Z",
  plan: "max",
  weeklyPerSession: null,
  ...patch,
});

/** One Host's readings, for tests that don't care which Host. */
const limitRows = (limits: ReadonlyArray<Limit>, now: number, running: ReadonlySet<string>) =>
  rowsOf([{ key: "mac", label: "Mac Studio", limits }], now, running);

const host = (key: string, label: string, limits: ReadonlyArray<Limit>): HostLimits => ({
  key,
  label,
  limits,
});

const CLAUDE_RUNNING: ReadonlySet<string> = new Set(["claude"]);

test("collapses only the same provider and account across Hosts", () => {
  const first = limit({ account: "hash-a", usedPercent: 11 });
  const otherAccount = limit({ account: "hash-b", usedPercent: 22 });

  const newer = limit({
    account: "hash-a",
    source: "codexbar",
    usedPercent: 33,
    observedAt: "2026-09-30T14:59:00Z",
  });

  expect(latestLimits([first, otherAccount, newer, first])).toEqual([newer, otherAccount]);
});

test("the newest reading wins by time, not by how the timestamp is written", () => {
  const plain = limit({ usedPercent: 10, observedAt: "2026-09-30T14:58:00Z" });
  const fractional = limit({ usedPercent: 20, observedAt: "2026-09-30T14:58:00.500Z" });

  expect(latestLimits([plain, fractional])).toEqual([fractional]);
  expect(latestLimits([fractional, plain])).toEqual([fractional]);
});

describe("rows per provider and account across Hosts", () => {
  const codexbar = (patch: Partial<Limit>) =>
    limit({ source: "codexbar", provider: "codex", harness: "codex", plan: "plus", ...patch });

  test("the same account on two Hosts is one row, newest window, no Host label", () => {
    const rows = rowsOf(
      [
        host("mac", "Mac Studio", [codexbar({ account: "a", usedPercent: 10 })]),
        host("vm", "Linux VM", [
          codexbar({ account: "a", usedPercent: 30, observedAt: "2026-09-30T14:59:00Z" }),
        ]),
      ],
      NOW,
      new Set()
    );

    expect(rows.map((r) => [r.name, r.hosts, r.windows[0]?.left])).toEqual([
      ["Codex", null, "70% left"],
    ]);
  });

  test("two accounts of one provider are two rows, each named by the Hosts reporting it", () => {
    const rows = rowsOf(
      [
        host("mac", "Mac Studio", [codexbar({ account: "a", usedPercent: 10 })]),
        host("vm", "Linux VM", [codexbar({ account: "b", usedPercent: 50 })]),
      ],
      NOW,
      new Set()
    );

    expect(rows.map((r) => [r.hosts, r.windows[0]?.left])).toEqual([
      ["on Linux VM", "50% left"],
      ["on Mac Studio", "90% left"],
    ]);
    expect(providerCount(rows)).toBe(1);
  });

  test("Harness readings without an account keep merging across Hosts", () => {
    const rows = rowsOf(
      [
        host("mac", "Mac Studio", [limit({ usedPercent: 10 })]),
        host("vm", "Linux VM", [limit({ usedPercent: 40, observedAt: "2026-09-30T14:59:00Z" })]),
      ],
      NOW,
      new Set()
    );

    expect(rows.map((r) => [r.name, r.hosts, r.windows[0]?.left, r.source])).toEqual([
      ["Claude Code", null, "60% left", "from Claude Code"],
    ]);
  });

  test("CodexBar replaces the Harness's readings: one row per provider, accountless readings joined", () => {
    const rows = rowsOf(
      [
        host("mac", "This Mac", [
          limit({ provider: "codex", harness: "codex", kind: "weekly", usedPercent: 73 }),
          codexbar({ account: "a", kind: "weekly", usedPercent: 0 }),
          limit({ kind: "weekly", usedPercent: 41 }),
          limit({ source: "codexbar", account: "c", kind: "weekly", usedPercent: 30 }),
        ]),
        host("vm", "Personal", [
          limit({ usedPercent: 5 }),
          limit({ source: "codexbar", kind: "five-hour", usedPercent: 20 }),
        ]),
      ],
      NOW,
      new Set()
    );

    expect(rows.map((r) => [r.name, r.hosts, r.source, r.windows.map((w) => w.left)])).toEqual([
      ["Claude Code", null, "from CodexBar", ["80% left", "70% left"]],
      ["Codex", null, "from CodexBar", ["100% left"]],
    ]);
  });

  test("a provider without a Harness is named from its id, neutral, and says its source", () => {
    const [row] = limitRows(
      [limit({ provider: "z-ai", harness: null, source: "codexbar", plan: null })],
      NOW,
      CLAUDE_RUNNING
    );

    expect([row?.name, row?.hue, row?.source, row?.caption]).toEqual([
      "Z.ai",
      "neutral",
      "from CodexBar",
      "As of 2m ago",
    ]);
  });

  test("past four providers the list is counted for scrolling, not accounts", () => {
    const providers = ["claude", "codex", "cursor", "z-ai", "openrouter"].map((provider) =>
      limit({ provider, harness: null, source: "codexbar" })
    );

    expect(providerCount(limitRows(providers.slice(0, 4), NOW, new Set()))).toBe(VISIBLE_PROVIDERS);
    expect(providerCount(limitRows(providers, NOW, new Set()))).toBeGreaterThan(VISIBLE_PROVIDERS);
  });
});

describe("names", () => {
  test("CodexBar's providers keep their brand casing, whatever separators the id uses", () => {
    const names = ["zai", "z-ai", "openrouter", "azure-openai", "groqcloud", "acme-cloud"].map(
      (provider) => providerName(provider, null)
    );

    expect(names).toEqual(["Z.ai", "Z.ai", "OpenRouter", "Azure OpenAI", "Groq", "Acme Cloud"]);
  });

  test("Claude's Ultra plan reads Ultra, also under its old name", () => {
    const caption = (plan: string) => limitRows([limit({ plan })], NOW, new Set())[0]?.caption;

    expect(["ultra", "max 20x", "Claude Max 20x", "max-20x"].map(caption)).toEqual(
      Array.from({ length: 4 }, () => "Ultra · as of 2m ago")
    );
    expect(caption("pro")).toBe("Pro · as of 2m ago");
  });
});

describe("an account without a 5-hour window (Claude Ultra)", () => {
  const weekly = limit({
    kind: "weekly",
    windowMinutes: 10_080,
    usedPercent: 30,
    resetsAt: "2026-10-03T15:00:00Z",
    plan: "ultra",
    weeklyPerSession: 0.08,
  });

  test("has only its weekly lane, no 5-hour windows caption, and the label Ultra", () => {
    const [row] = limitRows([weekly], NOW, new Set());

    expect(row?.caption).toBe("Ultra · as of 2m ago");
    expect(row?.windows.map((w) => w.label)).toEqual(["Weekly"]);
    expect(row?.windows[0]?.pace?.sessions).toBeNull();
  });

  test("another account's 5-hour window doesn't bring the caption back", () => {
    const other = limit({ account: "hash-b", plan: "max" });

    const ultra = limitRows([weekly, other], NOW, new Set()).find((r) =>
      r.caption.startsWith("Ultra")
    );

    expect(ultra?.windows[0]?.pace?.sessions).toBeNull();
  });

  test("with a 5-hour window on the same account, the caption is there", () => {
    const [row] = limitRows([weekly, limit({ plan: "max" })], NOW, new Set());

    expect(row?.windows[1]?.pace?.sessions).toContain("full 5-hour window");
  });
});

describe("limitRows", () => {
  test("a fresh value reads live only while a session of its Harness runs (V2 bug 5)", () => {
    const [idle] = limitRows([limit({})], NOW, new Set());

    expect(idle?.caption).toBe("Max · as of 2m ago");
  });

  test("one row per Harness, windows in order, 40-cell meters of what's left", () => {
    const rows = limitRows(
      [limit({ kind: "weekly", usedPercent: 34, resetsAt: null }), limit({})],
      NOW,
      CLAUDE_RUNNING
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.caption).toBe("Max · live");
    expect(rows[0]?.windows.map((w) => [w.label, w.left, w.filledCells, w.note])).toEqual([
      ["5-hour window", "38% left", 15, "Resets in 1h 48m"],
      ["Weekly", "66% left", 26, ""],
    ]);
  });

  test("the newest reading wins when several Hosts report the same window", () => {
    const [row] = limitRows(
      [
        limit({ usedPercent: 10, observedAt: "2026-09-30T14:00:00Z" }),
        limit({ usedPercent: 20, observedAt: "2026-09-30T14:20:00Z" }),
      ],
      NOW,
      CLAUDE_RUNNING
    );

    expect([row?.windows[0]?.left, row?.caption]).toEqual(["80% left", "Max · as of 40m ago"]);
  });
});

describe("meters count down", () => {
  const win = (patch: Partial<Limit>) => limitRows([limit(patch)], NOW, new Set())[0]?.windows[0];

  test("the edges agree with the words", () => {
    expect([win({ usedPercent: 0 })?.left, win({ usedPercent: 0 })?.filledCells]).toEqual([
      "100% left",
      40,
    ]);
    expect([win({ usedPercent: 0.4 })?.left, win({ usedPercent: 0.4 })?.filledCells]).toEqual([
      "99% left",
      39,
    ]);
    expect([win({ usedPercent: 99.6 })?.left, win({ usedPercent: 99.6 })?.filledCells]).toEqual([
      "<1% left",
      1,
    ]);
    expect([win({ usedPercent: 100 })?.left, win({ usedPercent: 100 })?.filledCells]).toEqual([
      "0% left",
      0,
    ]);
  });

  test("out-of-range readings are clamped", () => {
    expect(win({ usedPercent: 140 })?.filledCells).toBe(0);
    expect(win({ usedPercent: -5 })?.left).toBe("100% left");
  });

  test("near a limit only the words change: 8% left", () => {
    const near = win({ usedPercent: 92, status: "warning" });

    expect([near?.left, near?.filledCells, near?.note]).toEqual([
      "8% left",
      3,
      "Near the limit · resets in 1h 48m",
    ]);
  });

  test("a status-only reading fills by status", () => {
    expect(win({ usedPercent: null, status: "reached" })?.filledCells).toBe(0);
    expect(win({ usedPercent: null, status: "ok" })?.filledCells).toBe(40);
    expect(win({ usedPercent: null })?.left).toBeNull();
  });

  test("three windows, as Claude reports them with a model-scoped weekly", () => {
    const [row] = limitRows(
      [limit({}), limit({ kind: "weekly" }), limit({ kind: "weekly", scope: "Fable" })],
      NOW,
      new Set()
    );

    expect(row?.windows.map((w) => w.label)).toEqual(["5-hour window", "Weekly", "Weekly · Fable"]);
  });
});

describe("phrases", () => {
  test("resets", () => {
    expect(resetPhrase("2026-09-30T15:30:00Z", NOW)).toBe("in 30m");
    expect(resetPhrase("2026-10-05T09:00:00Z", NOW)).toMatch(/^[A-Z][a-z]{2} \d\d:\d\d$/);
  });
});
