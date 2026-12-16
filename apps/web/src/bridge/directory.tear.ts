import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import type { HostStreamItem, SessionStreamItem } from "@polaris/protocol";
import { Predicate } from "effect";
import { sessionId } from "../../../desktop/src/renderer/store/fixtures.testing.ts";
import { createFakeCredentials } from "../fakeCredentials.ts";
import { endpoint } from "./directory.testing.ts";
import { createHostSource, createRelayBridge } from "./index.ts";

type Action = "rename" | "rotate" | "supersede" | "publish";

const sink = () => {
  let syncs = 0;
  const events: number[] = [];

  return {
    items: (items: readonly (HostStreamItem | SessionStreamItem)[]) => {
      for (const item of items) {
        if (Predicate.isTagged(item, "Synchronized")) syncs++;

        if (Predicate.isTagged(item, "Event")) events.push(item.envelope.sequence);
      }
    },
    observe: () => ({ syncs, events: [...events] }),
  };
};

const make = async () => {
  const relay = endpoint();
  let descriptor = await relay.host.descriptor();
  const hosts = createHostSource([descriptor]);
  const hostKey = descriptor.key;

  const bridge = createRelayBridge({
    credentials: { ...createFakeCredentials(), createSocket: () => relay.host },
    hosts,
    storage: null,
  });

  const directory = sink();
  const session = sink();
  const releaseHost = bridge.subscribe("host", { hostKey }, directory);

  const releaseSession = bridge.subscribe(
    "session",
    { hostKey, sessionId, turnLimit: 20 },
    session
  );

  let epochs = 1;
  const published: number[] = [];

  const observe = () => ({
    epochs,
    handshakes: relay.host.handshakes.length,
    subscriptions: relay.after.length,
    published: [...published],
    directory: directory.observe(),
    session: session.observe(),
    labelMatches: bridge.hostViews()[0]?.label === descriptor.label,
  });

  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const { directory, session } = observe();

      if (
        [directory, session].every(
          (feed) => feed.syncs >= epochs && feed.events.length >= published.length
        )
      )
        break;
    }
  };

  await settle();

  const act = async (action: Action) => {
    if (action === "publish") {
      const n = published.length + 6;
      published.push(n);
      await relay.renameSession(n);
      await relay.renameSession(n);
    } else {
      if (action === "rename") descriptor = { ...descriptor, label: `${descriptor.label}!` };
      else {
        epochs++;

        if (action === "supersede")
          hosts.setHosts([{ ...descriptor, relayUrl: "wss://obsolete.test" }]);
        descriptor = { ...descriptor, relayUrl: `wss://relay-${epochs}.test` };
      }

      hosts.setHosts([descriptor]);
    }

    await settle();

    return observe();
  };

  return {
    act,
    observe,
    close: async () => {
      releaseHost();
      releaseSession();
      await bridge.close();
      await relay.host.close();
    },
  };
};

type App = Awaited<ReturnType<typeof make>>;

type Snap = ReturnType<App["observe"]>;

const client = host<App, Action, Snap, Snap>({
  open: make,
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close(),
});

export default test<Action, undefined, { client: typeof client }>({
  id: "web-app-held-feeds",
  maxSteps: 6,
  hosts: { client },
  choices: (): Choice<Action>[] => [
    choice<Action>("rename", 2),
    choice<Action>("rotate", 1),
    choice<Action>("supersede", 1),
    choice<Action>("publish", 3),
  ],
  act(w, a) {
    w.hosts.client.send(a);
  },
  check(w) {
    const s = w.snapshots.client;
    assert(s.labelMatches, "latest-label", "Host retained an obsolete name");
    assert(
      s.handshakes === s.epochs,
      "one-dial-per-transport",
      `Expected ${s.epochs} handshakes, got ${s.handshakes}`
    );
    assert(
      s.subscriptions === 2 * s.epochs,
      "one-pair-per-transport",
      `Got ${s.subscriptions} subscriptions in ${s.epochs} epochs`
    );

    for (const feed of [s.directory, s.session]) {
      assert(
        feed.syncs === s.epochs,
        "resynchronized",
        `Only ${feed.syncs} synchronizations in ${s.epochs} epochs`
      );
      assert(
        feed.events.join() === s.published.join(),
        "exactly-once",
        `Got ${feed.events.join()} for ${s.published.join()}`
      );
    }
  },
});
