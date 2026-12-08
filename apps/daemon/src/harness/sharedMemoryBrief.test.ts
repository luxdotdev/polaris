import { expect, test } from "bun:test";
import { SessionId, SHARED_MEMORY_LIMITS, TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import type { OpenOptions } from "./HarnessDriver.ts";
import { startupMemory } from "./sharedMemoryBrief.ts";

const markdown = "## Synthetic reference\n".padEnd(SHARED_MEMORY_LIMITS.brief, "a");

const turnId = TurnId.make("intended");

const options = {
  sessionId: SessionId.make("memory"),
  cwd: "/repo",
  permissionMode: "supervised",
  effort: null,
  model: null,
  resumeCursor: null,
  sharedMemoryStartup: { turnId, read: Effect.succeed(markdown) },
} satisfies OpenOptions;

test("startup data preserves exact Markdown on its intended Turn only", () => {
  const memory = startupMemory(options);
  expect(Effect.runSync(memory.take(turnId, true))).toBe(markdown);
  expect(Effect.runSync(memory.take(turnId, true))).toBeUndefined();
});

test.each([
  { sharedMemoryStartup: { turnId, read: Effect.succeed("") } },
  { sharedMemoryStartup: { turnId, read: Effect.succeed(`${markdown}x`) } },
  { resumeCursor: "saved" },
  { readOnly: true },
])("startup data is absent for %j", (override) => {
  expect(
    Effect.runSync(startupMemory({ ...options, ...override }).take(turnId, true))
  ).toBeUndefined();
});

test("another Turn cannot use a brief reserved for an abandoned first Turn", () => {
  const memory = startupMemory({
    ...options,
    sharedMemoryStartup: { turnId, read: Effect.die("wrong Turn read the brief") },
  });

  expect(Effect.runSync(memory.take(TurnId.make("another"), true))).toBeUndefined();
  expect(Effect.runSync(memory.take(turnId, true))).toBeUndefined();
});

test("Continue cannot read a brief reserved for that same Turn ID", () => {
  const memory = startupMemory({
    ...options,
    sharedMemoryStartup: { turnId, read: Effect.die("Continue read the brief") },
  });

  expect(Effect.runSync(memory.take(turnId, false))).toBeUndefined();
  expect(Effect.runSync(memory.take(turnId, true))).toBeUndefined();
});
