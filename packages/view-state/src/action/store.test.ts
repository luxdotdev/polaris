import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { type ActionStore, createActionStore, type Outcome } from "./store.ts";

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

const answered = async (store: ActionStore<string, string>, key: string, outcome: Answer) => {
  const reply = deferred();
  const run = store.run(key, () => reply.promise);

  reply.resolve(outcome);

  return run;
};

describe("the keyed action store (08-1)", () => {
  test("keys lists the records with a state of their own, in the order they first had one", async () => {
    const store = newStore();

    await answered(store, "request:b", { ok: true, value: "200" });
    await answered(store, "request:a", { ok: false, error: "500" });
    store.forget("request:b");

    expect(store.keys()).toEqual(["request:a"]);
  });

  test("a task that throws before it returns a promise fails, and never stays pending", async () => {
    const store = newStore();

    const run = await store.run("request:a", () => {
      throw new Error("no client");
    });

    expect([run, store.get("request:a").value]).toEqual([
      Option.some({ ok: false, error: "defect: Error: no client" }),
      "failed",
    ]);
  });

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

  test("a view that unmounts mid-send and mounts again shows the store, not its own copy", async () => {
    const store = newStore();
    const reply = deferred();
    const shown: Array<string> = [];
    const stopFirst = store.subscribe(() => shown.push(`first:${store.get("request:a").value}`));
    const run = store.run("request:a", () => reply.promise);

    stopFirst();
    const remounted = String(store.get("request:a").value);
    const stopSecond = store.subscribe(() => shown.push(`second:${store.get("request:a").value}`));

    reply.resolve({ ok: false, error: "timeout" });
    await run;
    stopSecond();
    store.reset("request:a");

    expect([remounted, shown, store.get("request:a").value]).toEqual([
      "pending",
      ["first:pending", "second:failed"],
      "idle",
    ]);
  });

  test("an answer lands on its own record, never on another", async () => {
    const store = newStore();

    await answered(store, "request:a", { ok: true, value: "200" });

    expect([store.get("request:a").value, store.get("request:b").value]).toEqual(["done", "idle"]);
  });

  test("a forgotten record's late answer is dropped, and its run answers None", async () => {
    const store = newStore();
    const old = deferred();
    const fresh = deferred();
    const first = store.run("request:a", () => old.promise);

    store.forget("request:a");
    const second = store.run("request:a", () => fresh.promise);

    old.resolve({ ok: true, value: "old" });
    const late = await first;

    expect([late, store.get("request:a").value]).toEqual([Option.none(), "pending"]);
    fresh.resolve({ ok: true, value: "new" });
    expect(await second).toEqual(Option.some({ ok: true, value: "new" }));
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

  test("a resend shows the last answer while sending and keeps it when the resend fails", async () => {
    const store = newStore();

    await answered(store, "request:a", { ok: true, value: "200" });
    const reply = deferred();
    const resend = store.run("request:a", () => reply.promise);
    const sending = store.get("request:a");

    reply.resolve({ ok: false, error: "timeout" });
    await resend;
    const failed = store.get("request:a");

    expect([sending.value, sending.context.value, sending.context.error]).toEqual([
      "pending",
      Option.some("200"),
      Option.none(),
    ]);
    expect([failed.value, failed.context.value, failed.context.error]).toEqual([
      "failed",
      Option.some("200"),
      Option.some("timeout"),
    ]);
  });

  test("closing a session forgets its records and no other's; clear forgets all", async () => {
    const store = newStore();
    const pending = deferred();
    const keys = ["s1/req:a", "s1/req:b", "s2/req:a"];

    for (const key of keys.slice(1)) await answered(store, key, { ok: true, value: key });
    const run = store.run("s1/req:a", () => pending.promise);

    store.forgetWhere((key) => key.startsWith("s1/"));
    pending.resolve({ ok: true, value: "late" });

    expect([await run, ...keys.map((key) => store.get(key).value)]).toEqual([
      Option.none(),
      "idle",
      "idle",
      "done",
    ]);
    store.clear();
    expect(store.get("s2/req:a").value).toBe("idle");
  });

  test("reset dismisses a settled action and never a pending one", async () => {
    const store = newStore();
    const reply = deferred();
    const run = store.run("request:a", () => reply.promise);
    const whilePending = store.reset("request:a");

    reply.resolve({ ok: false, error: "timeout" });
    await run;

    expect([whilePending, store.reset("request:a"), store.get("request:a").value]).toEqual([
      false,
      true,
      "idle",
    ]);
  });

  test("a caller cannot submit around run(), so attempts never collide", () => {
    const store = newStore();

    // @ts-expect-error: submit goes only through run(), which numbers attempts.
    expect(store.send).toBeUndefined();
  });
  test("a Request saved mid-send keeps its send: the reply lands on the new key", async () => {
    const store = newStore();
    const reply = deferred();
    const run = store.run("draft:1", () => reply.promise);

    store.rekey("draft:1", "saved:checkout");
    const movedWhilePending = store.get("saved:checkout").value;

    reply.resolve({ ok: true, value: "200" });

    expect([
      movedWhilePending,
      await run,
      store.get("saved:checkout").value,
      Option.getOrNull(store.get("saved:checkout").context.value),
      store.get("draft:1").value,
    ]).toEqual(["pending", Option.some({ ok: true, value: "200" }), "done", "200", "idle"]);
  });

  test("a listener that rekeys as the submit is heard still gets the reply on the new key", async () => {
    const store = newStore();
    const reply = deferred();
    let moved = false;

    store.subscribe(() => {
      if (moved || store.get("draft:1").value !== "pending") return;
      moved = true;
      store.rekey("draft:1", "saved:checkout");
    });
    const run = store.run("draft:1", () => reply.promise);

    reply.resolve({ ok: true, value: "200" });

    expect([await run, store.get("saved:checkout").value, store.get("draft:1").value]).toEqual([
      Option.some({ ok: true, value: "200" }),
      "done",
      "idle",
    ]);
  });

  test("a rekey onto a key with its own send in flight drops that send's reply", async () => {
    const store = newStore();
    const own = deferred();
    const moved = deferred();
    const ownRun = store.run("saved:checkout", () => own.promise);
    const movedRun = store.run("draft:1", () => moved.promise);

    store.rekey("draft:1", "saved:checkout");
    own.resolve({ ok: true, value: "stale" });
    const ownAnswer = await ownRun;
    const whileMovedPending = store.get("saved:checkout").value;

    moved.resolve({ ok: false, error: "timeout" });

    expect([
      ownAnswer,
      whileMovedPending,
      await movedRun,
      store.get("saved:checkout").value,
    ]).toEqual([Option.none(), "pending", Option.some({ ok: false, error: "timeout" }), "failed"]);
  });

  test("forgetSettled drops answered and failed records, never one still sending", async () => {
    const store = newStore();
    const pending = deferred();

    await answered(store, "s1/a", { ok: true, value: "200" });
    await answered(store, "s1/b", { ok: false, error: "timeout" });
    await answered(store, "s2/a", { ok: true, value: "200" });
    const run = store.run("s1/c", () => pending.promise);

    store.forgetSettled((key) => key.startsWith("s1/"));
    const after = ["s1/a", "s1/b", "s1/c", "s2/a"].map((key) => store.get(key).value);

    pending.resolve({ ok: true, value: "201" });

    expect([after, await run]).toEqual([
      ["idle", "idle", "pending", "done"],
      Option.some({ ok: true, value: "201" }),
    ]);
  });
});
