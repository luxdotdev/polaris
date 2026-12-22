import { expect, test } from "bun:test";
import { DomainEvent, ScheduleRule, Workspace } from "@polaris/protocol";
import { Effect, Fiber, Predicate } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { gateFiringCommits } from "./admission.testing.ts";
import { fixture, setTime, START } from "./handoff.testing.ts";
import {
  create,
  daemon,
  permissivePolicy,
  registerWorkspace,
  run,
  runNow,
  scheduleInput,
  startedBy,
} from "./live.testing.ts";
import { command } from "./testing.ts";

const once = ScheduleRule.cases.Once.make({ at: "2026-12-10T16:00:00.000Z" });

// V-318: a revoke between preflight and the firing's commit did not stop it.
test("a Grant revoked after the firing's first check but before its commit stops it: refused, nothing started", async () => {
  const f = fixture();
  const request = command();
  const gate = gateFiringCommits(request);

  const policy = permissivePolicy((schedule, model) =>
    model.workspaces.get(schedule.workspaceId)?.sessionGrant.includes("schedule")
      ? null
      : { reason: "revoked", detail: "The Workspace no longer holds the schedule Grant." }
  );

  await Effect.runPromise(setTime(f, START));

  await run(
    daemon({ ...f, policy, wrapStore: gate.wrapStore }),
    Effect.gen(function* () {
      const store = yield* EventStore;
      const workspaceId = yield* registerWorkspace;
      const { sessionGrant, ...workspace } = (yield* store.model).workspaces.get(workspaceId)!;

      const grant = (held: boolean) =>
        store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.WorkspaceUpdated.make({
                workspace: new Workspace({
                  ...workspace,
                  sessionGrant: held
                    ? [...sessionGrant, "schedule"]
                    : sessionGrant.filter((kind) => kind !== "schedule"),
                }),
              }),
            ]),
        });

      yield* grant(true);
      const made = yield* create(scheduleInput(workspaceId, { rule: once }));
      const firing = yield* Effect.forkChild(runNow(made.id, request));
      yield* gate.arrived;
      yield* grant(false);
      yield* gate.release;
      const outcome = (yield* Fiber.join(firing)).lastFiring?.outcome;

      expect(Predicate.isTagged(outcome, "Failed") && outcome.reason).toBe("revoked");
      expect(yield* startedBy(made.id)).toHaveLength(0);
    })
  );
});
