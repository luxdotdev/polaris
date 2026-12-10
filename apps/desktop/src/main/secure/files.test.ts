import { expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { Option } from "effect";
import { readSealed } from "./files.ts";
import { withUserData } from "./secure.testing.ts";

const realReadFile = fsp.readFile;

test("a record deleted just before it is read reads as nothing stored (ENG-1484)", () =>
  withUserData(async (dir) => {
    const path = join(dir, "1001.bin");

    writeFileSync(path, "sealed");

    // A delete lands after the record was found and before its bytes are read.
    const deletingRead = async (...args: Parameters<typeof realReadFile>) => {
      await fsp.rm(path, { force: true });

      return realReadFile(...args);
    };

    // SAFETY: deletingRead forwards every argument to the real readFile and returns its result.
    const read = spyOn(fsp, "readFile").mockImplementation(deletingRead as typeof realReadFile);

    try {
      expect(await readSealed(path)).toEqual(Option.none());
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
  }));
