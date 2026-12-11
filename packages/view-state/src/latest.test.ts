import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { createLatest } from "./latest.ts";

const deferred = <A>() => {
  let resolve: (value: A) => void = () => undefined;

  const promise = new Promise<A>((r) => {
    resolve = r;
  });

  return { promise, resolve };
};

describe("latest wins (09-7)", () => {
  test("an older run answering last is dropped; the newer one stands", async () => {
    const latest = createLatest<string>();
    const a = deferred<string>();
    const b = deferred<string>();
    const first = latest.run("review:1", () => a.promise);
    const second = latest.run("review:1", () => b.promise);

    b.resolve("summary for head B");
    a.resolve("summary for head A");

    expect([await first, await second]).toEqual([Option.none(), Option.some("summary for head B")]);
  });

  test("an answer after the slot was cancelled (the Review closed) is dropped", async () => {
    const latest = createLatest<string>();
    const a = deferred<string>();
    const run = latest.run("review:1", () => a.promise);

    latest.cancel("review:1");
    a.resolve("late");

    expect(await run).toEqual(Option.none());
  });

  test("slots are independent: a run on one never drops another's answer", async () => {
    const latest = createLatest<string>();
    const one = latest.begin("review:1");

    latest.begin("review:2");

    expect(latest.isCurrent(one)).toBe(true);
  });
});
