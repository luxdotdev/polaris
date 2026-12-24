import { expect, test } from "bun:test";
import { DaemonDefect } from "@polaris/client";
import { NotFound, Unsupported } from "@polaris/protocol";
import { Effect, Exit } from "effect";
import { type Close, clientError, fixture, lost } from "./terminalClose.testing.ts";

test("V-343: a terminal closed while its Host is away is closed on the Host when it reconnects", async () => {
  await using host = await fixture();

  expect(Exit.isSuccess(await host.close())).toBeTrue();
  expect(host.closed).toEqual([]);

  await host.connect();
  await host.closes(1);

  expect(host.closed).toEqual(["a:t1"]);
});

test("V-343: a close whose link is lost during the call is sent once the Host is back", async () => {
  await using host = await fixture();
  let attempts = 0;

  const failing: Close = (input) =>
    Effect.suspend(() => {
      attempts++;

      return lost(input);
    });

  // The lost session is still the published one when its call fails.
  await host.connect({ close: failing });
  expect(Exit.isSuccess(await host.close())).toBeTrue();
  await host.disconnect();
  // That one is lost during the call too.
  await host.connect({ close: failing });

  while (attempts < 2) await Bun.sleep(1);
  await host.disconnect();
  await host.connect();
  await host.closes(1);

  expect(host.closed).toEqual(["a:t1"]);
  expect(attempts).toBe(2);
});

test("V-343: a kept close follows its Host when changed settings replace the connection", async () => {
  await using host = await fixture();

  await host.connect();
  await host.disconnect();
  expect(Exit.isSuccess(await host.close())).toBeTrue();
  await host.replace();
  await host.replace();
  await host.connect();
  await host.closes(1);

  expect(host.closed).toEqual(["a:t1"]);
});

test("V-346: replacing a connected Host's connection twice still closes the terminal it ended", async () => {
  await using host = await fixture();

  await host.connect();
  expect(Exit.isSuccess(await host.open())).toBeTrue();
  await host.replace();
  await host.quiet();
  // The sign-in closes on the disconnect, when the new connection has seen no Host yet.
  expect(Exit.isSuccess(await host.close())).toBeTrue();
  await host.replace();
  await host.connect();
  await host.closes(1);

  expect(host.closed).toEqual(["a:t1"]);
});

test("V-343: a close made while the connection is being replaced is kept", async () => {
  await using host = await fixture();

  await host.connect();
  const replacing = await host.replaceSlowly();

  expect(Exit.isSuccess(await host.close())).toBeTrue();
  await replacing.finish();
  await host.connect();
  await host.closes(1);

  expect(host.closed).toEqual(["a:t1"]);
});

test("a kept close never reaches another Host under the same key", async () => {
  await using host = await fixture();

  await host.connect();
  await host.disconnect();
  await host.close();
  await host.remove();
  await host.replace();
  await host.connect({ hostId: "b" });
  await host.quiet();
  expect(host.closed).toEqual([]);

  await host.replace();
  await host.connect({ hostId: "a" });
  await host.closes(1);

  expect(host.closed).toEqual(["a:t1"]);
});

test("a terminal opened here is not closed on another Host that is connected under its key", async () => {
  await using host = await fixture();

  await host.connect();
  expect(Exit.isSuccess(await host.open())).toBeTrue();
  await host.replace();
  await host.connect({ hostId: "b" });

  expect(Exit.isSuccess(await host.close())).toBeTrue();
  await host.quiet();
  expect(host.closed).toEqual([]);
});

test("a close on a Host that was removed is refused", async () => {
  await using host = await fixture();

  await host.remove();

  expect(Exit.isFailure(await host.close())).toBeTrue();
});

for (const [name, error] of [
  ["the terminal is gone", new NotFound({ what: "terminal", id: "t1" })],
  ["the Daemon can't close terminals", clientError(new Unsupported({ capability: "terminals" }))],
  ["the call breaks the connection", clientError(new DaemonDefect({ defect: "unknown tag" }))],
] as const) {
  test(`a close the Host answers is not kept: ${name}`, async () => {
    await using host = await fixture();

    await host.connect({ close: () => Effect.fail(error) });
    expect(Exit.isFailure(await host.close())).toBeTrue();
  });
}
