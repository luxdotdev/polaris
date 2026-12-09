import { expect, test } from "bun:test";
import { Schema } from "effect";
import { CrashFrame, crashFrameFor, crashSourceMembership } from "./crash.ts";

const frame: typeof CrashFrame.Type = {
  package: "@polaris/daemon",
  file: "src/engine/session.ts",
  line: 81,
  column: 4,
  fn: "dispatch",
};

const files = crashSourceMembership(["apps/daemon/src/engine/session.ts"]);

const decode = Schema.decodeUnknownSync(crashFrameFor(files), { onExcessProperty: "error" });

test("CrashFrame rejects private relative files, misattributed modules, and non-identifier names", () => {
  expect(decode(frame)).toEqual(frame);

  for (const invalid of [
    { ...frame, file: "src/LooksLikeSymbol.ts" },
    { ...frame, package: "@polaris/desktop" },
    { ...frame, fn: "Name.NotAnIdentifier" },
    { ...frame, fn: "123Name" },
    { ...frame, fn: "<PrivateName>" },
    { ...frame, package: "external" },
  ]) {
    expect(() => decode(invalid)).toThrow();
  }
});
