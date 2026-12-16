import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { createLatest } from "./latest.ts";

const deferred = <A>() => {
  let resolve: (value: A) => void = () => undefined;
  let reject: (cause: unknown) => void = () => undefined;

  const promise = new Promise<A>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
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

  test("a superseded or cancelled run's rejection answers None; a current one's rejects", async () => {
    const latest = createLatest<string>();
    const old = deferred<string>();
    const closed = deferred<string>();
    const current = deferred<string>();
    const superseded = latest.run("review:1", () => old.promise);
    const live = latest.run("review:1", () => current.promise);
    const cancelled = latest.run("review:2", () => closed.promise);

    latest.cancel("review:2");
    old.reject(new Error("head moved"));
    closed.reject(new Error("review closed"));
    current.reject(new Error("refused"));

    const failure = await live.then(
      () => "answered",
      (cause: unknown) => String(cause)
    );

    expect([await superseded, await cancelled, failure]).toEqual([
      Option.none(),
      Option.none(),
      "Error: refused",
    ]);
  });

  test("clear cancels every slot", async () => {
    const latest = createLatest<string>();
    const a = deferred<string>();
    const b = deferred<string>();
    const runs = [latest.run("review:1", () => a.promise), latest.run("review:2", () => b.promise)];

    latest.clear();
    a.resolve("late");
    b.resolve("late");

    expect(await Promise.all(runs)).toEqual([Option.none(), Option.none()]);
  });
});
