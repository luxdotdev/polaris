import { expect, spyOn, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { Option } from "effect";
import { readSealed, writeAtomically } from "./files.ts";
import { withUserData } from "./secure.testing.ts";

const realReadFile = fsp.readFile;

const realWriteFile = fsp.writeFile;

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

test("a write that fails partway leaves no sealed .part behind (V-238)", () =>
  withUserData(async (dir) => {
    // The disk fills after half the sealed bytes reached the `.part`.
    const halfWrite = async (path: Parameters<typeof realWriteFile>[0], data: Uint8Array) => {
      await realWriteFile(path, data.slice(0, data.length / 2));
      throw new Error("ENOSPC: no space left on device");
    };

    // SAFETY: halfWrite takes the (path, bytes) writeAtomically passes; options are unused.
    const write = spyOn(fsp, "writeFile").mockImplementation(halfWrite as typeof realWriteFile);

    try {
      const sealed = new TextEncoder().encode("sealed refresh token");

      await Promise.resolve(
        expect(writeAtomically(join(dir, "1001.bin"), sealed)).rejects.toThrow("ENOSPC")
      );
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      write.mockRestore();
    }
  }));
