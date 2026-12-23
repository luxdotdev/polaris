import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  type HarnessKind,
  type NotGranted,
  type Schedule,
  SchedulePlacement,
  ScheduleRule,
  ScheduleTarget,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { makeFakeDriver, makeFakes } from "../engine/testing.ts";
import { userActor } from "../transport/actor.ts";
import { observeSends } from "./driver.testing.ts";
import {
  create,
  daemon,
  registerWorkspace,
  run,
  runNow,
  scheduleInput,
  startedBy,
  stateFile,
  testClock,
} from "./live.testing.ts";
import { Schedules } from "./service.ts";
import { command } from "./testing.ts";

const fixture = () => ({
  filename: stateFile(),
  driver: observeSends(makeFakeDriver("codex")),
  fakes: makeFakes(),
  clock: testClock(),
});

const later = { rule: ScheduleRule.cases.Once.make({ at: "2030-01-01T09:00:00.000Z" }) };

const starting = (model: string, daybreak?: boolean, harness: HarnessKind = "codex") => {
  const start = {
    harness,
    model,
    effort: null,
    permissionMode: "supervised" as const,
    placement: SchedulePlacement.cases.InPlace.make({}),
  };

  return ScheduleTarget.cases.NewSession.make({
    start: daybreak === undefined ? start : { ...start, daybreak },
  });
};

const pickOf = ({ target }: Schedule) =>
  Predicate.isTagged(target, "NewSession")
    ? { model: target.start.model, daybreak: target.start.daybreak }
    : null;

const refused = (error: { readonly _tag: string } | NotGranted) =>
  "reason" in error ? error.reason : error._tag;

test.each([
  ["Daybreak on gpt-6-sol", "gpt-6-sol", true, { model: "gpt-6-sol", daybreak: true }],
  ["a retired Blue id", "daybreak-blue", undefined, { model: "gpt-6-sol", daybreak: true }],
  ["no Daybreak", "gpt-6-sol", undefined, { model: "gpt-6-sol", daybreak: false }],
])("a firing starts its session with the Schedule's pick: %s", async (_, model, on, ran) => {
  await run(
    daemon(fixture()),
    Effect.gen(function* () {
      const target = starting(model, on);
      const schedule = yield* create(scheduleInput(yield* registerWorkspace, { ...later, target }));
      expect(pickOf(schedule)).toEqual({ ...ran, daybreak: ran.daybreak || undefined });

      yield* runNow(schedule.id, command());
      expect((yield* startedBy(schedule.id))[0]?.session).toMatchObject(ran);
    })
  );
});

test.each([
  ["Daybreak Red", starting("daybreak-red"), "doesn't run Daybreak Red"],
  ["Daybreak off Codex", starting("claude-opus-5-5", true, "claude"), "only available for Codex"],
])("%s is refused when the Schedule is made or changed", async (_, target, why) => {
  await run(
    daemon(fixture()),
    Effect.gen(function* () {
      const workspaceId = yield* registerWorkspace;
      const made = yield* Effect.flip(create(scheduleInput(workspaceId, { ...later, target })));
      expect(refused(made)).toContain(why);

      const kept = yield* create(scheduleInput(workspaceId, { ...later, target: starting("m") }));
      const schedules = yield* Schedules;

      const changed = yield* Effect.flip(
        schedules.change(kept.id, { target }, userActor, command())
      );

      expect(refused(changed)).toContain(why);
    })
  );
});

test("a Schedule saved with a retired id before Daybreak is listed and fired on gpt-6-sol with it", async () => {
  const f = fixture();

  const id = await run(
    daemon(f),
    Effect.gen(function* () {
      const target = starting("gpt-6.1-sol");

      return (yield* create(scheduleInput(yield* registerWorkspace, { ...later, target }))).id;
    })
  );

  const db = new Database(f.filename);
  db.run("UPDATE schedules SET data = replace(data, 'gpt-6.1-sol', 'gpt-daybreak-blue-latest')");
  db.close();

  await run(
    daemon(f),
    Effect.gen(function* () {
      const { schedules } = yield* (yield* Schedules).list({}, userActor);
      expect(schedules.map(pickOf)).toEqual([{ model: "gpt-6-sol", daybreak: true }]);

      yield* runNow(id, command());
      expect((yield* startedBy(id))[0]?.session).toMatchObject({
        model: "gpt-6-sol",
        daybreak: true,
      });
    })
  );
});
