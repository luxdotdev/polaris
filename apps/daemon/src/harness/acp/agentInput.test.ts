import { expect, test } from "bun:test";
import { agentInput } from "./agentInput.ts";

const errno = (code: string) => Object.assign(new Error(code), { code });

/** A stdin that refuses the writes listed (by call), as Bun's `FileSink.write` throws. */
const flakyStdin = (refusals: ReadonlyArray<string>) => {
  const received: Array<string> = [];
  let calls = 0;

  return {
    received,
    write: (line: string) => {
      const refusal = refusals[calls++];

      if (refusal !== undefined && refusal !== "") throw errno(refusal);
      received.push(line);
    },
  };
};

const settled = () => Bun.sleep(30);

test("ENOBUFS and EAGAIN are retried; later lines wait, so every line arrives once and in order", async () => {
  const stdin = flakyStdin(["", "ENOBUFS", "ENOBUFS", "", "EAGAIN"]);
  const failures: Array<unknown> = [];
  const input = agentInput({ write: stdin.write, onFailure: (e) => failures.push(e), retryMs: 1 });
  const lines = Array.from({ length: 6 }, (_, i) => `{"id":${i}}\n`);

  for (const line of lines) input.write(line);
  await settled();

  expect(stdin.received).toEqual(lines);
  expect(failures).toEqual([]);
});

test("any other write error is thrown to the writer", () => {
  const input = agentInput({ write: flakyStdin(["EPIPE"]).write, onFailure: () => {} });

  expect(() => input.write("lost\n")).toThrow("EPIPE");
});

test("a socket that stays starved past the deadline fails the agent, once", async () => {
  const stdin = flakyStdin(Array.from({ length: 1000 }, () => "ENOBUFS"));
  const failures: Array<unknown> = [];

  const input = agentInput({
    write: stdin.write,
    onFailure: (e) => failures.push(e),
    retryMs: 1,
    giveUpMs: 10,
  });

  input.write("first\n");
  input.write("second\n");
  await settled();

  expect(stdin.received).toEqual([]);
  expect(failures).toMatchObject([{ code: "ENOBUFS" }]);
});
