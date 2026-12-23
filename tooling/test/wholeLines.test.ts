import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wholeLines } from "./wholeLines.ts";

test("a line its writer hasn't finished isn't returned until it is whole", () => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-whole-lines-"));
  const log = join(dir, "log");

  try {
    writeFileSync(log, '{"half":');
    expect(wholeLines(log)).toEqual([]);

    appendFileSync(log, '1}\n{"next');
    expect(wholeLines(log)).toEqual(['{"half":1}']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
