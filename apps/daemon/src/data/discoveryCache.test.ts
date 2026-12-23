import { expect, test } from "bun:test";
import { utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cachedDiscovery } from "./discoveryCache.ts";
import { parseConnection } from "./connection.ts";
import { discover } from "./discovery.ts";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";

test("unchanged checkouts reuse discovery, while env and compose changes invalidate it", async () => {
  const root = newTempDir("polaris-discovery-cache-", { short: true });
  let reads = 0;

  const cached = cachedDiscovery(async (checkout, signal) => {
    reads++;

    return discover(checkout, signal);
  });

  try {
    // Same-length edits differ only in their timestamps, so the test sets them.
    const env = async (database: string, modified: number) => {
      await writeFile(join(root, ".env"), `DATABASE_URL=postgres://u:p@localhost/${database}\n`);
      await utimes(join(root, ".env"), modified, modified);
    };

    await env("one", 1_700_000_000);
    expect(parseConnection((await cached(root))[0]!)?.connection.database).toBe("one");
    await cached(root);
    expect(reads).toBe(1);
    await env("two", 1_700_000_060);
    const changed = await cached(root);
    expect(parseConnection(changed[0]!)?.connection.database).toBe("two");
    expect(reads).toBe(2);
    await writeFile(join(root, "compose.yaml"), "services:\n  db:\n    image: postgres:16\n");
    await cached(root);
    expect(reads).toBe(3);
  } finally {
    await removeTempDirSettled(root);
  }
});
