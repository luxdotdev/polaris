import { afterEach, beforeEach, expect, test } from "bun:test";
import { agentInput } from "./agentInput.ts";

const errno = (code: string) => Object.assign(new Error(code), { code });

/** How one send call answers, as Bun's `FileSink` does. */
type Answer =
  | "ok"
  | { readonly throws: string }
  | { readonly rejects: string }
  | { readonly later: PromiseWithResolvers<number> };

/** A stdin that answers each send call (by call) from `answers`; past the end, it accepts. */
const scriptedStdin = (answers: ReadonlyArray<Answer>) => {
  const received: Array<string> = [];
  const calls: Array<string> = [];

  return {
    received,
    calls,
    send: (line: string) => {
      const answer = answers[calls.length] ?? "ok";
      calls.push(line);

      if (answer === "ok") return void received.push(line);

      if ("throws" in answer) throw errno(answer.throws);

      if ("rejects" in answer) return Promise.reject(errno(answer.rejects));

      return answer.later.promise.then((n) => {
        received.push(line);

        return n;
      });
    },
  };
};

/** Deterministic clock and timer queue so retries run without wall-clock sleeps. */
const fakeTimers = () => {
  let time = 1_000;
  const pending: Array<{ at: number; fn: () => void; cancelled: boolean }> = [];

  const schedule = (fn: () => void, ms: number) => {
    const entry = { at: time + ms, fn, cancelled: false };
    pending.push(entry);

    return () => {
      entry.cancelled = true;
    };
  };

  /** Runs every scheduled retry until none remain. */
  const drain = (maxSteps = 500) => {
    for (let i = 0; i < maxSteps; i++) {
      const next = pending.filter((entry) => !entry.cancelled).sort((a, b) => a.at - b.at)[0];

      if (next === undefined) return;
      next.cancelled = true;
      time = next.at;
      next.fn();
    }

    throw new Error("fakeTimers did not settle");
  };

  return {
    now: () => time,
    schedule,
    drain,
    pendingCount: () => pending.filter((entry) => !entry.cancelled).length,
  };
};

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

let unhandled = 0;

const onUnhandled = () => void unhandled++;

beforeEach(() => {
  unhandled = 0;
  process.on("unhandledRejection", onUnhandled);
});

afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  expect(unhandled).toBe(0);
});

const lines = Array.from({ length: 6 }, (_, i) => `{"id":${i}}\n`);

test.each([
  ["thrown", { throws: "ENOBUFS" }, { throws: "EAGAIN" }],
  ["rejected at once, as a 16 KiB line is", { rejects: "ENOBUFS" }, { rejects: "EAGAIN" }],
] as const)(
  "a refusal %s is retried; later lines wait, so every line arrives once and in order",
  async (_, enobufs, eagain) => {
    const timers = fakeTimers();
    const stdin = scriptedStdin(["ok", enobufs, enobufs, "ok", eagain]);
    const failures: Array<unknown> = [];

    const input = agentInput({
      send: stdin.send,
      onFailure: (e) => failures.push(e),
      retryMs: 5,
      now: timers.now,
      schedule: timers.schedule,
    });

    for (const line of lines) input.write(line);
    timers.drain();
    await flushMicrotasks();

    expect(stdin.received).toEqual(lines);
    expect(failures).toEqual([]);
  }
);

test("no line is sent while an earlier one is still flushing, so none is torn", async () => {
  const tail = Promise.withResolvers<number>();
  const stdin = scriptedStdin([{ later: tail }]);
  const input = agentInput({ send: stdin.send, onFailure: () => {} });

  for (const line of lines) input.write(line);
  await flushMicrotasks();
  expect(stdin.calls).toEqual(lines.slice(0, 1));

  tail.resolve(lines[0]?.length ?? 0);
  await tail.promise;
  await flushMicrotasks();
  expect(stdin.received).toEqual(lines);
});

test("a flush that fails after part of the line may have gone fails the agent, without a retry", async () => {
  const timers = fakeTimers();
  const tail = Promise.withResolvers<number>();
  const stdin = scriptedStdin([{ later: tail }]);
  const failures: Array<unknown> = [];

  const input = agentInput({
    send: stdin.send,
    onFailure: (e) => failures.push(e),
    retryMs: 5,
    now: timers.now,
    schedule: timers.schedule,
  });

  input.write("partly sent\n");
  input.write("queued\n");
  tail.reject(errno("ENOBUFS"));
  await flushMicrotasks();
  timers.drain();

  expect(stdin.calls).toEqual(["partly sent\n"]);
  expect(failures).toMatchObject([{ code: "ENOBUFS" }]);
});

test("any other error on a direct write is thrown to the writer", () => {
  for (const answer of [{ throws: "EPIPE" }, { rejects: "EPIPE" }]) {
    const input = agentInput({ send: scriptedStdin([answer]).send, onFailure: () => {} });

    expect(() => input.write("lost\n")).toThrow("EPIPE");
  }
});

test.each([
  ["thrown", { throws: "ENOBUFS" }],
  ["rejected", { rejects: "ENOBUFS" }],
] as const)(
  "a socket that stays starved past the deadline (%s) fails the agent, once",
  async (_, refusal) => {
    const timers = fakeTimers();
    const stdin = scriptedStdin(Array.from({ length: 1000 }, () => refusal));
    const failures: Array<unknown> = [];

    const input = agentInput({
      send: stdin.send,
      onFailure: (e) => failures.push(e),
      retryMs: 5,
      giveUpMs: 20,
      now: timers.now,
      schedule: timers.schedule,
    });

    input.write("first\n");
    input.write("second\n");
    timers.drain();
    await flushMicrotasks();

    expect(stdin.received).toEqual([]);
    expect(failures).toMatchObject([{ code: "ENOBUFS" }]);
  }
);

test("close drops the backlog and the retry timer: no later send or onFailure", async () => {
  const timers = fakeTimers();
  const stdin = scriptedStdin(Array.from({ length: 1000 }, () => ({ throws: "ENOBUFS" })));
  const failures: Array<unknown> = [];

  const input = agentInput({
    send: stdin.send,
    onFailure: (e) => failures.push(e),
    retryMs: 5,
    giveUpMs: 20,
    now: timers.now,
    schedule: timers.schedule,
  });

  input.write("first\n");
  input.write("second\n");
  expect(timers.pendingCount()).toBe(1);
  input.close();
  expect(timers.pendingCount()).toBe(0);
  const sends = stdin.calls.length;
  timers.drain();
  await flushMicrotasks();

  expect(stdin.calls.length).toBe(sends);
  expect(failures).toEqual([]);
  expect(() => input.write("late\n")).toThrow("closed");
});

test("a flush that fails after close is not reported", async () => {
  const tail = Promise.withResolvers<number>();
  const failures: Array<unknown> = [];

  const input = agentInput({
    send: scriptedStdin([{ later: tail }]).send,
    onFailure: (e) => failures.push(e),
  });

  input.write("in flight\n");
  input.close();
  tail.reject(errno("EPIPE"));
  await flushMicrotasks();

  expect(failures).toEqual([]);
});
