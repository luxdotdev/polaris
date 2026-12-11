import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { createActionStore, type Outcome } from "./store.ts";

type Answer = Outcome<string, string>;

const deferred = () => {
  let resolve: (value: Answer) => void = () => undefined;
  let reject: (cause: unknown) => void = () => undefined;

  const promise = new Promise<Answer>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
};

const newStore = () =>
  createActionStore<string, string>({ defect: (cause) => `defect: ${String(cause)}` });

describe("the keyed action store (08-1)", () => {
  test("⌘↵ twice while sending runs the task once", async () => {
    const store = newStore();
    const reply = deferred();
    let calls = 0;

    const task = () => {
      calls++;

      return reply.promise;
    };

    const first = store.run("request:a", task);
    const second = store.run("request:a", task);

    reply.resolve({ ok: true, value: "200" });

    expect([calls, await second, (await first, store.get("request:a").value)]).toEqual([
      1,
      Option.none(),
      "done",
    ]);
  });

  test("pending survives the view going away: the store, not a component, holds it", async () => {
    const store = newStore();
    const reply = deferred();
    const run = store.run("request:a", () => reply.promise);
    const remounted = store.get("request:a");

    reply.resolve({ ok: false, error: "timeout" });
    await run;

    expect([remounted.value, store.get("request:a").context.error]).toEqual([
      "pending",
      Option.some("timeout"),
    ]);
  });

  test("an answer lands on its own record, never on another", async () => {
    const store = newStore();
    const reply = deferred();
    const run = store.run("request:a", () => reply.promise);

    reply.resolve({ ok: true, value: "200" });
    await run;

    expect([store.get("request:a").value, store.get("request:b").value]).toEqual(["done", "idle"]);
  });

  test("a forgotten record's late answer is dropped, even after a new attempt starts", async () => {
    const store = newStore();
    const old = deferred();
    const fresh = deferred();
    const first = store.run("request:a", () => old.promise);

    store.forget("request:a");
    const second = store.run("request:a", () => fresh.promise);

    old.resolve({ ok: true, value: "old" });
    await first;

    expect(store.get("request:a").value).toBe("pending");
    fresh.resolve({ ok: true, value: "new" });
    await second;
    expect(store.get("request:a").context.value).toEqual(Option.some("new"));
  });

  test("a task that throws fails the action instead of leaving it pending", async () => {
    const store = newStore();
    const reply = deferred();
    const run = store.run("request:a", () => reply.promise);

    reply.reject("socket closed");
    await run;

    expect(store.get("request:a").context.error).toEqual(Option.some("defect: socket closed"));
  });

  test("subscribers hear each change", async () => {
    const store = newStore();
    const seen: Array<string> = [];
    const stop = store.subscribe(() => seen.push(String(store.get("request:a").value)));
    const reply = deferred();
    const run = store.run("request:a", () => reply.promise);

    reply.resolve({ ok: true, value: "200" });
    await run;
    store.send("request:a", { type: "reset" });
    stop();
    store.send("request:a", { type: "submit", attempt: 99 });

    expect(seen).toEqual(["pending", "done", "idle"]);
  });
});
