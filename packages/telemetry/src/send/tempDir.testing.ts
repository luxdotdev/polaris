/** Test helper: throwaway directories under the OS temp directory, removed after the file. */
import { afterAll } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made: Array<string> = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-telemetry-send-")));
  made.push(dir);

  return dir;
};
