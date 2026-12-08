import { expect, test } from "bun:test";
import { agyLimits, codexBarSnapshots } from "./decode.ts";
import { agyOutput, codexOutput, EMAIL, EPOCH, ORG, RESET } from "./testing.ts";

const codexBarLimits = (text: string, at: string) =>
  codexBarSnapshots(text, at)?.accounts.flatMap((snapshot) => snapshot.limits) ?? [];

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
  expect(agyLimits(JSON.stringify({ ...agyOutput, status: "FAILURE" }), now)).toBeNull();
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
    { provider: "openrouter", harness: null, account: null, kind: "primary", resetsAt: null },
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

  const [snapshot] =
    codexBarSnapshots(JSON.stringify([{ provider: "claude", usage }]), now)?.accounts ?? [];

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

  const [snapshot] =
    codexBarSnapshots(JSON.stringify([{ provider: "claude", usage }]), now)?.accounts ?? [];

  expect(snapshot?.noFiveHour).toBeNull();
});

test("oversized agy and CodexBar inventories do not produce partial readings", () => {
  const group = agyOutput.command.data.groups[0];

  const groups = Array.from({ length: 33 }, (_, i) => ({
    ...group,
    name: i % 2 === 0 ? "Gemini Models" : "Claude Models",
  }));

  const oversizedAgy = { ...agyOutput, command: { data: { groups } } };
  expect(
    agyLimits(
      JSON.stringify({ ...oversizedAgy, command: { data: { groups: groups.slice(0, 32) } } }),
      now
    )
  ).toHaveLength(4);
  expect(agyLimits(JSON.stringify(oversizedAgy), now) ?? []).toHaveLength(0);

  const [base] = codexOutput();

  const providers = Array.from({ length: 65 }, (_, i) => ({
    ...base,
    usage: { ...base?.usage, identity: { accountEmail: `account-${i}@example.test` } },
  }));

  expect(codexBarLimits(JSON.stringify(providers.slice(0, 64)), now)).toHaveLength(128);
  expect(codexBarLimits(JSON.stringify(providers), now)).toHaveLength(0);

  const extraRateWindows = Array.from({ length: 17 }, (_, i) => ({
    id: `window-${i}`,
    window: { usedPercent: 12, windowMinutes: 60 },
  }));

  const usage = { ...base?.usage, extraRateWindows };
  expect(codexBarLimits(JSON.stringify([providers[0], { ...base, usage }]), now)).toHaveLength(0);
});

test("the account hash ignores identity case and whitespace but separates accounts and providers", () => {
  const read = (fixture: string) => codexBarLimits(fixture, now)[0]?.account;
  const first = read(JSON.stringify(codexOutput()));
  expect(first).toBe("3a6e034f4dcbcb5c125d50af0e28a317f2df2c241a7ae0a67cce34745ecf72a0");
  expect(
    read(JSON.stringify(codexOutput(` ${EMAIL.toUpperCase()} `, ` ${ORG.toUpperCase()} `)))
  ).toBe(first);
  expect(read(JSON.stringify(codexOutput("other@example.test")))).not.toBe(first);
  const [provider] = codexOutput();
  const alternative = { ...provider, provider: "openrouter" };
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
      { id: "opus", window: { usedPercent: 10, windowMinutes: 10_080, resetsAt: RESET } },
    ],
  };

  const rows = codexBarLimits(JSON.stringify([{ provider: "claude", usage }]), now);

  expect(rows.map((row) => row.scope)).toEqual([null, "Fable", "opus"]);
});

test("installed sources retain recognized usage windows but not unclassified display labels", () => {
  const [group] = agyOutput.command.data.groups;
  const identity = { accountOrganization: "Pro" };
  const unclassified = "Preview Workspace";

  const agy = {
    ...agyOutput,
    command: { data: { groups: [group, { ...group, name: unclassified }] } },
  };

  expect(agyLimits(JSON.stringify(agy), now)?.map((row) => row.scope)).toEqual([
    "Gemini Models",
    "Gemini Models",
  ]);

  const usage = {
    identity,
    loginMethod: "Pro",
    primary: { usedPercent: 15, windowMinutes: 300 },
    extraRateWindows: [
      { id: "preview-window", title: unclassified, window: { usedPercent: 50, windowMinutes: 60 } },
      { id: "sonnet", title: unclassified, window: { usedPercent: 14, windowMinutes: 10_080 } },
    ],
  };

  const rows = codexBarLimits(
    JSON.stringify([
      { provider: "claude", usage },
      { provider: "preview-backend", usage },
    ]),
    now
  );

  expect(rows.map(({ provider, plan, kind, scope }) => ({ provider, plan, kind, scope }))).toEqual([
    { provider: "claude", plan: null, kind: "five-hour", scope: null },
    { provider: "claude", plan: null, kind: "weekly", scope: "sonnet" },
  ]);
});
