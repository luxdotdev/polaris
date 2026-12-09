import { expect, test } from "bun:test";
import { orderedOutput, type WriteFd } from "./orderedOutput.ts";

const errno = (code: string) => Object.assign(new Error(code), { code });

/** A socket that refuses some writes and accepts at most `chunk` bytes per write. */
const flakySocket = (refusals: ReadonlyArray<string>, chunk: number) => {
  const received: Array<number> = [];
  let calls = 0;

  const write: WriteFd = (bytes, offset) => {
    const refusal = refusals[calls++];

    if (refusal !== undefined && refusal !== "") throw errno(refusal);
    const end = Math.min(bytes.length, offset + chunk);
    received.push(...bytes.subarray(offset, end));

    return end - offset;
  };

  return { write, text: () => Buffer.from(received).toString() };
};

test("ENOBUFS and EAGAIN from a full socket are retried; lines arrive whole and in order", async () => {
  const socket = flakySocket(["ENOBUFS", "", "EAGAIN", "", "ENOBUFS", "ENOBUFS"], 7);
  const output = orderedOutput(socket.write, () => Promise.resolve());
  const lines = Array.from({ length: 50 }, (_, i) => `{"method":"session/update","n":${i}}\n`);

  for (const line of lines) output.send(line);
  await output.flushed();

  expect(socket.text()).toBe(lines.join(""));
});

test("any other write error still fails the agent", async () => {
  const socket = flakySocket(["EPIPE"], 64);
  const output = orderedOutput(socket.write, () => Promise.resolve());

  output.send("lost\n");

  const failure = await output.flushed().then(
    () => null,
    (error: Error) => error
  );

  expect(failure).toMatchObject({ code: "EPIPE" });
});
