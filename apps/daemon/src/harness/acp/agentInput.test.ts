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

const settled = () => Bun.sleep(30);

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
    const stdin = scriptedStdin(["ok", enobufs, enobufs, "ok", eagain]);
    const failures: Array<unknown> = [];
    const input = agentInput({ send: stdin.send, onFailure: (e) => failures.push(e), retryMs: 1 });

    for (const line of lines) input.write(line);
    await settled();

    expect(stdin.received).toEqual(lines);
    expect(failures).toEqual([]);
  }
);

test("no line is sent while an earlier one is still flushing, so none is torn", async () => {
  const tail = Promise.withResolvers<number>();
  const stdin = scriptedStdin([{ later: tail }]);
  const input = agentInput({ send: stdin.send, onFailure: () => {} });

  for (const line of lines) input.write(line);
  await settled();
  expect(stdin.calls).toEqual(lines.slice(0, 1));

  tail.resolve(lines[0]?.length ?? 0);
  await settled();
  expect(stdin.received).toEqual(lines);
});

test("a flush that fails after part of the line may have gone fails the agent, without a retry", async () => {
  const tail = Promise.withResolvers<number>();
  const stdin = scriptedStdin([{ later: tail }]);
  const failures: Array<unknown> = [];
  const input = agentInput({ send: stdin.send, onFailure: (e) => failures.push(e), retryMs: 1 });

  input.write("partly sent\n");
  input.write("queued\n");
  tail.reject(errno("ENOBUFS"));
  await settled();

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
    const stdin = scriptedStdin(Array.from({ length: 1000 }, () => refusal));
    const failures: Array<unknown> = [];

    const input = agentInput({
      send: stdin.send,
      onFailure: (e) => failures.push(e),
      retryMs: 1,
      giveUpMs: 10,
    });

    input.write("first\n");
    input.write("second\n");
    await settled();

    expect(stdin.received).toEqual([]);
    expect(failures).toMatchObject([{ code: "ENOBUFS" }]);
  }
);

test("close drops the backlog and the retry timer: no later send or onFailure", async () => {
  const stdin = scriptedStdin(Array.from({ length: 1000 }, () => ({ throws: "ENOBUFS" })));
  const failures: Array<unknown> = [];

  const input = agentInput({
    send: stdin.send,
    onFailure: (e) => failures.push(e),
    retryMs: 1,
    giveUpMs: 20,
  });

  input.write("first\n");
  input.write("second\n");
  input.close();
  const sends = stdin.calls.length;
  await settled();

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
  await settled();

  expect(failures).toEqual([]);
});
