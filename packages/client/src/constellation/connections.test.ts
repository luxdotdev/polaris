import { expect, test } from "bun:test";
import { Effect } from "effect";
import type { ConnectionStatus } from "../HostConnection.ts";
import { connectionObservations } from "./connections.ts";
import { graph, hostInfo, WORKER } from "./graph.testing.ts";

const status = (state: ConnectionStatus["state"]): ConnectionStatus => ({
  state,
  failure: null,
  attempt: 0,
  since: 0,
  nextAttemptAt: null,
  epoch: 1,
  latencyMs: null,
  lastSeenAt: null,
  capabilities: ["constellation"],
  host: hostInfo(WORKER),
});

test("only observed Offline/Connected state relays, with owner reconnect/new Attempt replay and failed-send retry", async () => {
  const observations = connectionObservations();
  const sent: boolean[] = [];
  let epoch = 1;
  let fail = true;

  const byId = () => ({
    epoch,
    observe: ({ offline }: { offline: boolean }) =>
      fail
        ? Effect.fail("owner unavailable")
        : Effect.sync(() => {
            sent.push(offline);
          }),
  });

  const publish = (id = "a1") => Effect.runPromise(observations.publish([graph(id)], byId));
  observations.observe(status("reconnecting"));
  await publish();
  expect(sent).toEqual([]);
  observations.observe(status("offline"));
  await publish();
  expect(sent).toEqual([]);
  fail = false;
  await publish();
  await publish();
  expect(sent).toEqual([true]);
  await publish("a2");
  expect(sent).toEqual([true, true]);
  epoch++;
  await publish("a2");
  expect(sent).toEqual([true, true, true]);
  observations.observe(status("connected"));
  await publish("a2");
  expect(sent.at(-1)).toBe(false);
});

test("a new worker Connection epoch replays Connected even without an Offline observation", async () => {
  const observations = connectionObservations();
  let sent = 0;

  const publish = () =>
    Effect.runPromise(
      observations.publish([graph("a1")], () => ({
        epoch: 1,
        observe: () =>
          Effect.sync(() => {
            sent++;
          }),
      }))
    );

  observations.observe(status("connected"));
  await publish();
  await publish();
  expect(sent).toBe(1);
  observations.observe({ ...status("connected"), epoch: 2 });
  await publish();
  expect(sent).toBe(2);
});
