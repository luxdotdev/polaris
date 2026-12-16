import { describe, expect, test } from "bun:test";
import {
  CrashFrame,
  crashSourceLocation,
  EXTERNAL_CRASH_FRAME,
  scrubCrashStack,
  type ResolveCrashPosition,
} from "@polaris/telemetry/crash";
import { Schema } from "effect";
import {
  crashSignatureFromFrames,
  crashSignatureFromStack,
  extractPolarisFrames,
  formatCrashSignature,
} from "./crashSignature.ts";

const repoLocate: ResolveCrashPosition = (location, position) => {
  const normalized = location.replace(/^file:\/\//, "").replaceAll("\\", "/");
  const match = /(?:^|\/)((?:apps|packages)\/[a-z0-9-]+\/src\/.+)$/.exec(normalized);

  if (match?.[1] === undefined) return null;
  const mapped = crashSourceLocation(match[1]);

  return mapped === null ? null : { ...mapped, ...position };
};

describe("Crash Signature", () => {
  test("produces the exact same signature across Hosts, home dirs, user names, line numbers and third-party frames", () => {
    const macHost = [
      "TypeError: Cannot read properties of undefined (reading '/Users/alice/secret-project')",
      "    at dispatch (/Users/alice/code/polaris/apps/daemon/src/engine/session.ts:81:14)",
      "    at async runTurn (/Users/alice/code/polaris/apps/daemon/src/engine/turns.ts:204:9)",
      "    at processTicksAndRejections (node:internal/process/task_queues:95:5)",
      "    at runFiber (/Users/alice/code/polaris/node_modules/effect/dist/esm/Fiber.js:512:19)",
    ].join("\n");

    const linuxHost = [
      "RangeError: Different runtime detail for bob on linux-host-02",
      "    at Object.dispatch (/home/bob/builds/polaris.worktrees/feat-x/apps/daemon/src/engine/session.ts:142:3)",
      "    at bound runTurn (file:///home/bob/builds/polaris.worktrees/feat-x/apps/daemon/src/engine/turns.ts:310:27)",
      "    at /home/bob/.bun/install/cache/effect/Fiber.js:900:1",
    ].join("\n");

    const windowsHost = [
      "TypeError: Cannot read properties of undefined (reading 'carol')",
      "    at dispatch (C:\\Users\\carol\\src\\polaris\\apps\\daemon\\src\\engine\\session.ts:12:4)",
      "    at runTurn (C:\\Users\\carol\\src\\polaris\\apps\\daemon\\src\\engine\\turns.ts:48:11)",
    ].join("\n");

    const compiledBunBinary = [
      "Error: boom",
      "    at dispatch (/$bunfs/root/apps/daemon/src/engine/session.ts:81:14)",
      "    at runTurn (/$bunfs/root/apps/daemon/src/engine/turns.ts:204:9)",
    ].join("\n");

    const jscHermesStack = [
      "dispatch@file:///Users/dave/workspace/polaris/apps/daemon/src/engine/session.ts:19:7",
      "runTurn@/Users/dave/workspace/polaris/apps/daemon/src/engine/turns.ts:99:2",
      "nativeFrame@[native code]",
    ].join("\n");

    const sigMac = crashSignatureFromStack(macHost);
    const sigLinux = crashSignatureFromStack(linuxHost);
    const sigWin = crashSignatureFromStack(windowsHost);
    const sigBun = crashSignatureFromStack(compiledBunBinary);
    const sigJsc = crashSignatureFromStack(jscHermesStack);

    expect(sigMac).not.toBeNull();
    expect(sigLinux).toBe(sigMac);
    expect(sigWin).toBe(sigMac);
    expect(sigBun).toBe(sigMac);
    expect(sigJsc).toBe(sigMac);
    expect(extractPolarisFrames(macHost)).toEqual([
      { package: "@polaris/daemon", file: "src/engine/session.ts", fn: "dispatch" },
      { package: "@polaris/daemon", file: "src/engine/turns.ts", fn: "runTurn" },
    ]);
  });

  test("strips memory addresses and bundle hashes so packaged Electron builds hash equal", () => {
    const buildA = [
      "Error: renderer crash at 0x0000000104a8f2c0",
      "    at 0x0000000104a8f2c0 handleReview (/Applications/Polaris.app/Contents/Resources/app.asar/out/renderer/assets/index-Ab12Cd34.js:1:9876 + 0x20)",
      "    at renderPane (app://-/out/main/index.js:402:11)",
    ].join("\n");

    const buildB = [
      "Error: renderer crash at 0x7fff9b201100",
      "    at handleReview (/Users/erin/Applications/Polaris.app/Contents/Resources/app.asar/out/renderer/assets/index-99Ff00Ee.js:1:4321)",
      "    at renderPane (/Users/erin/polaris/apps/desktop/out/main/index.js:999:2)",
    ].join("\n");

    const sigA = crashSignatureFromStack(buildA);
    const sigB = crashSignatureFromStack(buildB);

    expect(sigA).not.toBeNull();
    expect(sigB).toBe(sigA);
    expect(extractPolarisFrames(buildA)).toEqual([
      { package: "@polaris/desktop", file: "out/renderer/assets/index.js", fn: "handleReview" },
      { package: "@polaris/desktop", file: "out/main/index.js", fn: "renderPane" },
    ]);
  });

  test("produces the same Crash Signature through the real @polaris/telemetry scrubber for V8 dotted, bound, aliased and anonymous names", () => {
    const message = "store failure";

    const plainStack = [
      `Error: ${message}`,
      "    at dispatch (/Users/alice/code/polaris/apps/daemon/src/engine/session.ts:81:4)",
      "    at thirdParty (/Users/alice/code/polaris/node_modules/some-lib/index.js:10:2)",
      "    at runTurn (/Users/alice/code/polaris/apps/daemon/src/engine/turns.ts:204:9)",
      "    at /Users/alice/code/polaris/apps/daemon/src/store/events.ts:144:8",
    ].join("\n");

    const v8VariantStack = [
      `Error: ${message}`,
      "    at Object.dispatch (/home/bob/work/polaris/apps/daemon/src/engine/session.ts:95:12)",
      "    at runFiber (/home/bob/work/polaris/node_modules/effect/dist/esm/Fiber.js:512:19)",
      "    at async SessionEngine.runTurn [as exec] (/home/bob/work/polaris/apps/daemon/src/engine/turns.ts:250:3)",
      "    at Object.<anonymous> (/home/bob/work/polaris/apps/daemon/src/store/events.ts:199:1)",
    ].join("\n");

    const boundVariantStack = [
      `Error: ${message}`,
      "    at bound dispatch (/Users/carol/polaris/apps/daemon/src/engine/session.ts:12:1)",
      "    at bound runTurn (/Users/carol/polaris/apps/daemon/src/engine/turns.ts:18:2)",
      "    at <anonymous> (/Users/carol/polaris/apps/daemon/src/store/events.ts:20:3)",
    ].join("\n");

    const scrubbedPlain = scrubCrashStack({ stack: plainStack, message }, repoLocate);
    const scrubbedV8 = scrubCrashStack({ stack: v8VariantStack, message }, repoLocate);
    const scrubbedBound = scrubCrashStack({ stack: boundVariantStack, message }, repoLocate);

    const decodeFrame = Schema.decodeUnknownSync(CrashFrame, { onExcessProperty: "error" });

    for (const frame of [...scrubbedPlain, ...scrubbedV8, ...scrubbedBound]) {
      expect(decodeFrame(frame)).toEqual(frame);
    }

    expect(scrubbedPlain[1]).toEqual(EXTERNAL_CRASH_FRAME);
    expect(scrubbedV8[1]).toEqual(EXTERNAL_CRASH_FRAME);

    const expected = crashSignatureFromStack(plainStack);

    expect(expected).not.toBeNull();
    expect(crashSignatureFromFrames(scrubbedPlain)).toBe(expected);
    expect(crashSignatureFromStack(v8VariantStack)).toBe(expected);
    expect(crashSignatureFromFrames(scrubbedV8)).toBe(expected);
    expect(crashSignatureFromStack(boundVariantStack)).toBe(expected);
    expect(crashSignatureFromFrames(scrubbedBound)).toBe(expected);
  });

  test("hashes distinct faults differently", () => {
    const faultA = crashSignatureFromStack(
      "Error: a\n    at dispatch (/Users/alice/polaris/apps/daemon/src/engine/session.ts:81:4)"
    );

    const faultDifferentFn = crashSignatureFromStack(
      "Error: b\n    at resume (/Users/alice/polaris/apps/daemon/src/engine/session.ts:81:4)"
    );

    const faultDifferentFile = crashSignatureFromStack(
      "Error: c\n    at dispatch (/Users/alice/polaris/apps/daemon/src/store/events.ts:81:4)"
    );

    const faultDifferentOrder = crashSignatureFromStack(
      [
        "Error: d",
        "    at runTurn (/Users/alice/polaris/apps/daemon/src/engine/turns.ts:20:2)",
        "    at dispatch (/Users/alice/polaris/apps/daemon/src/engine/session.ts:81:4)",
      ].join("\n")
    );

    const faultForwardOrder = crashSignatureFromStack(
      [
        "Error: e",
        "    at dispatch (/Users/alice/polaris/apps/daemon/src/engine/session.ts:81:4)",
        "    at runTurn (/Users/alice/polaris/apps/daemon/src/engine/turns.ts:20:2)",
      ].join("\n")
    );

    const distinct = new Set([
      faultA,
      faultDifferentFn,
      faultDifferentFile,
      faultDifferentOrder,
      faultForwardOrder,
    ]);

    expect(distinct.has(null)).toBe(false);
    expect(distinct.size).toBe(5);
  });

  test("collapses consecutive recursive frames and ignores error messages containing emails", () => {
    const shallow = [
      "RangeError: Maximum call stack size exceeded for alice@example.com in /Users/alice/polaris/apps/daemon/src/fake.ts:1:1",
      "    at walk (/Users/alice/polaris/packages/client/src/connection.ts:10:2)",
      "    at walk (/Users/alice/polaris/packages/client/src/connection.ts:12:4)",
      "    at walk (/Users/alice/polaris/packages/client/src/connection.ts:12:4)",
    ].join("\n");

    const deep = [
      "RangeError: Maximum call stack size exceeded",
      ...Array.from(
        { length: 40 },
        (_, i) => `    at walk (/home/bob/polaris/packages/client/src/connection.ts:${10 + i}:2)`
      ),
    ].join("\n");

    expect(crashSignatureFromStack(shallow)).toBe(crashSignatureFromStack(deep));
    expect(extractPolarisFrames(shallow)).toEqual([
      { package: "@polaris/client", file: "src/connection.ts", fn: "walk" },
    ]);
  });

  test("returns null when no Polaris frames are present and formats display codes as XXXX·XXXX", () => {
    const thirdPartyOnly = [
      "Error: network reset",
      "    at Socket.emit (node:events:518:28)",
      "    at /Users/alice/polaris/node_modules/undici/lib/client.js:42:10",
      "    at /Users/alice/polaris/apps/daemon/node_modules/dep/src/index.ts:8:1",
    ].join("\n");

    expect(crashSignatureFromStack("")).toBeNull();
    expect(crashSignatureFromStack(thirdPartyOnly)).toBeNull();
    expect(crashSignatureFromFrames([EXTERNAL_CRASH_FRAME])).toBeNull();

    const sig = crashSignatureFromStack(
      "Error: x\n    at dispatch (/Users/alice/polaris/apps/daemon/src/engine/session.ts:1:1)"
    );

    expect(sig).not.toBeNull();

    if (sig !== null) {
      expect(formatCrashSignature(sig)).toMatch(/^[0-9A-F]{4}·[0-9A-F]{4}$/);
    }
  });
});
