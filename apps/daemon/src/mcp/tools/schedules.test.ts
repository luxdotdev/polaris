import { expect, test } from "bun:test";
import { SchedulePlacement, TaskId, WorkspaceId } from "@polaris/protocol";
import { Effect } from "effect";
import { Schedules } from "../../schedules/service.ts";
import { schedulesTest, TEST_NOW } from "../../schedules/testing.ts";
import { unavailableSessions } from "../sessions/index.ts";
import { fakeCommands, workerBinding } from "../testing.ts";
import { attachSessionTools, availableConstellationTools } from "./index.ts";
import type { ScheduleContext } from "./schedules.ts";

const schedules = Effect.runSync(
  Effect.provide(
    Effect.gen(function* () {
      return yield* Schedules;
    }),
    schedulesTest()
  )
);

const free: ScheduleContext = {
  caller: {
    workspaceId: WorkspaceId.make("ws"),
    start: {
      harness: "claude",
      model: null,
      effort: null,
      permissionMode: "supervised",
      placement: SchedulePlacement.cases.InPlace.make({}),
    },
  },
  workspaceNames: new Map(),
  pairedIn: [],
};

const scheduleNames = (tools: ReadonlyArray<{ readonly name: string }>) =>
  tools.flatMap((tool) => (tool.name.startsWith("schedule") ? [tool.name] : []));

test("a pair's worker of running paired Sweeps gets neither Schedule tool, and a cached one refuses", async () => {
  let context = free;
  const { commands } = fakeCommands();

  attachSessionTools(commands, {
    ...unavailableSessions,
    schedules: {
      schedules,
      context: () => Effect.sync(() => context),
      zone: "America/New_York",
      now: () => new Date(TEST_NOW),
    },
  });

  const before = await availableConstellationTools(workerBinding, commands);

  expect(scheduleNames(before)).toEqual(["schedules", "schedule"]);

  context = { ...free, pairedIn: [TaskId.make("R1")] };

  expect(scheduleNames(await availableConstellationTools(workerBinding, commands))).toEqual([]);

  // A Harness that cached the earlier listing still can't schedule past the review.
  const cached = before.find((tool) => tool.name === "schedule");
  const result = await cached?.call({ message: "Report back", at: "in 1h" });

  expect(result?.isError).toBe(true);
  expect(result?.content[0]?.text).toBe(
    "E-SWEEP-INDEPENDENT: This session is a pair of R1's paired Sweeps and works alone until they settle: it can't schedule work\nFix: Finish the Sweep in this Turn; nothing scheduled may carry it past the review."
  );
});
