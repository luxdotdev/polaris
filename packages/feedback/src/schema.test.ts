import { describe, expect, test } from "bun:test";
import { Effect, Layer, Match, Schema, type SchemaAST } from "effect";
import { FEEDBACK_MAX_DIAGNOSTICS_BYTES, FEEDBACK_TEXT_MAX_LENGTH } from "./constants.ts";
import { CrashSignature } from "./crashSignature.ts";
import {
  DiagnosticsBundleId,
  FeedbackAccepted,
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
import { FeedbackSenderService } from "./sender.ts";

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
    const anon = decodeFeedbackRequestJson(JSON.stringify(baseRequest));

    expect(anon).toEqual(baseRequest);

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

    const decoded = decodeFeedbackRequestJson(JSON.stringify(accountRequest));

    expect(decoded).toEqual(accountRequest);
  });

  test("enforces text bounds (1..4000 chars) and rejects whitespace-only text", () => {
    expect(decodeFeedbackRequest({ ...baseRequest, text: "a" }).text).toBe("a");
    expect(
      decodeFeedbackRequest({ ...baseRequest, text: "x".repeat(FEEDBACK_TEXT_MAX_LENGTH) }).text
    ).toHaveLength(FEEDBACK_TEXT_MAX_LENGTH);

    for (const invalidText of ["", "   \n\t  ", "x".repeat(FEEDBACK_TEXT_MAX_LENGTH + 1)]) {
      expect(() => decodeFeedbackRequest({ ...baseRequest, text: invalidText })).toThrow();
    }
  });

  test("keeps anonymous senders strictly free of identity fields", () => {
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

  test("rejects invalid context values, timestamps and oversized diagnostics references", () => {
    for (const invalid of [
      { ...baseRequest, submittedAt: "2026-02-31T00:00:00Z" },
      { ...baseRequest, submittedAt: "not-a-date" },
      { ...baseRequest, context: { ...baseContext, appVersion: "v1.0.0" } },
      { ...baseRequest, context: { ...baseContext, view: "unknown-view" } },
      { ...baseRequest, context: { ...baseContext, os: "solaris" } },
      {
        ...baseRequest,
        diagnostics: {
          bundleId: "0123456789abcdef0123456789abcdef",
          sha256Hex: VALID_SHA256,
          byteLength: FEEDBACK_MAX_DIAGNOSTICS_BYTES + 1,
        },
      },
    ]) {
      expect(() => decodeFeedbackRequest(invalid)).toThrow();
    }
  });

  test("decodes DiagnosticsBundle and rejects undeclared fields", () => {
    const bundle = {
      schemaVersion: 1 as const,
      logTail: ["2026-12-15T18:29:59Z daemon reconnected"],
      recentCrashSignatures: [VALID_CRASH_SIGNATURE],
    };

    expect(decodeDiagnosticsBundle(bundle)).toEqual(bundle);
    expect(() =>
      decodeDiagnosticsBundle({ ...bundle, installationId: "191fde5f4722ef0743d1b6afc9feed70" })
    ).toThrow();
  });
});

describe("Feedback responses and FeedbackSender interface", () => {
  test("decodes accepted response and maps every typed wire error to its Effect TaggedError", () => {
    const accepted = decodeFeedbackAccepted({ id: "fb_01jfeedbacktest0001" });

    expect(accepted).toEqual({ id: FeedbackId.make("fb_01jfeedbacktest0001") });
    expect(decodeFeedbackWireResponse(accepted)).toEqual(accepted);

    const rateLimited = feedbackErrorFromBody(
      Schema.decodeUnknownSync(
        Schema.Struct({
          code: Schema.Literal("rate_limited"),
          error: Schema.String,
          fix: Schema.String,
          retryAfterSeconds: Schema.Int,
        })
      )({
        code: "rate_limited",
        error: "Too many feedback submissions.",
        fix: "Wait and try again.",
        retryAfterSeconds: 1800,
      })
    );

    expect(rateLimited).toBeInstanceOf(FeedbackRateLimitedError);
    expect(rateLimited).toMatchObject({ retryAfterSeconds: 1800 });

    const tooLong = feedbackErrorFromBody({
      code: "too_long",
      error: "Feedback exceeds 4,000 characters.",
      fix: "Shorten the message.",
      maxLength: FEEDBACK_TEXT_MAX_LENGTH,
    });

    expect(tooLong).toBeInstanceOf(FeedbackTooLongError);

    const badProof = feedbackErrorFromBody({
      code: "bad_proof",
      error: "Proof of work failed.",
      fix: "Solve a fresh proof.",
      requiredDifficultyBits: 19,
    });

    expect(badProof).toBeInstanceOf(FeedbackBadProofError);
    expect(badProof).toMatchObject({ requiredDifficultyBits: 19 });

    const invalid = feedbackErrorFromBody({
      code: "invalid",
      error: "Account statement expired.",
      fix: "Refresh the statement.",
      field: "sender",
    });

    expect(invalid).toBeInstanceOf(FeedbackInvalidError);
    expect(invalid).toMatchObject({ field: "sender" });

    const unavailable = feedbackErrorFromBody({
      code: "unavailable",
      error: "Service temporarily unavailable.",
      fix: "Try again shortly.",
      retryAfterSeconds: 60,
    });

    expect(unavailable).toBeInstanceOf(FeedbackUnavailableError);
  });

  test("FeedbackSenderService provides a typed Effect boundary for callers", async () => {
    const fakeLayer = Layer.succeed(FeedbackSenderService, {
      send: (request) =>
        request.text.includes("limit")
          ? Effect.fail(
              new FeedbackRateLimitedError({
                retryAfterSeconds: 120,
                message: "Rate limited",
              })
            )
          : Effect.succeed(
              Schema.decodeUnknownSync(FeedbackAccepted)({ id: "fb_01jfeedbacktest0002" })
            ),
    });

    const ok = await Effect.runPromise(
      Effect.gen(function* () {
        const sender = yield* FeedbackSenderService;

        return yield* sender.send(baseRequest);
      }).pipe(Effect.provide(fakeLayer))
    );

    expect(ok.id).toBe(FeedbackId.make("fb_01jfeedbacktest0002"));

    const err = await Effect.runPromise(
      Effect.gen(function* () {
        const sender = yield* FeedbackSenderService;

        return yield* Effect.flip(sender.send({ ...baseRequest, text: "hit limit" }));
      }).pipe(Effect.provide(fakeLayer))
    );

    expect(err).toBeInstanceOf(FeedbackRateLimitedError);
  });
});
