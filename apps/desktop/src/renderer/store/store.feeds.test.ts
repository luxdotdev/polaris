import "../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { SessionStreamItem } from "@polaris/protocol";
import { polaris, standInBridge } from "../features/bridge.ts";
import { installFakeBridge } from "../test/bridge.testing.ts";
import { seq, session, sessionId } from "./fixtures.testing.ts";
import { type AppStore, connect, sessionKey } from "./store.ts";

afterEach(() => standInBridge(null));

const key = sessionKey("local", sessionId);

/** Waits for the frame queue to fold the session into what `ready` expects. */
const until = async (store: AppStore, ready: (synchronized: boolean | undefined) => boolean) => {
  for (let tries = 0; tries < 50 && !ready(store.getState().sessions[key]?.synchronized); tries++)
    await Bun.sleep(10);
};

test("closing and reopening a session's feed drops what made it current until it catches up", async () => {
  const bridge = installFakeBridge();

  bridge.answerOk("cache.get", []);
  const { store, openSession } = connect(polaris());

  const push = (items: ReadonlyArray<SessionStreamItem>) =>
    bridge.feeds("session").at(-1)?.listener.items(items);

  const close = openSession("local", sessionId);

  push([
    SessionStreamItem.cases.Snapshot.make({
      sequence: seq(1),
      session,
      turns: [],
      pendingApprovals: [],
    }),
    SessionStreamItem.cases.Synchronized.make({ sequence: seq(1) }),
  ]);
  await until(store, (synchronized) => synchronized === true);

  expect(store.getState().sessions[key]?.synchronized).toBe(true);
  close();
  openSession("local", sessionId);
  await until(store, (synchronized) => synchronized === false);

  expect(store.getState().sessions[key]?.synchronized).toBe(false);
  expect(store.getState().sessions[key]?.session?.id).toBe(sessionId);
  push([SessionStreamItem.cases.Synchronized.make({ sequence: seq(1) })]);
  await until(store, (synchronized) => synchronized === true);

  expect(store.getState().sessions[key]?.synchronized).toBe(true);
});
