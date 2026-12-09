import { expect, test } from "bun:test";
import { Schema } from "effect";
import { CrashFrame, EXTERNAL_CRASH_FRAME } from "./crash.ts";

const frame: typeof CrashFrame.Type = {
  package: "@polaris/daemon",
  file: "src/engine/session.ts",
  line: 81,
  column: 4,
  fn: "dispatch",
};

const decode = Schema.decodeUnknownSync(CrashFrame, { onExcessProperty: "error" });

test("CrashFrame accepts the shape of a source frame, a bundle frame, and an opaque external frame", () => {
  const bundle: typeof CrashFrame.Type = {
    ...frame,
    package: "@polaris/desktop",
    file: "out/main/index.js",
  };

  expect(decode(frame)).toEqual(frame);
  expect(decode(bundle)).toEqual(bundle);
  expect(decode(EXTERNAL_CRASH_FRAME)).toEqual(EXTERNAL_CRASH_FRAME);
});

test("CrashFrame rejects absolute paths, home segments, and non-identifier names", () => {
  for (const invalid of [
    { ...frame, package: "@example/private" },
    { ...frame, file: "/Users/example/secret.ts" },
    { ...frame, file: "src/Users/example/secret.ts" },
    { ...frame, file: "src/home/example/secret.ts" },
    { ...frame, file: "out/user/example/bundle.js" },
    { ...frame, file: "src/../secret.ts" },
    { ...frame, file: "src/node_modules/demo.ts" },
    { ...frame, file: "packages/client/source.ts" },
    { ...frame, fn: "Name.NotAnIdentifier" },
    { ...frame, fn: "123Name" },
    { ...frame, fn: "<anonymous>" },
    { ...frame, line: -1 },
    { ...frame, column: 10_000_001 },
    { ...frame, package: "external" },
  ]) {
    expect(() => decode(invalid)).toThrow();
  }
});
