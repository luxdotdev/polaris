import "../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { HostStreamItem, Sequence } from "@polaris/protocol";
import { polaris, standInBridge } from "../features/bridge.ts";
import { fixtureSchedule } from "../features/schedule/preview/fixtures.ts";
import { hostView } from "../routes/fixtures.testing.ts";
import { installFakeBridge } from "../test/bridge.testing.ts";
import { connect } from "./store.ts";

afterEach(() => standInBridge(null));

const settle = async (done: () => boolean) => {
  for (let tries = 0; tries < 50 && !done(); tries++) await Bun.sleep(10);
};

/** A connected Host with `schedules`, its feed open. */
const connected = () => {
  const bridge = installFakeBridge();

  bridge.answerOk("cache.get", []);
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

const snapshot = (sequence: number, schedules: ReturnType<typeof fixtureSchedule>[]) =>
  HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(sequence),
    workspaces: [],
    worktrees: [],
    sessions: [],
    schedules,
  });

test("the Snapshot's Schedules fill the Host model, and no schedules.list is asked", async () => {
  const { bridge, store, push } = connected();

  await Bun.sleep(20);
  push([snapshot(4, [fixtureSchedule(1)])]);
  await settle(() => (store.getState().hostModels["local"]?.schedules.size ?? 0) > 0);
  expect([...(store.getState().hostModels["local"]?.schedules.keys() ?? [])]).toEqual([
    fixtureSchedule(1).id,
  ]);
  expect(bridge.sent("schedules.list")).toHaveLength(0);
});

test("a paused Schedule in the Snapshot raises no alert", async () => {
  const paused = fixtureSchedule(1, { state: "paused", pauseReason: "failures" });
  const { store, push } = connected();

  await Bun.sleep(20);
  push([
    snapshot(4, [paused]),
    HostStreamItem.cases.Synchronized.make({ sequence: Sequence.make(4) }),
  ]);
  await settle(() => (store.getState().hostModels["local"]?.schedules.size ?? 0) > 0);
  expect(store.getState().hostModels["local"]?.schedules.get(paused.id)?.state).toBe("paused");
  expect(store.getState().hostModels["local"]?.scheduleAlerts).toEqual([]);
});
