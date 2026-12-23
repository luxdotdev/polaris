import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { ClientSettlement } from "./clientSettlement.ts";
import { providerReady, runtimeTest, settlementFixture as fixture } from "./cleanup.testing.ts";

function held() {
  let release = () => {};

  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, release };
}

test("Client drain waits its late owned teardown and never another Client", async () => {
  const owner = new ClientSettlement();
  const before = held();
  const own = held();
  const other = held();
  owner.track("other", other.promise);

  try {
    const waiting = owner.wait("one", [before.promise], 10);
    owner.track("one", own.promise);
    before.release();
    await assert.rejects(waiting, { reason: "timeout" });
    own.release();
    await owner.wait("one", []);
  } finally {
    before.release();
    own.release();
    other.release();
  }
});

test("owned stop rejection and elapsed deadline are never successful settlement", async () => {
  const owner = new ClientSettlement();
  const failure = new Error("Owned stop rejected");

  owner.track("failed", Promise.reject(failure), true);

  const rejection = await owner.wait("failed", []).catch((cause: unknown) => cause);

  expect(rejection).toBe(failure);

  const pending = held();

  owner.track("pending", pending.promise);

  try {
    await assert.rejects(owner.wait("pending", [], 10), { reason: "timeout" });
  } finally {
    pending.release();
  }

  await owner.wait("pending", []);
});

runtimeTest(
  "scoped disconnect retires immediately but waits owned process stop, keeping other context",
  async () => {
    const stopped = held();
    const childStopped = Promise.withResolvers<"child-stopped">();

    const f = await fixture("ordinary", 10, undefined, undefined, (port) => ({
      ...port,
      stop: async (graceful) => {
        await port.stop(graceful);
        childStopped.resolve("child-stopped");
        await stopped.promise;
      },
    }));

    try {
      const first = await f.acquire();
      const other = await f.acquire("other");

      await f.open("one", first.context);
      await providerReady(f, "one", first.context);

      const waiting = f.broker.disconnectAndWait("one");

      expect(() => f.broker.snapshot("one", first.context)).toThrow();
      expect(f.broker.snapshot("other", other.context).context).toEqual(other.context);
      expect(await Promise.race([waiting, childStopped.promise])).toBe("child-stopped");
      expect(f.broker.stats().processSlots).toBe(1);
      stopped.release();
      await waiting;
      expect(f.broker.stats().contexts).toBe(1);
      expect(f.broker.stats().processSlots).toBe(0);
    } finally {
      stopped.release();
      await f.dispose();
    }
  }
);

runtimeTest(
  "scoped disconnect awaits canceled discovery without allowing a late context",
  async () => {
    const discovery = held();
    const f = await fixture("ordinary", 10, undefined, discovery.promise);

    try {
      const acquisition = f.acquire().then(
        () => false,
        () => true
      );

      expect(f.broker.stats().acquiring).toBe(1);
      const waiting = f.broker.disconnectAndWait("one");
      const unrelated = f.broker.disconnectAndWait("unrelated").then(() => "unrelated");
      expect(await Promise.race([waiting, unrelated])).toBe("unrelated");
      discovery.release();
      await waiting;
      expect(await acquisition).toBe(true);
      expect(f.broker.stats().contexts).toBe(0);
      expect(f.broker.stats().acquiring).toBe(0);
    } finally {
      discovery.release();
      await f.dispose();
    }
  }
);
