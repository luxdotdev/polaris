import { expect, test } from "bun:test";
import { join } from "node:path";

const paths = ["/", "/assets/main.js", "/api/auth/callback"];

test("the Web App serves HSTS and isolates the opener on every path", async () => {
  // Next's testing import replaces console, Date and timers for good: keep it out of this process.
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, "headers.testing.ts"), ...paths],
    { stdout: "pipe", stderr: "inherit" }
  );

  const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);

  expect(code).toBe(0);

  const isolated: unknown = expect.objectContaining({
    "strict-transport-security": "max-age=63072000; includeSubDomains",
    "cross-origin-opener-policy": "same-origin",
  });

  expect(JSON.parse(output)).toEqual(Object.fromEntries(paths.map((path) => [path, isolated])));
});
