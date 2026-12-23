import { expect, test } from "bun:test";
import { Predicate } from "effect";
import type {
  LanguageContextIdentity,
  LanguageServerLogEvent,
  LanguageServerLogLine,
} from "@polaris/protocol";
import { ServerLogs } from "./logs.ts";
import { providerReady, runtimeTest, settlementFixture as fixture } from "./cleanup.testing.ts";

test("log ring bounds line count, UTF-8 bytes and individual lines", async () => {
  const f = await fixture();

  try {
    const { context } = await f.acquire();

    const logs = new ServerLogs(context);

    for (let i = 0; i < 2100; i++) logs.append("logMessage", "info", String(i));

    expect(logs.stats().lines).toBe(2000);

    const backlog = await logs.watch().next();

    if (backlog.done || !Predicate.isTagged(backlog.value, "Snapshot"))
      throw new Error("No backlog");

    expect(backlog.value.lines[0]?.text).toBe("100");
    logs.close();

    expect(logs.stats()).toEqual({ lines: 0, bytes: 0, subscribers: 0 });

    const bytes = new ServerLogs(context);

    for (let i = 0; i < 1000; i++) bytes.append("stderr", "warning", "🙂".repeat(10000));

    expect(bytes.stats().bytes).toBeLessThanOrEqual(512 * 1024);

    expect(bytes.stats().lines).toBeLessThanOrEqual(64);
    expect(bytes.stats().lines).toBeGreaterThan(0);

    const snapshot = await bytes.watch().next();

    if (snapshot.done || !Predicate.isTagged(snapshot.value, "Snapshot"))
      throw new Error("No backlog");

    expect(snapshot.value.lines.every((line) => Buffer.byteLength(line.text) <= 8192)).toBe(true);
    bytes.close();
  } finally {
    await f.dispose();
  }
});

test("log backlog and live delivery are atomic; slow subscribers and cancellation release slots", async () => {
  const f = await fixture();

  try {
    const { context } = await f.acquire();

    const logs = new ServerLogs(context);
    logs.append("logMessage", "info", "backlog");

    const feed = logs.watch();
    logs.append("showMessage", "error", "live");

    expect((await feed.next()).value).toMatchObject({
      lines: [{ text: "backlog" }],
    });

    expect((await feed.next()).value).toMatchObject({
      line: { text: "live", sequence: 2 },
    });

    const waiting = feed.next();

    await feed.return?.();

    expect((await waiting).done).toBe(true);

    expect(logs.stats().subscribers).toBe(0);

    const controller = new AbortController();

    const abortable = logs.watch(controller.signal);

    await abortable.next();

    const pending = abortable.next();
    controller.abort();

    expect((await pending).done).toBe(true);

    expect(logs.stats().subscribers).toBe(0);

    const slow = logs.watch();

    for (let i = 0; i < 256; i++) logs.append("logMessage", "info", "overflow");

    await Promise.resolve(expect(slow.next()).rejects.toMatchObject({ reason: "queue-full" }));

    expect(logs.stats().subscribers).toBe(0);

    for (let i = 0; i < 16; i++) logs.watch();

    expect(() => logs.watch()).toThrow();
    logs.close();
  } finally {
    await f.dispose();
  }
});

async function fixtureLogBatch(
  feed: AsyncIterableIterator<LanguageServerLogEvent>,
  context: LanguageContextIdentity
) {
  const expected = new Map<string, LanguageServerLogLine["source"]>([
    ["private fixture log", "logMessage"],
    ["private fixture show", "showMessage"],
    ["private fixture stderr", "stderr"],
  ]);

  const sequences: number[] = [];

  while (expected.size > 0) {
    const event = await feed.next();

    if (event.done) throw new Error(`Missing provider logs: ${[...expected.keys()].join(", ")}`);

    expect(event.value.context).toEqual(context);

    for (const line of Predicate.isTagged(event.value, "Snapshot")
      ? event.value.lines
      : [event.value.line]) {
      const source = expected.get(line.text);

      if (source === undefined) throw new Error(`Unexpected provider log: ${line.text}`);
      expect(line.source).toBe(source);
      expected.delete(line.text);
      sequences.push(line.sequence);
    }
  }

  return sequences;
}

runtimeTest(
  "broker logs are private to Client/checkout and close on restart or disconnect",
  async () => {
    const f = await fixture("logs");

    try {
      const { context } = await f.acquire();

      expect(() => f.broker.watchLog("one", context)).toThrow();

      await f.open("one", context);

      await providerReady(f, "one", context);

      const originalSignal = AbortSignal.timeout(10_000);
      const source = f.broker.watchLog("one", context, originalSignal);
      expect(await fixtureLogBatch(source, context)).toEqual([1, 2, 3]);

      expect(() => f.broker.watchLog("two", context)).toThrow();

      expect(() => f.broker.watchLog("one", { ...context, checkout: f.worktree })).toThrow();

      const publicFeed = f.broker.watch("one", context)[Symbol.asyncIterator]();

      const initial = await publicFeed.next();

      expect(JSON.stringify(initial.value)).not.toContain("private fixture");

      await publicFeed.return?.();

      const waiting = source.next();
      const restarted = await f.broker.restart("one", context);

      expect((await waiting).done).toBe(true);
      originalSignal.throwIfAborted();
      expect(() => f.broker.watchLog("one", context)).toThrow();

      await providerReady(f, "one", restarted.context);
      const replacementSignal = AbortSignal.timeout(10_000);
      const next = f.broker.watchLog("one", restarted.context, replacementSignal);
      expect(await fixtureLogBatch(next, restarted.context)).toEqual([1, 2, 3]);

      const disconnecting = next.next();
      await f.broker.disconnectAndWait("one");
      expect((await disconnecting).done).toBe(true);
      replacementSignal.throwIfAborted();
    } finally {
      await f.dispose();
    }
  }
);
