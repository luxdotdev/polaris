import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import { LinkedDeviceId, NotGranted } from "@polaris/protocol";
import { Effect } from "effect";
import { browserUnlinkOf, PushAction } from "../push/answer.ts";
import { answerHost, sendAnswer } from "../push/deliver.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { browserUnlinks, unlinkKey } from "./unlink.ts";

test("a browser response reaches devices.unlink and the Devices row sees its refusal and retry", async () => {
  const polaris = { kind: "web-app-access", hostId: "mac", sessionId: "", deviceId: "safari" };

  const target = browserUnlinkOf({
    actionIdentifier: PushAction.unlink,
    category: polaris.kind,
    body: "Safari signed in",
    userInfo: [{ polaris }],
  });

  if (target === null) throw new Error("Missing action");
  const linked = new Set(["safari", "firefox"]);
  let refuse = true;

  // SAFETY: the browser action uses only devices.unlink and discards its success payload.
  const unlink = (({ id }: { id: LinkedDeviceId }) =>
    refuse
      ? Effect.fail(new NotGranted({ what: "devices.unlink", needed: null }))
      : Effect.sync(() => {
          linked.delete(id);
        })) as DaemonClient["devices.unlink"];

  // SAFETY: unlink is the only RPC used by this action.
  const client = { "devices.unlink": unlink } as DaemonClient;

  // SAFETY: this connection is already live; answerHost needs no subscription or other live fields.
  const host = {
    hostId: "mac",
    route: "relay",
    teammate: null,
    live: () => ({}),
    run: <A, E>(operation: (c: DaemonClient) => Effect.Effect<A, E>) =>
      Effect.runPromise(operation(client)),
  } as HostConnection;

  const row = () => browserUnlinks.get(unlinkKey("mac", LinkedDeviceId.make("safari"))).value;

  try {
    expect(await sendAnswer([answerHost(host)], target)).toBe("failed");
    expect(row()).toBe("failed");
    refuse = false;
    expect(await sendAnswer([answerHost({ ...host, route: "dev-bridge" })], target)).toBe("failed");
    expect(
      await sendAnswer(
        [
          answerHost({
            ...host,
            teammate: { ownerName: "Lee", personId: "p", role: "contributor" },
          }),
        ],
        target
      )
    ).toBe("failed");
    expect(linked.has("safari")).toBe(true);
    expect(await sendAnswer([answerHost(host)], target)).toBe("sent");
    expect([...linked]).toEqual(["firefox"]);
    expect(row()).toBe("done");
  } finally {
    browserUnlinks.clear();
  }
});
