import { describe, expect, test } from "bun:test";
import type { LookupAddress } from "node:dns";
import { metadataTransport } from "./transport.ts";

const V6: LookupAddress = { address: "2607:6bc0::10", family: 6 };

const V4: LookupAddress = { address: "160.79.104.10", family: 4 };

const DOCUMENT = "https://claude.ai/oauth/mcp-oauth-client-metadata";

/** A network where only `reachable` answers; records each address tried. */
const network = (answers: ReadonlyArray<LookupAddress>, reachable: ReadonlySet<string>) => {
  const tried: Array<string> = [];

  const transport = metadataTransport({
    resolve: async () => answers,
    get: async (_url, _headers, address) => {
      tried.push(address.address);

      if (!reachable.has(address.address)) throw new Error(`ECONNREFUSED ${address.address}`);

      return Response.json({ client_id: DOCUMENT });
    },
  });

  return { transport, tried };
};

describe("the CIMD transport", () => {
  test("reaches a client whose name resolves IPv6-first on a host without IPv6", async () => {
    const { transport, tried } = network([V6, V4], new Set([V4.address]));
    const response = await transport(DOCUMENT);
    expect(response.status).toBe(200);
    expect(tried).toEqual([V4.address]);
  });

  test("tries the next address when one is unreachable", async () => {
    const other: LookupAddress = { address: "160.79.104.11", family: 4 };
    const { transport, tried } = network([V4, other], new Set([other.address]));
    expect((await transport(DOCUMENT)).status).toBe(200);
    expect(tried).toEqual([V4.address, other.address]);
  });

  test("refuses a name with any private answer, before connecting", async () => {
    const { transport, tried } = network(
      [V4, { address: "127.0.0.1", family: 4 }],
      new Set([V4.address])
    );

    await Promise.resolve(expect(transport(DOCUMENT)).rejects.toThrow("public addresses"));
    expect(tried).toEqual([]);
  });

  test("gives up at the deadline across every address, however slowly each answers", async () => {
    const tried: Array<string> = [];
    const other: LookupAddress = { address: "160.79.104.11", family: 4 };

    const transport = metadataTransport({
      deadlineMs: 50,
      resolve: async () => [V4, other],
      get: (_url, _headers, address, signal) => {
        tried.push(address.address);

        return new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("abandoned")))
        );
      },
    });

    await Promise.resolve(expect(transport(DOCUMENT)).rejects.toThrow("no address"));
    expect(tried).toEqual([V4.address]);
  });

  test("fetches only over HTTPS", async () => {
    const { transport } = network([V4], new Set([V4.address]));
    await Promise.resolve(
      expect(transport("http://claude.ai/client.json")).rejects.toThrow("HTTPS")
    );
  });
});
