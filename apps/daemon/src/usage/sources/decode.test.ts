import { expect, test } from "bun:test";
import { agyLimits, codexBarSnapshots } from "./decode.ts";
import { agyOutput, codexOutput, EMAIL, EPOCH, ORG, RESET } from "./testing.ts";

const codexBarLimits = (text: string, at: string) =>
  codexBarSnapshots(text, at).flatMap((snapshot) => snapshot.limits);

const now = "2026-12-07T11:00:00.000Z";

test("agy emits the tightest bucket for each group and window, with no reset for an inactive bucket", () => {
  const rows = agyLimits(JSON.stringify(agyOutput), now);
  expect(rows).toMatchObject([
    {
      provider: "antigravity",
      harness: "antigravity",
      source: "harness",
      account: null,
      kind: "five-hour",
      scope: "Gemini Models",
      windowMinutes: 300,
      usedPercent: 75,
      resetsAt: RESET,
      observedAt: now,
    },
    {
      kind: "weekly",
      scope: "Gemini Models",
      windowMinutes: 10_080,
      usedPercent: 0,
      resetsAt: null,
    },
  ]);
  expect(agyLimits(JSON.stringify({ ...agyOutput, status: "FAILURE" }), now)).toEqual([]);
});

test("CodexBar reports extra windows and providers without a Harness; skips placeholders, errors and epoch resets", () => {
  const rows = codexBarLimits(JSON.stringify(codexOutput()), now);
  expect(rows).toMatchObject([
    {
      provider: "codex",
      source: "codexbar",
      harness: "codex",
      kind: "five-hour",
      scope: null,
      usedPercent: 30,
      resetsAt: RESET,
      plan: "Pro",
      observedAt: "2026-12-07T10:20:00.000Z",
    },
    { provider: "codex", kind: "weekly", scope: "sonnet", usedPercent: 100, status: "reached" },
    { provider: "other-provider", harness: null, account: null, kind: "primary", resetsAt: null },
  ]);
});

test.each([
  ["null duration", { usedPercent: 35, windowMinutes: null }, false],
  ["missing duration", { usedPercent: 35 }, false],
  ["no primary", null, true],
  ["synthetic primary", { usedPercent: 0, isSyntheticPlaceholder: true }, true],
])("CodexBar absence evidence: %s", (_label, primary, provesAbsence) => {
  const usage = {
    primary,
    secondary: { usedPercent: 18, windowMinutes: 10_080, resetsAt: RESET },
  };

  const [snapshot] = codexBarSnapshots(JSON.stringify([{ provider: "claude", usage }]), now);

  expect(snapshot?.limits.map((limit) => limit.kind)).toContain("weekly");
  expect(snapshot?.noFiveHour).toEqual(
    provesAbsence
      ? { provider: "claude", account: null, observedAt: now, source: "codexbar" }
      : null
  );
});

test.each([
  ["no weekly reading", null],
  [
    "synthetic weekly reading",
    { usedPercent: 0, windowMinutes: 10_080, isSyntheticPlaceholder: true },
  ],
  ["epoch reset", { usedPercent: 21, windowMinutes: 10_080, resetsAt: EPOCH }],
])("Claude Ultra with %s does not establish absence", (_label, secondary) => {
  const usage = { loginMethod: "ultra", primary: { usedPercent: 35 }, secondary };
  const [snapshot] = codexBarSnapshots(JSON.stringify([{ provider: "claude", usage }]), now);

  expect(snapshot?.noFiveHour).toBeNull();
});

test("the account hash ignores identity case and whitespace but separates accounts and providers", () => {
  const read = (fixture: string) => codexBarLimits(fixture, now)[0]?.account;
  const first = read(JSON.stringify(codexOutput()));
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  expect(
    read(JSON.stringify(codexOutput(` ${EMAIL.toUpperCase()} `, ` ${ORG.toUpperCase()} `)))
  ).toBe(first);
  expect(read(JSON.stringify(codexOutput("other@example.test")))).not.toBe(first);
  const [provider] = codexOutput();
  const alternative = { ...provider, provider: "alternate-provider" };
  expect(read(JSON.stringify([alternative]))).not.toBe(first);
  const usage = { ...provider?.usage, loginMethod: `Pro · ${ORG}` };
  expect(codexBarLimits(JSON.stringify([{ ...provider, usage }]), now)[0]?.plan).toBeNull();
});

test("a CodexBar extra window is scoped by its title, so it names the Model", () => {
  const usage = {
    secondary: { usedPercent: 97, windowMinutes: 10_080, resetsAt: RESET },
    extraRateWindows: [
      {
        id: "claude-weekly-scoped-fable",
        title: "Fable only",
        window: { usedPercent: 59, windowMinutes: 10_080, resetsAt: RESET },
      },
      { id: "untitled", window: { usedPercent: 10, windowMinutes: 10_080, resetsAt: RESET } },
    ],
  };

  const rows = codexBarLimits(JSON.stringify([{ provider: "claude", usage }]), now);

  expect(rows.map((row) => row.scope)).toEqual([null, "Fable", "untitled"]);
});
