import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CrashSignature } from "@polaris/feedback/crashSignature";
import type { SelfTraceBatch } from "@polaris/protocol";
import { createDesktopSelfTraces } from "../selfTraces/index.ts";
import { testDeveloperModeSource } from "../selfTraces/source.testing.ts";
import {
  CRASH_SIGNATURES_FILE,
  type CrashEntry,
  crashSpans,
  crashRecorder,
  createCrashSignatures,
  rendererCrashEntry,
  watchWindowCrashes,
} from "./index.ts";

test("a crash is a failed Self-Trace Span only while Developer Mode is on", async () => {
  const sent: Array<SelfTraceBatch> = [];
  const mode = testDeveloperModeSource({ hostKey: "studio", enabled: false });

  const traces = createDesktopSelfTraces({
    version: "1.0.0",
    source: mode.source,
    // Only `flush` sends.
    flushDelayMs: 3_600_000,
    console: { warn: () => {}, error: () => {} },
  });

  try {
    traces.bind(async (_hostKey, batch) => {
      sent.push(batch);

      return "sent";
    });
    const span = crashSpans(traces.tracer);

    span({ process: "renderer", kind: "boundary", pane: "edit", message: "while off" });
    mode.set({ hostKey: "studio", enabled: true });
    span({ process: "renderer", kind: "boundary", pane: "review", message: "while on" });
    await traces.flush();

    const spans = sent.flatMap((batch) => batch.spans);

    expect(spans.map((s) => [s.name, s.status, s.attributes["crash.pane"]])).toEqual([
      ["desktop.crash.boundary", "error", "review"],
    ]);
  } finally {
    traces.dispose();
  }
});

const watched = (now: () => number = () => 0) => {
  const contents = new EventEmitter();
  const entries: Array<CrashEntry> = [];

  watchWindowCrashes(contents, (entry) => entries.push(entry), now);

  return { contents, entries };
};

test("a renderer that dies is recorded with its reason and exit code", () => {
  const { contents, entries } = watched();

  contents.emit("render-process-gone", {}, { reason: "oom", exitCode: -536_870_904 });

  expect(entries).toEqual([
    {
      process: "main",
      kind: "render-process-gone",
      message: "The renderer process ended: oom",
      detail: { reason: "oom", exitCode: -536_870_904 },
    },
  ]);
});

test("a hung window, a failed preload and console errors are recorded; other console levels aren't", () => {
  const { contents, entries } = watched();
  const failure = new Error("preload broke");

  contents.emit("unresponsive");
  contents.emit("preload-error", {}, "/app/out/preload/index.cjs", failure);
  contents.emit("console-message", {
    level: "warning",
    message: "w",
    lineNumber: 1,
    sourceId: "a",
  });
  contents.emit("console-message", { level: "error", message: "e", lineNumber: 2, sourceId: "b" });

  expect(entries.map((e) => [e.kind, e.message, e.detail])).toEqual([
    ["unresponsive", "The window stopped responding", undefined],
    ["preload-error", "preload broke", { preload: "index.cjs" }],
    ["console-error", "e", { source: "b", line: 2 }],
  ]);
});

test("console errors past 20 a minute are dropped, then allowed again", () => {
  let clock = 0;
  const { contents, entries } = watched(() => clock);

  const error = () =>
    contents.emit("console-message", {
      level: "error",
      message: "loop",
      lineNumber: 1,
      sourceId: "a",
    });

  for (let i = 0; i < 50; i++) error();

  expect(entries).toHaveLength(20);

  clock = 61_000;
  error();
  expect(entries).toHaveLength(21);
});

test("a ResizeObserver loop is recorded once per run, while real errors all are", () => {
  const entries: Array<CrashEntry> = [];
  const record = crashRecorder((entry) => entries.push(entry));
  const loop = "ResizeObserver loop completed with undelivered notifications.";

  for (let i = 0; i < 3; i += 1) {
    record({ process: "renderer", kind: "error", message: `Non-error thrown: ${loop}` });
    record({ process: "main", kind: "console-error", message: loop });
    record({ process: "renderer", kind: "error", message: "destroy is not a function" });
  }

  expect(entries.map((entry) => entry.message)).toEqual([
    `Non-error thrown: ${loop}`,
    "destroy is not a function",
    "destroy is not a function",
    "destroy is not a function",
  ]);
});

const sig = (n: number) => CrashSignature.make(n.toString(16).padStart(32, "0"));

test("a renderer crash's entry keeps the Crash Signature it came with", () => {
  expect(rendererCrashEntry({ kind: "error", externalFrames: 0, signature: sig(7) })).toMatchObject(
    { signature: sig(7) }
  );
  expect(rendererCrashEntry({ kind: "error", externalFrames: 0 })).not.toHaveProperty("signature");
});

test("recent Crash Signatures are newest first, each once, bounded, and kept across a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-crash-sigs-"));

  try {
    const list = createCrashSignatures(dir, 3);

    for (const n of [1, 2, 3, 2, 4]) list.add(sig(n));

    expect(list.recent()).toEqual([sig(4), sig(2), sig(3)]);
    expect(createCrashSignatures(dir, 3).recent()).toEqual([sig(4), sig(2), sig(3)]);
    expect(JSON.parse(readFileSync(join(dir, CRASH_SIGNATURES_FILE), "utf8"))).toEqual([
      sig(4),
      sig(2),
      sig(3),
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
