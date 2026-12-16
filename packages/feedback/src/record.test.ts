import { describe, expect, test } from "bun:test";
import { PersonId } from "@polaris/protocol";
import { CrashSignature } from "./crashSignature.ts";
import {
  decodeFeedbackRecord,
  decodeFeedbackRecordJson,
  feedbackAccountIndexR2Key,
  feedbackDiagnosticsExpiresAt,
  feedbackDiagnosticsR2Key,
  feedbackRecordExpiresAt,
  feedbackRecordR2Key,
  type FeedbackRecord,
} from "./record.ts";
import { DiagnosticsBundleId, FeedbackId } from "./schema.ts";

const RECEIVED_AT = "2026-12-15T18:30:00.000Z";

const FEEDBACK_ID = FeedbackId.make("fb_01jfeedbackrec0001");

const BUNDLE_ID = DiagnosticsBundleId.make("0123456789abcdef0123456789abcdef");

const CRASH_SIG = CrashSignature.make("7f3ac21e0123456789abcdef01234567");

const baseRecord: FeedbackRecord = {
  schemaVersion: 1,
  id: FEEDBACK_ID,
  receivedAt: RECEIVED_AT,
  expiresAt: feedbackRecordExpiresAt(RECEIVED_AT),
  status: "filed",
  text: "Daemon crashed when reconnecting after sleep.",
  sender: {
    kind: "account",
    personId: PersonId.make("person_42"),
    login: "octocat",
    name: "The Octocat",
    email: "octocat@example.com",
  },
  context: {
    appVersion: "0.14.0",
    channel: "stable",
    client: "desktop",
    os: "darwin",
    arch: "arm64",
    performanceClass: "high",
    view: "orchestrate",
  },
  crashSignature: CRASH_SIG,
  diagnostics: {
    bundleId: BUNDLE_ID,
    r2Key: feedbackDiagnosticsR2Key(RECEIVED_AT, BUNDLE_ID),
    sha256Hex: "b".repeat(64),
    byteLength: 4096,
    expiresAt: feedbackDiagnosticsExpiresAt(RECEIVED_AT),
  },
  classification: {
    kind: "Crash",
    severity: "high",
    spam: false,
    area: "Daemon",
    confidence: 0.96,
  },
  issueDraft: {
    title: "Daemon crashes on reconnect after sleep",
    summary: "Crash reported with signature 7F3A·C21E during reconnect.",
  },
  linear: {
    issueId: "ENG-1701",
    issueUrl: "https://linear.app/luxdev/issue/ENG-1701",
    duplicateOf: "ENG-1680",
    duplicateMatch: "crash-signature",
    labels: ["Daemon", "Crash", "Feedback"],
    filedAt: "2026-12-15T18:30:12.000Z",
  },
};

describe("Stored FeedbackRecord (R2)", () => {
  test("round-trips filed account records and anonymous digest-only records", () => {
    expect(decodeFeedbackRecordJson(JSON.stringify(baseRecord))).toEqual(baseRecord);

    const anonymousPraise: FeedbackRecord = {
      ...baseRecord,
      status: "classified",
      sender: { kind: "anonymous" },
      crashSignature: null,
      diagnostics: null,
      classification: { kind: "Praise", severity: "low", spam: false, area: null },
      issueDraft: null,
      linear: null,
    };

    expect(decodeFeedbackRecordJson(JSON.stringify(anonymousPraise))).toEqual(anonymousPraise);
  });

  test("rejects mismatched duplicate metadata, raw JWTs, Installation IDs and bad R2 keys", () => {
    for (const invalid of [
      { ...baseRecord, installationId: "191fde5f4722ef0743d1b6afc9feed70" },
      { ...baseRecord, sender: { ...baseRecord.sender, statement: "a.b.c" } },
      {
        ...baseRecord,
        diagnostics: { ...baseRecord.diagnostics, recentCrashSignatures: [CRASH_SIG] },
      },
      {
        ...baseRecord,
        linear: { ...baseRecord.linear, duplicateOf: "ENG-1680", duplicateMatch: null },
      },
      {
        ...baseRecord,
        linear: { ...baseRecord.linear, duplicateOf: null, duplicateMatch: "semantic" },
      },
      {
        ...baseRecord,
        diagnostics: { ...baseRecord.diagnostics, r2Key: "../escape.json" },
      },
    ]) {
      expect(() => decodeFeedbackRecord(invalid)).toThrow();
    }
  });

  test("builds date-partitioned R2 keys and 180-day / 30-day retention expiries", () => {
    expect(feedbackRecordR2Key(RECEIVED_AT, FEEDBACK_ID)).toBe(
      "feedback/v1/2026/12/15/fb_01jfeedbackrec0001.json"
    );
    expect(feedbackDiagnosticsR2Key(RECEIVED_AT, BUNDLE_ID)).toBe(
      `diagnostics/v1/2026/12/15/${BUNDLE_ID}.json`
    );
    expect(feedbackAccountIndexR2Key(PersonId.make("person_42"), FEEDBACK_ID)).toBe(
      "by-account/v1/person_42/fb_01jfeedbackrec0001.json"
    );
    expect(feedbackRecordExpiresAt("2026-01-01T00:00:00Z")).toBe("2026-06-30T00:00:00.000Z");
    expect(feedbackDiagnosticsExpiresAt("2026-01-01T00:00:00Z")).toBe("2026-01-31T00:00:00.000Z");
  });
});
