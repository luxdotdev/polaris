import { expect, test } from "bun:test";
import { Pacer } from "./pacer.ts";

test("a relay advertising 1 msg/s still lets the Daemon send", async () => {
  const pacer = new Pacer({ messagesPerSecond: 1, bytesPerSecond: 1_000 });
  const sent: Array<number> = [];
  const done = pacer.enqueue([new Uint8Array(10)], (message) => sent.push(message.byteLength));

  const outcome = await Promise.race([
    done.then(() => "sent"),
    Bun.sleep(500).then(() => "stalled"),
  ]);

  expect(outcome).toBe("sent");
  expect(sent).toEqual([10]);
});
