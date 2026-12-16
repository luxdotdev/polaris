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
} from "./classification.ts";

describe("Feedback classification", () => {
  test("routes non-spam issue kinds to Linear and keeps Praise, Other and spam out of Linear", () => {
    for (const kind of FEEDBACK_ISSUE_KINDS) {
      const clean: FeedbackClassification = decodeFeedbackClassification({
        kind,
        severity: "high",
        spam: false,
        area: "Daemon",
        confidence: 0.92,
      });

      expect(isIssueFilingKind(kind)).toBe(true);
      expect(shouldFileLinearIssue(clean)).toBe(true);
      expect(shouldFileLinearIssue({ ...clean, spam: true })).toBe(false);
    }

    for (const kind of FEEDBACK_DIGEST_ONLY_KINDS) {
      const digestOnly = decodeFeedbackClassification({
        kind,
        severity: "low",
        spam: false,
        area: null,
      });

      expect(isIssueFilingKind(kind)).toBe(false);
      expect(shouldFileLinearIssue(digestOnly)).toBe(false);
    }

    expect(FEEDBACK_ISSUE_KINDS.length + FEEDBACK_DIGEST_ONLY_KINDS.length).toBe(
      FEEDBACK_KINDS.length
    );
  });

  test("rejects invalid kinds, severities, untrimmed areas and out-of-range confidences", () => {
    for (const invalid of [
      { kind: "bug", severity: "high", spam: false, area: "Daemon" },
      { kind: "Bug", severity: "urgent", spam: false, area: "Daemon" },
      { kind: "Bug", severity: "medium", spam: false, area: "" },
      { kind: "Bug", severity: "medium", spam: false, area: " Daemon " },
      { kind: "Bug", severity: "medium", spam: false, area: "Daemon\nInjected" },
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
    ).toMatchObject({ title: "Workspace switch stalls after host wake" });

    expect(() => decodeDraft({ title: "   ", summary: "Valid summary" })).toThrow();
    expect(() => decodeDraft({ title: "Valid title", summary: "" })).toThrow();
  });
});
