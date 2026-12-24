import "../../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCrashPrompts, offerRendererCrash } from "../../../main/crashes/prompt.ts";
import type { CrashPrompt } from "../../../shared/crashPrompt.ts";
import { Option } from "effect";
import {
  CRASH_MESSAGE_MAX,
  decodeRendererCrash,
  type RendererCrash,
} from "../../../shared/crash.ts";
import { crashReport, reportCrash } from "./report.ts";

const sent: Array<RendererCrash> = [];

afterEach(() => {
  sent.length = 0;
  Reflect.deleteProperty(window, "polaris");
});

const withBridge = () =>
  Object.defineProperty(window, "polaris", {
    configurable: true,
    value: { reportCrash: (report: RendererCrash) => sent.push(report) },
  });

const polarisStack = [
  "TypeError: x is undefined",
  "    at renderDiff (file:///Applications/Polaris.app/Contents/Resources/app.asar/out/renderer/assets/index-3fa9c1d2.js:10:5)",
  "    at commitRoot (file:///Applications/Polaris.app/Contents/Resources/app.asar/node_modules/react-dom/index.js:1:1)",
].join("\n");

test("a crash in Polaris code carries a Crash Signature main can decode", () => {
  withBridge();
  reportCrash({ kind: "error", message: "x is undefined", stack: polarisStack });

  const [report] = sent;

  expect(report?.signature).toMatch(/^[0-9a-f]{32}$/);
  expect(Option.isSome(decodeRendererCrash(report))).toBe(true);
});

test("the same crash from another install, at other lines, has the same signature", () => {
  withBridge();
  reportCrash({ kind: "error", message: "x is undefined", stack: polarisStack });
  reportCrash({
    kind: "error",
    message: "x is undefined",
    stack: polarisStack
      .replaceAll("/Applications/Polaris.app", "/Users/sam/Apps/Polaris.app")
      .replace(":10:5", ":88:12"),
  });

  expect(sent[0]?.signature).toBe(sent[1]?.signature);
});

test("a crash with no Polaris frames sends no signature", () => {
  withBridge();
  reportCrash({
    kind: "unhandledrejection",
    message: "boom",
    stack: "Error: boom\n    at x (https://cdn.example.dev/lib.js:1:1)",
  });

  expect(sent).toEqual([{ kind: "unhandledrejection", externalFrames: 1 }]);
});

test("served renderer assets produce the packaged signature, not other origins", () => {
  withBridge();

  for (const origin of ["app://polaris", "app://elsewhere"]) {
    reportCrash({
      kind: "error",
      message: "boom",
      stack: `Error: boom\n    at renderDiff (${origin}/assets/index-3fa9c1d2.js:1:2)`,
    });
  }

  reportCrash({ kind: "error", message: "x is undefined", stack: polarisStack });
  expect(sent[0]?.signature).toEqual(sent[2]?.signature);
  expect(sent[1]?.signature).toBeUndefined();
  const dir = mkdtempSync(join(tmpdir(), "polaris-renderer-prompt-"));

  try {
    const shown: CrashPrompt[] = [];

    const prompts = createCrashPrompts({
      dir,
      crashReports: () => false,
      show: (prompt) => shown.push(prompt),
    });

    offerRendererCrash(prompts, "local", Option.getOrThrow(decodeRendererCrash(sent[0])));
    expect(shown).toMatchObject([{ process: "client", signature: sent[2]?.signature }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("V-455: stack lines inside an error's message never choose its signature", () => {
  withBridge();
  const frames = polarisStack.slice(polarisStack.indexOf("\n"));
  const forged = "refused\n    at pick (app://polaris/assets/index-3fa9c1d2.js:1:1)";
  const cut = `${forged}${"x".repeat(CRASH_MESSAGE_MAX)}`;

  reportCrash({ kind: "error", message: "x is undefined", stack: polarisStack });
  reportCrash({ kind: "error", message: forged, stack: `HostError: ${forged}${frames}` });
  reportCrash({ kind: "error", message: forged, stack: `HostError: ${forged}` });
  reportCrash({ kind: "error", message: "renamed", stack: `HostError: ${forged}${frames}` });
  reportCrash(crashReport("error", Object.assign(new Error(cut), { stack: `Error: ${cut}` })));

  const [real, ...others] = sent.map((report) => report.signature);
  expect(others).toEqual([real, undefined, undefined, undefined]);
});
