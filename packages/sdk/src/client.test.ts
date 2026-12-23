import { expect, test } from "bun:test";
import { Effect } from "effect";
import { mergeHosts, openPolaris } from "./client.ts";
import { protocolMismatch } from "./connection.ts";
import { HostUnreachable } from "./errors.ts";
import { InvalidPairing, type ParsedPairing } from "./pairing.ts";
import { createPolarisWith } from "./promise.ts";
import { SUPPORTED_PROTOCOL } from "./version.ts";

const pairing = (hostId: string, url: string | null, name: string): ParsedPairing => ({
  hostId,
  hostName: `Host ${hostId}`,
  url,
  token: `pol_ext_${name}`,
  name,
});

test("pairings for one Host merge into one entry, tried in the order given", () => {
  const hosts = mergeHosts([
    pairing("a", null, "local"),
    pairing("b", "wss://b.ts.net/polaris/rpc", "b"),
    pairing("a", "ws://127.0.0.1:7477/polaris/rpc", "gateway"),
  ]);

  expect(hosts.map((host) => [host.hostId, host.pairings.map((p) => p.name)])).toEqual([
    ["a", ["local", "gateway"]],
    ["b", ["b"]],
  ]);
});

/** A client whose transport only records the URL it was asked to open. */
const recording = async (parsed: ParsedPairing) => {
  const opened: Array<string | null> = [];

  const client = await createPolarisWith({ pairings: [parsed], clientName: "test" }, ({ url }) => {
    opened.push(url);

    return Effect.fail(new HostUnreachable({ hostId: "a", detail: "recorded" }));
  });

  return { client, opened };
};

test("a parsed pairing that would send its token unencrypted is refused, as its string is", async () => {
  const pairings = [pairing("a", "ws://a.ts.net/polaris/rpc", "a")];

  const refused = await openPolaris({ pairings, clientName: "test" }, () => Effect.never).pipe(
    Effect.scoped,
    Effect.flip,
    Effect.runPromise
  );

  expect(refused).toBeInstanceOf(InvalidPairing);
  expect(refused.message).toContain("unencrypted");
});

test("changing a parsed pairing after the client opened doesn't redirect its token", async () => {
  const url = "ws://127.0.0.1:7477/polaris/rpc";
  const parsed = { ...pairing("a", url, "a") };
  const { client, opened } = await recording(parsed);

  parsed.url = "ws://a.ts.net/polaris/rpc";
  await client.connect("a").catch(() => undefined);
  expect(opened).toEqual([url]);
  await client.close();
});

test("a protocol outside the SDK's range names the side to update", () => {
  expect(protocolMismatch(SUPPORTED_PROTOCOL.max)).toBeNull();
  expect(protocolMismatch(SUPPORTED_PROTOCOL.min - 1)?.update).toBe("polaris");
  expect(protocolMismatch(SUPPORTED_PROTOCOL.max + 1)?.message).toContain("Update the Extension");
});
