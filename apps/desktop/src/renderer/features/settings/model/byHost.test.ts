import { describe, expect, test } from "bun:test";
import {
  byHost,
  type CodexBarSetting,
  codexBarSwitches,
  flipped,
  type HostUsage,
  readSettled,
  readStarted,
  scopeOf,
  UNREAD,
  writeSettled,
} from "./byHost.ts";
import { type Limit, limitRows } from "./planLimits.ts";
import { type Bucket, pricedEstimate, usageSummary } from "./usage.ts";

const NOW = Date.parse("2026-09-30T15:00:00Z");

const bucket = (hour: string, input: number, usd: number): Bucket => ({
  hour,
  harness: "claude",
  model: "opus-5",
  sessionId: null,
  tokens: { input, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, cacheWrite1h: 0 },
  reportedCost: null,
  longContext: [],
  estimate: { estimatedUsd: usd, unpricedTokens: 0 },
});

const limit = (usedPercent: number, observedAt: string): Limit => ({
  harness: "claude",
  provider: "claude",
  account: null,
  source: "harness",
  kind: "five-hour",
  scope: null,
  windowMinutes: 300,
  usedPercent,
  status: "ok",
  resetsAt: "2026-09-30T16:48:00Z",
  observedAt,
  plan: "max",
  weeklyPerSession: null,
});

/** The Vega Studio's reading is older; the Linux VM's newer one wins across All hosts. */
const HOSTS: ReadonlyArray<HostUsage> = [
  {
    key: "mac",
    buckets: [bucket("2026-09-29T12:00:00Z", 4_000, 2), bucket("2026-09-30T09:00:00Z", 1_000, 1)],
    limits: [limit(10, "2026-09-30T14:00:00Z")],
    indexing: false,
    codexbarFound: false,
  },
  {
    key: "vm",
    // The August bucket is outside a 7-day range, though inside a 90-day one.
    buckets: [bucket("2026-09-30T10:00:00Z", 2_000, 0.5), bucket("2026-08-15T10:00:00Z", 9_000, 9)],
    limits: [limit(20, "2026-09-30T14:20:00Z")],
    indexing: true,
    codexbarFound: false,
  },
];

const tokensOf = (key: string | null) =>
  usageSummary({ buckets: scopeOf(HOSTS, key).buckets, days: 7, now: NOW }).tokens;

const leftOf = (key: string | null) =>
  limitRows(
    scopeOf(HOSTS, key).limitHosts.map((h) => ({ ...h, label: h.key })),
    NOW,
    new Set()
  )[0]?.windows[0]?.left;

describe("scopeOf", () => {
  test("one Host narrows the totals, the Plan Limits and indexing to that Host", () => {
    expect(tokensOf(null)).toBe(7_000);
    expect(tokensOf("mac")).toBe(5_000);
    expect(leftOf(null)).toBe("80% left");
    expect(leftOf("mac")).toBe("90% left");
    expect(scopeOf(HOSTS, "mac").indexing).toBe(false);
    expect(scopeOf(HOSTS, null).indexing).toBe(true);
  });

  test("a Host that no longer reports Usage falls back to All hosts", () => {
    expect(scopeOf(HOSTS, "gone").hostCount).toBe(2);
    expect(tokensOf("gone")).toBe(7_000);
  });
});

describe("byHost", () => {
  test("one row per Host for the range, most tokens first, summing to All hosts", () => {
    const rows = byHost({ hosts: HOSTS.toReversed(), days: 7, now: NOW, estimate: pricedEstimate });

    const all = usageSummary({
      buckets: scopeOf(HOSTS, null).buckets,
      days: 7,
      now: NOW,
      estimate: pricedEstimate,
    });

    expect(rows.map((r) => [r.key, r.tokens, r.cost.usd])).toEqual([
      ["mac", 5_000, 3],
      ["vm", 2_000, 0.5],
    ]);
    expect(rows.reduce((n, r) => n + r.tokens, 0)).toBe(all.tokens);
    expect(rows.reduce((n, r) => n + r.cost.usd, 0)).toBe(all.cost.usd);
  });
});

describe("the CodexBar switch", () => {
  const found = HOSTS.map((h) => ({ ...h, codexbarFound: h.key === "mac" }));
  const read = (value: boolean | null) => readSettled(readStarted(UNREAD), { ok: true, value });
  const one = (s: CodexBarSetting) => codexBarSwitches(found, { mac: s })[0];

  test("shows only on Hosts where CodexBar is found", () => {
    expect(codexBarSwitches(found, {}).map((s) => s.key)).toEqual(["mac"]);
  });

  test("waits, disabled, for the first read; a failed read keeps it disabled", () => {
    expect(codexBarSwitches(found, {})[0]?.disabled).toBe(true);
    expect(one(readSettled(readStarted(UNREAD), { ok: false }))).toMatchObject({
      disabled: true,
      error: { kind: "read" },
    });
  });

  test("reads on while unset, and off only once the setting is false", () => {
    expect([read(null), read(true), read(false)].map((s) => one(s)?.checked)).toEqual([
      true,
      true,
      false,
    ]);
    expect(one(read(null))?.disabled).toBe(false);
  });

  test("a read waits while a write is in flight, so the switch keeps showing the flip", () => {
    const off = flipped(read(null), false);

    expect(readStarted(off)).toBe(off);
    expect(one(writeSettled(off, { ok: true }))).toMatchObject({ checked: false, disabled: false });
  });

  test("waits, disabled, while a write is in flight, and ignores a flip meanwhile", () => {
    const off = flipped(read(null), false);

    expect(one(off)).toMatchObject({ checked: false, disabled: true });
    expect(flipped(off, true)).toBe(off);
  });

  test("a refused write shows what the Host last confirmed, not the flip before it", () => {
    const confirmedOff = writeSettled(flipped(read(null), false), { ok: true });
    const refusedOn = writeSettled(flipped(confirmedOff, true), { ok: false, message: "denied" });

    expect(one(confirmedOff)).toMatchObject({ checked: false, disabled: false });
    expect(one(refusedOn)).toMatchObject({
      checked: false,
      disabled: false,
      error: { kind: "write", message: "denied" },
    });
  });

  test("a refused write's message stays through a later read, until the next flip", () => {
    const refused = writeSettled(flipped(read(null), false), { ok: false, message: "denied" });
    const reread = readSettled(readStarted(refused), { ok: true, value: null });

    expect(one(reread)).toMatchObject({ checked: true, error: { kind: "write" } });
    expect(one(flipped(reread, false))?.error).toBeNull();
  });

  test("a successful read clears a failed read's message", () => {
    const failed = readSettled(readStarted(UNREAD), { ok: false });

    expect(one(readSettled(readStarted(failed), { ok: true, value: false }))).toMatchObject({
      checked: false,
      disabled: false,
      error: null,
    });
  });
});
