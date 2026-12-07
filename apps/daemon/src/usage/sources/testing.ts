import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Clock, Effect, Layer, Stream } from "effect";
import { UsageSessions } from "../sessions.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

export const withSourcePath = Effect.acquireRelease(
  Effect.sync(() => newTempDir("limit-sources-", { short: true })),
  (root) => Effect.sync(() => removeTempDir(root))
);

export const fakeSource = (root: string, name: string, code: string) => {
  const bin = join(root, name);
  writeFileSync(bin, `#!/bin/sh\nexec ${quote(process.execPath)} -e ${quote(code)} -- "$@"\n`, {
    mode: 0o700,
  });

  return bin;
};

export const waitForFile = (path: string) =>
  Effect.promise(async () => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (existsSync(path)) return;
      await Bun.sleep(10);
    }

    throw new Error("Fake source did not start");
  });

export const EMAIL = "skyler@example.test";

export const ORG = "Synthetic Demo Team";

export const RESET = "2026-12-07T18:00:00.000Z";

export const EPOCH = "1970-01-01T00:00:00Z";

export const agyOutput = {
  status: "SUCCESS",
  command: {
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "model-a",
              name: "Gemini",
              window: "5h",
              remaining_fraction: 0.5,
              reset_time: RESET,
            },
            {
              id: "model-b",
              name: "Gemini Lite",
              window: "5h",
              remaining_fraction: 0.25,
              reset_time: RESET,
            },
            {
              id: "model-c",
              name: "Gemini Pro",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: EPOCH,
            },
            { id: "model-d", name: "Unsupported", window: "invalid", remaining_fraction: 0 },
          ],
        },
      ],
    },
  },
};

export const codexOutput = (email = EMAIL, org = ORG) => [
  {
    provider: "codex",
    source: "oauth",
    usage: {
      identity: { accountEmail: email, accountOrganization: org, providerID: "codex" },
      loginMethod: "Pro",
      updatedAt: "2026-12-07T10:20:00Z",
      primary: { usedPercent: 30, windowMinutes: 300, resetsAt: RESET, resetDescription: email },
      secondary: { usedPercent: 0, windowMinutes: 10_080, isSyntheticPlaceholder: true },
      tertiary: { usedPercent: 100, windowMinutes: 10_080, resetsAt: EPOCH },
      extraRateWindows: [
        {
          id: "sonnet",
          title: org,
          window: { usedPercent: 100, windowMinutes: 10_080, resetsAt: RESET },
        },
        { id: org, title: "Private", window: { usedPercent: 90, windowMinutes: 500 } },
      ],
    },
  },
  {
    provider: "other-provider",
    source: "cli",
    usage: { primary: { usedPercent: 0, resetsAt: null } },
  },
  {
    provider: "failed-provider",
    error: { message: email },
    usage: { primary: { usedPercent: 100, resetsAt: RESET } },
  },
];

export const printJson = (value: typeof agyOutput | ReturnType<typeof codexOutput>) =>
  `process.stdout.write(${JSON.stringify(JSON.stringify(value))});`;

export const sourceSessions = Layer.succeed(UsageSessions, {
  history: Effect.succeed([]),
  current: Effect.succeed([]),
  activity: Stream.empty,
});

export const manualPollClock = Effect.gen(function* () {
  const live = yield* Clock.Clock;
  let time = 0n;
  const read = () => time;

  return {
    clock: {
      currentTimeMillis: live.currentTimeMillis,
      currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
      currentTimeNanos: live.currentTimeNanos,
      currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
      sleep: (duration) => live.sleep(duration),
      monotonicTimeNanos: Effect.sync(read),
      monotonicTimeNanosUnsafe: read,
    } satisfies Clock.Clock,
    advance: (ms: number) => {
      time += BigInt(ms) * 1_000_000n;
    },
  };
});
