import "../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { HostStreamItem, Sequence } from "@polaris/protocol";
import { polaris, standInBridge } from "../features/bridge.ts";
import { fixtureSchedule } from "../features/schedule/preview/fixtures.ts";
import { hostView } from "../routes/fixtures.testing.ts";
import { installFakeBridge } from "../test/bridge.testing.ts";
import { connect } from "./store.ts";
import { until } from "./until.testing.ts";

afterEach(() => standInBridge(null));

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

  return { store, push };
};

const snapshot = (sequence: number, schedules: ReturnType<typeof fixtureSchedule>[]) =>
  HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(sequence),
    workspaces: [],
    worktrees: [],
    sessions: [],
    schedules,
  });

test("the Snapshot's Schedules fill the Host model", async () => {
  const { store, push } = connected();

  push([snapshot(4, [fixtureSchedule(1)])]);
  await until(store, (state) => (state.hostModels["local"]?.schedules.size ?? 0) > 0);
  expect([...(store.getState().hostModels["local"]?.schedules.keys() ?? [])]).toEqual([
    fixtureSchedule(1).id,
  ]);
});
