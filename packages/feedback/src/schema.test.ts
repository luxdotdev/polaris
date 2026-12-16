import { describe, expect, test } from "bun:test";
import { Match, type SchemaAST } from "effect";
import { CrashSignature } from "./crashSignature.ts";
import {
  DiagnosticsBundleId,
  FeedbackBadProofError,
  FeedbackId,
  FeedbackInvalidError,
  FeedbackRateLimitedError,
  FeedbackRequest,
  FeedbackTooLongError,
  FeedbackUnavailableError,
  decodeDiagnosticsBundle,
  decodeFeedbackAccepted,
  decodeFeedbackRequest,
  decodeFeedbackRequestJson,
  decodeFeedbackWireResponse,
  feedbackErrorFromBody,
  type FeedbackRequest as FeedbackRequestType,
} from "./schema.ts";

const VALID_JWT = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJwZXJzb25fMSJ9.c2lnbmF0dXJl";

const VALID_SHA256 = "a".repeat(64);

const VALID_CRASH_SIGNATURE = CrashSignature.make("7f3ac21e0123456789abcdef01234567");

const baseContext = {
  appVersion: "0.14.0",
  channel: "stable",
  client: "desktop",
  os: "darwin",
  arch: "arm64",
  performanceClass: "high",
  view: "orchestrate",
} as const;

const baseRequest: FeedbackRequestType = {
  schemaVersion: 1,
  text: "Switching workspaces after sleep takes several seconds.",
  sender: { kind: "anonymous" },
  context: baseContext,
  submittedAt: "2026-12-15T18:30:00Z",
  pow: { nonce: 12345, difficultyBits: 17 },
};

describe("FeedbackRequest schema", () => {
  test("round-trips anonymous and Account-signed requests with optional crash and diagnostics", () => {
    expect(decodeFeedbackRequestJson(JSON.stringify(baseRequest))).toEqual(baseRequest);

    const accountRequest = {
      ...baseRequest,
      sender: { kind: "account" as const, statement: VALID_JWT },
      crashSignature: VALID_CRASH_SIGNATURE,
      diagnostics: {
        bundleId: DiagnosticsBundleId.make("0123456789abcdef0123456789abcdef"),
        sha256Hex: VALID_SHA256,
        byteLength: 2048,
        recentCrashSignatures: [VALID_CRASH_SIGNATURE],
      },
    };

    expect(decodeFeedbackRequestJson(JSON.stringify(accountRequest))).toEqual(accountRequest);
  });

  test("enforces ADR 0145 text bounds (1..4000 chars) and rejects whitespace-only text", () => {
    expect(decodeFeedbackRequest({ ...baseRequest, text: "a" }).text).toBe("a");
    expect(decodeFeedbackRequest({ ...baseRequest, text: "x".repeat(4_000) }).text).toHaveLength(
      4_000
    );

    for (const invalidText of ["", "   \n\t  ", "x".repeat(4_001)]) {
      expect(() => decodeFeedbackRequest({ ...baseRequest, text: invalidText })).toThrow();
    }
  });

  test("keeps anonymous senders strictly free of identity fields and validates Account JWT shape", () => {
    for (const badSender of [
      { kind: "anonymous", personId: "person_1" },
      { kind: "anonymous", login: "octocat" },
      { kind: "anonymous", email: "octocat@example.com" },
      { kind: "anonymous", statement: VALID_JWT },
      { kind: "account" },
      { kind: "account", statement: "not-a-jwt" },
      { kind: "account", statement: VALID_JWT, login: "octocat" },
    ]) {
      expect(() => decodeFeedbackRequest({ ...baseRequest, sender: badSender })).toThrow();
    }
  });

  test("never declares or accepts an Installation ID anywhere in the request schema", () => {
    const propertyNames = new Set<string>();

    const walk = (node: SchemaAST.AST, seen: Set<SchemaAST.AST>): void => {
      if (seen.has(node)) return;
      seen.add(node);

      Match.value(node).pipe(
        Match.tag("Objects", (obj) => {
          for (const sig of obj.propertySignatures) {
            propertyNames.add(String(sig.name));
            walk(sig.type, seen);
          }
        }),
        Match.tag("Union", (union) => {
          for (const member of union.types) walk(member, seen);
        }),
        Match.tag("Arrays", (arr) => {
          for (const el of arr.elements) walk(el, seen);

          for (const rest of arr.rest) walk(rest, seen);
        }),
        Match.orElse(() => {})
      );
    };

    walk(FeedbackRequest.ast, new Set());

    expect(propertyNames.has("installationId")).toBe(false);
    expect(propertyNames.has("installation_id")).toBe(false);

    const fakeId = "191fde5f4722ef0743d1b6afc9feed70";

    for (const withInstallationId of [
      { ...baseRequest, installationId: fakeId },
      { ...baseRequest, sender: { kind: "anonymous", installationId: fakeId } },
      { ...baseRequest, context: { ...baseContext, installationId: fakeId } },
      {
        ...baseRequest,
        diagnostics: {
          bundleId: "0123456789abcdef0123456789abcdef",
          sha256Hex: VALID_SHA256,
          byteLength: 512,
          installationId: fakeId,
        },
      },
    ]) {
      expect(() => decodeFeedbackRequest(withInstallationId)).toThrow();
    }
  });

  test("validates real UTC calendar timestamps, context values, and diagnostics reference bounds", () => {
    for (const validTimestamp of [
      "2024-02-29T00:00:00Z",
      "2026-12-15T18:30:00.5Z",
      "2026-12-15T18:30:00.50Z",
      "2026-12-15T18:30:00.500Z",
    ]) {
      expect(
        decodeFeedbackRequest({ ...baseRequest, submittedAt: validTimestamp }).submittedAt
      ).toBe(validTimestamp);
    }

    for (const invalid of [
      { ...baseRequest, schemaVersion: 2 },
      { ...baseRequest, submittedAt: "2026-02-29T00:00:00Z" },
      { ...baseRequest, submittedAt: "2026-02-31T00:00:00Z" },
      { ...baseRequest, submittedAt: "2026-04-31T00:00:00Z" },
      { ...baseRequest, submittedAt: "2026-12-15T18:30:00+00:00" },
      { ...baseRequest, submittedAt: "2026-12-15T18:30:00.1234Z" },
      { ...baseRequest, submittedAt: "not-a-date" },
      { ...baseRequest, context: { ...baseContext, appVersion: "v1.0.0" } },
      { ...baseRequest, context: { ...baseContext, view: "unknown-view" } },
      { ...baseRequest, context: { ...baseContext, os: "solaris" } },
      {
        ...baseRequest,
        diagnostics: {
          bundleId: "0123456789abcdef0123456789abcdef",
          sha256Hex: VALID_SHA256,
          byteLength: 0,
        },
      },
      {
        ...baseRequest,
        diagnostics: {
          bundleId: "0123456789abcdef0123456789abcdef",
          sha256Hex: VALID_SHA256,
          byteLength: 2 * 1024 * 1024 + 1,
        },
      },
      {
        ...baseRequest,
        diagnostics: {
          bundleId: "0123456789abcdef0123456789abcdef",
          sha256Hex: "A".repeat(64),
          byteLength: 512,
        },
      },
    ]) {
      expect(() => decodeFeedbackRequest(invalid)).toThrow();
    }
  });

  test("decodes DiagnosticsBundle and enforces line count, line length, and strict keys", () => {
    const bundle = {
      schemaVersion: 1 as const,
      logTail: ["2026-12-15T18:29:59Z daemon reconnected"],
      recentCrashSignatures: [VALID_CRASH_SIGNATURE],
    };

    expect(decodeDiagnosticsBundle(bundle)).toEqual(bundle);

    for (const invalidBundle of [
      { ...bundle, installationId: "191fde5f4722ef0743d1b6afc9feed70" },
      { ...bundle, logTail: Array.from({ length: 501 }, () => "line") },
      { ...bundle, logTail: ["x".repeat(2_001)] },
      { ...bundle, recentCrashSignatures: Array.from({ length: 17 }, () => VALID_CRASH_SIGNATURE) },
    ]) {
      expect(() => decodeDiagnosticsBundle(invalidBundle)).toThrow();
    }
  });
});

describe("Feedback wire responses and error mapping", () => {
  test("decodes valid accepted and wire error responses and rejects malformed payloads", () => {
    const accepted = decodeFeedbackAccepted({ id: "fb_01jfeedbacktest0001" });

    expect(accepted).toEqual({ id: FeedbackId.make("fb_01jfeedbacktest0001") });
    expect(decodeFeedbackWireResponse(accepted)).toEqual(accepted);

    const wireError = decodeFeedbackWireResponse({
      code: "rate_limited",
      error: "Too many feedback submissions.",
      fix: "Wait and try again.",
      retryAfterSeconds: 1800,
    });

    expect(wireError).toEqual({
      code: "rate_limited",
      error: "Too many feedback submissions.",
      fix: "Wait and try again.",
      retryAfterSeconds: 1800,
    });

    for (const malformed of [
      { id: "short" },
      { id: "fb_01jfeedbacktest0001", extra: true },
      { code: "unknown_code", error: "Nope", fix: "Try again" },
      { code: "rate_limited", error: "Limit", fix: "Wait", retryAfterSeconds: -1 },
      { code: "invalid", error: "Bad", fix: "Fix", unexpected: 1 },
    ]) {
      expect(() => decodeFeedbackWireResponse(malformed)).toThrow();
    }
  });

  test("maps every FeedbackErrorBody variant to its TaggedError with optional fields preserved", () => {
    expect(
      feedbackErrorFromBody({
        code: "rate_limited",
        error: "Too many feedback submissions.",
        fix: "Wait and try again.",
        retryAfterSeconds: 1800,
      })
    ).toEqual(
      new FeedbackRateLimitedError({
        retryAfterSeconds: 1800,
        message: "Too many feedback submissions.",
      })
    );

    expect(
      feedbackErrorFromBody({
        code: "too_long",
        error: "Feedback exceeds 4,000 characters.",
        fix: "Shorten the message.",
        maxLength: 4_000,
      })
    ).toEqual(
      new FeedbackTooLongError({
        maxLength: 4_000,
        message: "Feedback exceeds 4,000 characters.",
      })
    );

    expect(
      feedbackErrorFromBody({
        code: "bad_proof",
        error: "Proof of work failed.",
        fix: "Solve a fresh proof.",
        requiredDifficultyBits: 19,
      })
    ).toEqual(
      new FeedbackBadProofError({
        requiredDifficultyBits: 19,
        message: "Proof of work failed.",
      })
    );

    const badProofPlain = feedbackErrorFromBody({
      code: "bad_proof",
      error: "Proof of work failed.",
      fix: "Solve a fresh proof.",
    });

    expect(badProofPlain).toEqual(new FeedbackBadProofError({ message: "Proof of work failed." }));
    expect("requiredDifficultyBits" in badProofPlain).toBe(false);

    expect(
      feedbackErrorFromBody({
        code: "invalid",
        error: "Account statement expired.",
        fix: "Refresh the statement.",
        field: "sender",
      })
    ).toEqual(
      new FeedbackInvalidError({
        field: "sender",
        message: "Account statement expired.",
      })
    );

    const invalidPlain = feedbackErrorFromBody({
      code: "invalid",
      error: "Invalid JSON.",
      fix: "Check request body.",
    });

    expect(invalidPlain).toEqual(new FeedbackInvalidError({ message: "Invalid JSON." }));
    expect("field" in invalidPlain).toBe(false);

    expect(
      feedbackErrorFromBody({
        code: "unavailable",
        error: "Service temporarily unavailable.",
        fix: "Try again shortly.",
        retryAfterSeconds: 60,
      })
    ).toEqual(
      new FeedbackUnavailableError({
        retryAfterSeconds: 60,
        message: "Service temporarily unavailable.",
      })
    );

    const unavailablePlain = feedbackErrorFromBody({
      code: "unavailable",
      error: "Service temporarily unavailable.",
      fix: "Try again shortly.",
    });

    expect(unavailablePlain).toEqual(
      new FeedbackUnavailableError({ message: "Service temporarily unavailable." })
    );
    expect("retryAfterSeconds" in unavailablePlain).toBe(false);
  });
});
