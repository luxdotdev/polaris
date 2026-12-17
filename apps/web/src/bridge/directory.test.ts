import { expect, test } from "bun:test";
import { sessionId } from "../../../desktop/src/renderer/store/fixtures.testing.ts";
import { endpoint } from "./directory.testing.ts";
import { connect, sessionKey } from "../../../desktop/src/renderer/store/store.ts";
import { createFakeCredentials } from "../fakeCredentials.ts";
import { createHostSource, createRelayBridge } from "./index.ts";

const until = async (ready: () => boolean) => {
  const deadline = Date.now() + 1500;

  while (!ready() && Date.now() < deadline) await Bun.sleep(5);
  expect(ready()).toBe(true);
};

test("the renderer keeps both feeds across a rename and resumes each once on a new transport", async () => {
  const a = endpoint();
  const b = endpoint();
  const descriptor = await a.host.descriptor();
  const next = { ...(await b.host.descriptor()), relayUrl: "wss://second.test/v1" };
  const hosts = createHostSource([descriptor]);

  const bridge = createRelayBridge({
    hosts,
    storage: null,
    credentials: {
      ...createFakeCredentials(),
      createSocket: (url) => (url === next.relayUrl ? b.host : a.host),
    },
  });

  const { store, openSession } = connect(bridge);
  const key = sessionKey(descriptor.key, sessionId);
  const release = openSession(descriptor.key, sessionId);
  const releaseSecond = openSession(descriptor.key, sessionId);
  const current = () => store.getState().sessions[key];
  const summary = () => store.getState().hostModels[descriptor.key];

  const updated = (n: number) =>
    current()?.session?.title === `Update ${n}` &&
    summary()?.sessions.get(sessionId)?.session.title === `Update ${n}`;

  try {
    await until(() => !!current()?.synchronized && !!summary()?.synchronized);
    hosts.setHosts([{ ...descriptor, label: "Renamed", colour: "#7c93d9" }]);
    expect(bridge.hostViews()[0]).toMatchObject({
      label: "Renamed",
      colour: "#7c93d9",
      status: { state: "connected" },
    });
    await a.renameSession(6);
    await until(() => updated(6));
    expect(a.host.handshakes).toHaveLength(1);
    releaseSecond();
    hosts.setHosts([next]);
    expect(bridge.hostViews()[0]?.status.state).toBe("reconnecting");
    await until(
      () => b.after.length >= 2 && !!current()?.synchronized && current()?.feedEpoch === 1
    );
    expect(b.after.sort(([x], [y]) => x.localeCompare(y))).toEqual([
      ["subscribeHost", 6],
      ["subscribeSession", 6],
    ]);
    await b.renameSession(7);
    await until(() => updated(7));
    expect(a.after).toHaveLength(2);
    expect(b.host.handshakes).toHaveLength(1);
  } finally {
    release();
    await bridge.close();
    await a.host.close();
    await b.host.close();
  }
});
