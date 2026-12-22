import { describe, expect, test } from "bun:test";
import { unregisterPush } from "./registration.ts";

describe("unregistering on unlink", () => {
  test("a Host that never answers doesn't hold the unlink past the wait", async () => {
    const hung = { run: () => new Promise<never>(() => {}) };
    const offline = { run: () => Promise.reject(new Error("not connected")) };

    // Without the wait this never settles, and the test times out.
    expect(await unregisterPush([hung, offline], 50).then(() => "unlinked")).toBe("unlinked");
  });
});
