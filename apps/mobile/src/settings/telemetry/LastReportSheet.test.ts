import { expect, mock, test } from "bun:test";
import { createElement } from "react";
import { expand, mockNative, texts } from "./render.testing.ts";
import { sheetStubs } from "../../sheet/sheetStubs.testing.ts";

mockNative();

void mock.module("../../sheet/index.tsx", () => sheetStubs);

// Outlives this file in a single-process run, so it names every export; the real one needs Metro.
void mock.module("./dev.ts", () => ({
  devTelemetry: { launched: null, get: () => null, set: () => {}, subscribe: () => () => {} },
  useDevTelemetry: () => null,
  devLastReport: () => null,
}));

const { LastReportSheet } = await import("./LastReportSheet.tsx");

type Report = Parameters<typeof LastReportSheet>[0]["report"];

const hour = "2026-12-09T14:00:00.000Z";

const shown = (report: Report) =>
  texts(expand(createElement(LastReportSheet, { name: "studio", report, onClose: () => {} })));

const SENT_LINE = /left this host/;

test("a queued report says it hasn't been sent", () => {
  const lines = shown({ kind: "report", hour, sentAt: null, report: { views: { review: 9 } } });

  expect(lines).toContain("Queued on this host, not sent yet");
  expect(lines.some((line) => SENT_LINE.test(line))).toBe(false);
});

test("a sent report is labelled a preview with its ID hidden", () => {
  const lines = shown({ kind: "report", hour, sentAt: hour, report: { views: { review: 9 } } });

  expect(lines).toContain("A preview of what left this host, with its installation ID hidden");
});

test.each<[string, Report, string]>([
  ["loading", { kind: "loading" }, "Loading…"],
  ["no report", { kind: "none" }, "No report yet."],
  [
    "refused",
    { kind: "elsewhere" },
    "This host shows its last report only to Polaris on your computer.",
  ],
  ["a failed read", { kind: "failed" }, "Couldn't read the last report."],
])("%s says so, and claims nothing left the host", (_, report, line) => {
  const lines = shown(report);

  expect(lines).toContain(line);
  expect(lines.some((text) => SENT_LINE.test(text))).toBe(false);
});
