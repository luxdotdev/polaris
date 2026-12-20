import { expect, test } from "bun:test";
import { browser, relayFixture } from "./link.testing.ts";

test("ready reconciles a feed delivered after auth without waiting for a changed poll", async () => {
  const relay = relayFixture();

  try {
    relay.challenge();
    relay.feed(true);
    expect(relay.frames()).toEqual([{ t: "auth", peers: [] }]);
    // All later polls return 304, so there is no second peersChanged notification.
    relay.ready();
    expect(relay.frames()).toEqual([
      { t: "auth", peers: [] },
      { t: "peers", peers: [browser] },
    ]);
    await relay.reconnect();
    relay.challenge();
    relay.feed(false);
    relay.feed(true);
    relay.feed(false);
    relay.ready();
    expect(relay.frames()).toEqual([
      { t: "auth", peers: [browser] },
      { t: "peers", peers: [] },
    ]);
    await relay.reconnect();
    relay.feed(true);
    relay.challenge();
    relay.ready();
    expect(relay.frames()).toEqual([{ t: "auth", peers: [browser] }]);
  } finally {
    relay.stop();
  }
});
