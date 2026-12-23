import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../platform/tempDir.testing.ts";
import { sealRuntime } from "./sealedRuntime.ts";

const runtimeWords = [
  "BUN_BE_BUN",
  ...Array<string>(2).fill("BUN_OPTIONS"),
  ...Array<string>(11).fill("BUN_INSPECT"),
].join("\0");

const sealedWords = [
  "DYLD_E_BUN",
  ...Array<string>(2).fill("DYLD_PTIONS"),
  ...Array<string>(11).fill("DYLD_NSPECT"),
].join("\0");

// One Mach-O load command points to the embedded program after the fixture's runtime strings.
const fixture = (runtime: string, program: string) => {
  const runtimeOffset = 104;
  const programOffset = runtimeOffset + Buffer.byteLength(runtime) + 1;
  const bytes = Buffer.alloc(programOffset + Buffer.byteLength(program));
  bytes.writeUInt32LE(0xfe_ed_fa_cf, 0);
  bytes.writeUInt32LE(1, 16);
  bytes.writeUInt32LE(72, 20);
  bytes.writeUInt32LE(0x19, 32);
  bytes.writeUInt32LE(72, 36);
  bytes.write("__BUN", 40);
  bytes.writeBigUInt64LE(BigInt(programOffset), 72);
  bytes.writeBigUInt64LE(BigInt(Buffer.byteLength(program)), 80);
  bytes.write(runtime, runtimeOffset);
  bytes.write(program, programOffset);

  return bytes;
};

test("sealing renames Bun's runtime variables without editing the embedded program", () => {
  const path = join(tempDir("polaris-sealed-fixture-"), "daemon");
  const program = "usage: BUN_BE_BUN BUN_OPTIONS BUN_INSPECT";
  writeFileSync(path, fixture(runtimeWords, program));

  sealRuntime(path);

  expect(readFileSync(path)).toEqual(fixture(sealedWords, program));
});

test("sealing writes nothing when a later variable's count changed", () => {
  const path = join(tempDir("polaris-sealed-fixture-"), "daemon");
  const original = fixture(`${runtimeWords}\0BUN_INSPECT`, "embedded program");
  writeFileSync(path, original);

  expect(() => sealRuntime(path)).toThrow(
    /BUN_INSPECT stands 12 times in the Bun runtime, expected 11/
  );
  expect(readFileSync(path)).toEqual(original);
});
