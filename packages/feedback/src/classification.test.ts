import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import {
  FEEDBACK_DIGEST_ONLY_KINDS,
  FEEDBACK_ISSUE_KINDS,
  FEEDBACK_KINDS,
  FeedbackIssueDraft,
  decodeFeedbackClassification,
  isIssueFilingKind,
  shouldFileLinearIssue,
  type FeedbackClassification,
  type FeedbackKind,
} from "./classification.ts";

// ADR 0150 explicit routing contract: do not derive expectations from production arrays.
const ADR_ROUTING: ReadonlyArray<readonly [FeedbackKind, boolean]> = [
  ["Bug", true],
  ["Crash", true],
  ["Request", true],
  ["UX", true],
  ["Performance", true],
  ["Praise", false],
  ["Other", false],
];

describe("Feedback classification", () => {
  test("matches ADR 0150 kind lists exactly", () => {
    expect(FEEDBACK_KINDS).toEqual([
      "Bug",
      "Crash",
      "Request",
      "UX",
      "Performance",
      "Praise",
      "Other",
    ]);
    expect(FEEDBACK_ISSUE_KINDS).toEqual(["Bug", "Crash", "Request", "UX", "Performance"]);
    expect(FEEDBACK_DIGEST_ONLY_KINDS).toEqual(["Praise", "Other"]);
  });

  test.each(ADR_ROUTING)(
    "routes %s per ADR 0150 (files Linear issue = %p when non-spam, always dropped when spam)",
    (kind, expectedFileLinear) => {
      const clean: FeedbackClassification = decodeFeedbackClassification({
        kind,
        severity: expectedFileLinear ? "high" : "low",
        spam: false,
        area: expectedFileLinear ? "Daemon" : null,
        confidence: 0.92,
      });

      const spam: FeedbackClassification = decodeFeedbackClassification({
        kind,
        severity: "low",
        spam: true,
        area: null,
      });

      expect(isIssueFilingKind(kind)).toBe(expectedFileLinear);
      expect(shouldFileLinearIssue(clean)).toBe(expectedFileLinear);
      expect(shouldFileLinearIssue(spam)).toBe(false);
    }
  );

  test("rejects invalid kinds, severities, untrimmed or control-char areas, out-of-range confidences and excess keys", () => {
    for (const invalid of [
      { kind: "bug", severity: "high", spam: false, area: "Daemon" },
      { kind: "Feature", severity: "high", spam: false, area: "Daemon" },
      { kind: "Bug", severity: "urgent", spam: false, area: "Daemon" },
      { kind: "Bug", severity: "medium", spam: false, area: "" },
      { kind: "Bug", severity: "medium", spam: false, area: " Daemon " },
      { kind: "Bug", severity: "medium", spam: false, area: "Daemon\nInjected" },
      { kind: "Bug", severity: "medium", spam: false, area: "Daemon\tTab" },
      { kind: "Bug", severity: "medium", spam: false, area: "Daemon", confidence: -0.1 },
      { kind: "Bug", severity: "medium", spam: false, area: "Daemon", confidence: 1.5 },
      { kind: "Bug", severity: "medium", spam: false, area: "Daemon", extra: true },
    ]) {
      expect(() => decodeFeedbackClassification(invalid)).toThrow();
    }
  });

  test("validates Muse Ember issue drafts", () => {
    const decodeDraft = Schema.decodeUnknownSync(FeedbackIssueDraft, {
      onExcessProperty: "error",
    });

    expect(
      decodeDraft({
        title: "Workspace switch stalls after host wake",
        summary: "User reported multi-second lag switching workspaces after macOS wake.",
      })
    ).toEqual({
      title: "Workspace switch stalls after host wake",
      summary: "User reported multi-second lag switching workspaces after macOS wake.",
    });

    for (const invalidDraft of [
      { title: "   ", summary: "Valid summary" },
      { title: "Valid title", summary: "" },
      { title: "Valid title", summary: "   \n  " },
      { title: "t".repeat(201), summary: "Valid summary" },
      { title: "Valid title", summary: "s".repeat(4_001) },
      { title: "Valid title", summary: "Valid summary", extra: true },
    ]) {
      expect(() => decodeDraft(invalidDraft)).toThrow();
    }
  });
});
