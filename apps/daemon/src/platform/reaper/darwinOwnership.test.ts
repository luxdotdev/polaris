import { expect, test } from "bun:test";
import { hasOwner, OWNER_ENV } from "./darwinOwnership.ts";

const payload = (argv: ReadonlyArray<string>, env: ReadonlyArray<string>) => {
  const argc = Buffer.alloc(4);
  argc.writeInt32LE(argv.length);

  return Buffer.concat([
    argc,
    Buffer.from(`/tmp/harness\0\0${argv.join("\0")}\0${env.join("\0")}\0\0`),
  ]);
};

test("the Darwin scan only matches an exact ownership entry in the environment, not argv", () => {
  const owned = `${OWNER_ENV}=1234`;
  const marker = Buffer.from(owned);
  const argv = ["harness", "", owned];

  expect(hasOwner(payload(argv, ["PATH=/bin", owned]), marker)).toBe(true);
  expect(hasOwner(payload(argv, ["PATH=/bin", `${owned}5`]), marker)).toBe(false);
  expect(hasOwner(payload(argv, [`COPY=${owned}`]), marker)).toBe(false);
  expect(hasOwner(payload(argv, [owned]).subarray(0, -2), marker)).toBe(false);
});
