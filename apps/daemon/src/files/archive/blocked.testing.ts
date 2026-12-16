import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serveDirectory } from "./cursor.ts";

// Simulate a synchronous readdir that can't return until the other RPC and interrupt finish.
function* blockedEntries(path: string) {
  writeFileSync(join(path, "entered"), "");
  const deadline = performance.now() + 2000;

  while (!existsSync(join(path, "release")) && performance.now() < deadline) Bun.sleepSync(5);
  writeFileSync(join(path, "returned"), "");
  yield { name: "entered", link: false };
  writeFileSync(join(path, "read-ahead"), "");
}

serveDirectory(() => blockedEntries);
