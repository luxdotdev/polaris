import { expect, jest, test } from "bun:test";
import { rejects } from "node:assert/strict";
import {
  LanguageDocumentNotification,
  LanguageRuntime,
  LanguageEffectiveSettings,
  LanguageError,
  type LanguageContextIdentity,
} from "@polaris/protocol";
import { admissionFixture, holdProcessStop } from "./processAdmission.testing.ts";

type Fixture = Awaited<ReturnType<typeof admissionFixture>>;

test("an unspawned cancellation with renewed demand preserves the draft without spending crash retries", async () => {
  const events: string[] = [];
  let cancel = true;

  const f = await admissionFixture({
    processLimit: 1,
    observeLifecycle: ({ event }) => events.push(event.type),
    beforeReserve: () => {
      if (!cancel) return;
      cancel = false;
      throw new LanguageError({
        reason: "stale-generation",
        message: "Demand changed before cancellation settled",
        retryable: false,
      });
    },
  });

  try {
    const initial = await f.acquire();
    await f.runtimeAfter(initial.context, "Ready", () =>
      f.open(initial.context, "renewed unsaved draft")
    );
    const current = await f.acquire();
    expect(current.context.generation).toBeGreaterThan(initial.context.generation);
    expect(current.ack.acceptedSequence).toBe(1);
    expect(current.ack.documents).toHaveLength(1);
    expect(events).not.toContain("crash");
    expect(f.spawnCount()).toBe(1);
    expect(f.broker.stats().processSlots).toBe(1);
  } finally {
    await f.broker.close();
  }
});

async function closed(f: Fixture, context: LanguageContextIdentity) {
  return f.broker.sync(context.clientId, {
    context,
    sequence: 2,
    notification: LanguageDocumentNotification.cases.Close.make({ uri: f.uri, version: 1 }),
  });
}

test("Host pressure evicts the oldest idle provider through Evict, then reopening evicts the next idle provider", async () => {
  const events: string[] = [];

  const f = await admissionFixture({
    processLimit: 2,
    observeLifecycle: ({ event }) => events.push(event.type),
  });

  try {
    const a = await f.acquire("a", "fake-a");
    const b = await f.acquire("b", "fake-b");
    await f.openReady(a.context);
    await f.openReady(b.context);
    await closed(f, a.context);
    await closed(f, b.context);
    const c = await f.acquire("c", "fake-c");
    await f.openReady(c.context);
    const retired = await f.acquire("a", "fake-a");
    expect(retired.runtime).toMatchObject(
      LanguageRuntime.cases.Stopped.make({ reason: "process-budget" })
    );
    expect(retired.context.generation).toBeGreaterThan(a.context.generation);
    expect(retired.ack.acceptedSequence).toBe(2);
    expect(retired.ack.documents).toHaveLength(0);
    expect((await f.acquire("b", "fake-b")).runtime._tag).toBe("Ready");
    await f.runtimeAfter(retired.context, "Ready", () =>
      f.broker.sync("a", {
        context: retired.context,
        sequence: 3,
        notification: LanguageDocumentNotification.cases.Open.make({
          uri: f.uri,
          version: 2,
          text: "reopened",
          languageId: "typescript",
        }),
      })
    );
    expect((await f.acquire("b", "fake-b")).runtime).toMatchObject(
      LanguageRuntime.cases.Stopped.make({ reason: "process-budget" })
    );
    expect(events.filter((event) => event === "evict")).toHaveLength(2);
    expect(f.broker.stats().processSlots).toBe(2);
    expect(f.spawnCount()).toBe(4);
  } finally {
    await f.broker.close();
  }
});

test("an active independent configuration does not pin an idle context of the same provider", async () => {
  const f = await admissionFixture({ processLimit: 2 });

  try {
    const old = await f.acquire("old");
    await f.openReady(old.context);

    const peer = await f.acquire(
      "peer",
      "fake",
      LanguageEffectiveSettings.make({ ...f.settings, revision: 1 })
    );

    await f.openReady(peer.context);
    await closed(f, old.context);
    const next = await f.acquire("next", "fake-new");
    await f.openReady(next.context);
    expect((await f.acquire("old")).runtime).toMatchObject(
      LanguageRuntime.cases.Stopped.make({ reason: "process-budget" })
    );
    expect(f.broker.snapshot("peer", peer.context).runtime._tag).toBe("Ready");
  } finally {
    await f.broker.close();
  }
});

test("retirement timeout retains capacity and spends no crash retries", async () => {
  const stop = holdProcessStop();
  const retirementDeadlineMs = 150;
  const connectionCloseDeadlineMs = 300;

  const f = await admissionFixture({
    processLimit: 1,
    onStop: stop.stop,
    retirementDeadlineMs,
    connectionCloseDeadlineMs,
  });

  try {
    const old = await f.acquire("old");
    await f.openReady(old.context);
    const next = await f.acquire("next", "fake-new");

    const runtime = await f.runtimeAfter(next.context, "Failed", async () => {
      // Leave the event wait's hang guard on wall time.
      jest.useFakeTimers();
      await closed(f, old.context);
      await f.open(next.context);
      await stop.entered;
      jest.advanceTimersByTime(retirementDeadlineMs);
    });

    expect(runtime).toMatchObject({
      attempts: 0,
      retryAt: null,
      failure: { reason: "process-retiring" },
    });
    expect(f.broker.stats().processSlots).toBe(1);

    jest.advanceTimersByTime(connectionCloseDeadlineMs - retirementDeadlineMs);
    await rejects(f.broker.close(), { reason: "timeout" });
    expect(f.broker.stats().processSlots).toBe(1);
    await stop.release();
    expect(f.broker.stats().processSlots).toBe(0);
    await rejects(f.broker.close(), { reason: "timeout" });
  } finally {
    jest.useRealTimers();
    await stop.release();
    await f.broker.close().catch(() => {});
  }
});

test("active documents in any Client protect the provider; all-busy refusal spends no crash budget", async () => {
  const f = await admissionFixture({ processLimit: 2 });

  try {
    const a = await f.acquire("a", "fake-shared");
    const peer = await f.acquire("peer", "fake-shared");
    await f.openReady(a.context);
    await f.openReady(peer.context);
    await closed(f, a.context);
    const c = await f.acquire("c", "fake-new");
    const failed = await f.runtimeAfter(c.context, "Failed", () => f.open(c.context));
    expect(failed).toMatchObject({
      attempts: 0,
      retryAt: null,
      failure: { reason: "process-limit" },
    });
    expect(f.spawnCount()).toBe(2);
    expect(f.broker.stats().processSlots).toBe(2);
    f.broker.setProcessLimit(1);
    expect(f.broker.stats().processSlots).toBe(2);
    expect(f.broker.snapshot("peer", peer.context).runtime._tag).toBe("Ready");
  } finally {
    await f.broker.close();
  }
});

test("eviction retains capacity until raw teardown settles, and closing waiting demand cannot leak a reservation", async () => {
  const stop = holdProcessStop();
  const f = await admissionFixture({ processLimit: 1, onStop: stop.stop });

  try {
    const a = await f.acquire("a", "fake-old");
    await f.openReady(a.context);
    await closed(f, a.context);
    const c = await f.acquire("c", "fake-new");
    await f.open(c.context);
    await stop.entered;
    expect(f.broker.stats()).toMatchObject({ processes: 0, processSlots: 1 });
    expect(f.spawnCount()).toBe(1);
    await closed(f, c.context);
    await stop.release();
    expect(f.broker.stats().processSlots).toBe(0);
    const fresh = await f.acquire("fresh", "fake-fresh");
    await f.openReady(fresh.context);
    expect(f.spawnCount()).toBe(2);
    expect((await f.acquire("c", "fake-new")).runtime).toMatchObject(
      LanguageRuntime.cases.Stopped.make({ reason: "no-demand" })
    );
  } finally {
    await stop.release();
    await f.broker.close();
  }
});
