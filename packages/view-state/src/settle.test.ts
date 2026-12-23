import { describe, expect, test } from "bun:test";
import { settle } from "./settle.ts";

const defect = (cause: unknown) => `defect: ${String(cause)}`;

describe("settle", () => {
  test("an answer comes back as it is", async () => {
    expect(await settle(() => Promise.resolve("200"), defect)).toBe("200");
    expect(await settle(() => "sync", defect)).toBe("sync");
  });

  // `task().catch(…)` misses the second: the throw comes before there is a promise to catch.
  test("a rejection and a synchronous throw both come back as the defect", async () => {
    const rejected = await settle(() => Promise.reject(new Error("gone")), defect);

    const thrown = await settle((): Promise<string> => {
      throw new Error("no client");
    }, defect);

    expect([rejected, thrown]).toEqual(["defect: Error: gone", "defect: Error: no client"]);
  });
});
