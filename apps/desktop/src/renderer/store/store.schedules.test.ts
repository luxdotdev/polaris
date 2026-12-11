import "../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { DomainEvent, HostStreamItem, type ScheduleList, Sequence } from "@polaris/protocol";
import { polaris, standInBridge } from "../features/bridge.ts";
import { fixtureSchedule } from "../features/schedule/preview/fixtures.ts";
import { hostView } from "../routes/fixtures.testing.ts";
import { installFakeBridge } from "../test/bridge.testing.ts";
import { envelope } from "./fixtures.testing.ts";
import { connect } from "./store.ts";

afterEach(() => standInBridge(null));

const settle = async (done: () => boolean) => {
  for (let tries = 0; tries < 50 && !done(); tries++) await Bun.sleep(10);
};

/** A connected Host with `schedules`, its feed open; `list` answers each `schedules.list`. */
const connected = (list: () => Promise<ScheduleList>) => {
  const bridge = installFakeBridge();

  bridge.answerOk("cache.get", []);
  bridge.answer("schedules.list", () => list().then((value) => ({ ok: true, value })));
  const { store } = connect(polaris());
  const view = hostView("local");

  bridge
    .feeds("hosts")
    .at(-1)
    ?.listener.items([[{ ...view, status: { ...view.status, capabilities: ["schedules"] } }]]);

  const push = (items: ReadonlyArray<HostStreamItem>) =>
    bridge.feeds("host").at(-1)?.listener.items(items);

  return { bridge, store, push };
};

const snapshot = (sequence: number) =>
  HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(sequence),
    workspaces: [],
    worktrees: [],
    sessions: [],
  });

test("a Snapshot without Schedules is seeded by one schedules.list", async () => {
  const { bridge, store, push } = connected(() =>
    Promise.resolve({ sequence: Sequence.make(4), schedules: [fixtureSchedule(1)] })
  );

  await Bun.sleep(20);
  push([snapshot(4)]);
  await settle(() => (store.getState().hostModels["local"]?.schedules.size ?? 0) > 0);
  expect([...(store.getState().hostModels["local"]?.schedules.keys() ?? [])]).toEqual([
    fixtureSchedule(1).id,
  ]);
  expect(bridge.sent("schedules.list")).toHaveLength(1);
});

test("a list older than what the feed already brought is asked for again, not applied", async () => {
  let answers = 0;
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();

  const { bridge, store, push } = connected(async () => {
    answers += 1;

    if (answers === 1) {
      await gate;

      return { sequence: Sequence.make(4), schedules: [fixtureSchedule(1)] };
    }

    return { sequence: Sequence.make(5), schedules: [] };
  });

  await Bun.sleep(20);
  push([snapshot(4)]);
  await Bun.sleep(20);
  // Cancelled after the first list was taken: that list still has it.
  push([
    HostStreamItem.cases.Event.make({
      envelope: envelope(
        5,
        DomainEvent.cases.ScheduleCancelled.make({ scheduleId: fixtureSchedule(1).id })
      ),
    }),
  ]);
  release();
  await settle(() => bridge.sent("schedules.list").length > 1);
  await Bun.sleep(40);

  expect(bridge.sent("schedules.list")).toHaveLength(2);
  expect(store.getState().hostModels["local"]?.schedules.size).toBe(0);
});

test("a seeded paused Schedule raises no alert", async () => {
  const paused = fixtureSchedule(1, { state: "paused", pauseReason: "failures" });

  const { store, push } = connected(() =>
    Promise.resolve({ sequence: Sequence.make(4), schedules: [paused] })
  );

  await Bun.sleep(20);
  push([snapshot(4), HostStreamItem.cases.Synchronized.make({ sequence: Sequence.make(4) })]);
  await settle(() => (store.getState().hostModels["local"]?.schedules.size ?? 0) > 0);
  expect(store.getState().hostModels["local"]?.schedules.get(paused.id)?.state).toBe("paused");
  expect(store.getState().hostModels["local"]?.scheduleAlerts).toEqual([]);
});
