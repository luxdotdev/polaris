import { describe, expect, test } from "bun:test";
import { verifyProofOfWork } from "@polaris/telemetry/identity";
import {
  feedbackPowInput,
  feedbackStatementBinding,
  diagnosticsStatementBinding,
  solveDiagnosticsBundleProofOfWork,
  verifyDiagnosticsBundleProofOfWork,
  solveFeedbackProofOfWork,
  verifyFeedbackProofOfWork,
  type FeedbackPowPayload,
} from "./pow.ts";
import { DiagnosticsBundleId, type FeedbackRequest } from "./schema.ts";

const challenge = "source-bound challenge";

test("diagnostics proof binds the exact hash and length independently of the Feedback proof", async () => {
  const ref = {
    bundleId: DiagnosticsBundleId.make("a".repeat(32)),
    sha256Hex: "a".repeat(64),
    byteLength: 100,
  };

  const pow = await solveDiagnosticsBundleProofOfWork(ref, challenge, null);
  expect(verifyDiagnosticsBundleProofOfWork(ref, pow, challenge, null)).toBe(true);
  expect(verifyDiagnosticsBundleProofOfWork(ref, pow, "other", null)).toBe(false);
  expect(verifyDiagnosticsBundleProofOfWork(ref, pow, challenge, "aaa.bbb.ccc")).toBe(false);
  expect(diagnosticsStatementBinding(ref, challenge)).not.toBe(
    diagnosticsStatementBinding({ ...ref, byteLength: 101 }, challenge)
  );
  expect(verifyDiagnosticsBundleProofOfWork(ref, pow, challenge, null, 18)).toBe(false);
  expect(
    verifyDiagnosticsBundleProofOfWork({ ...ref, byteLength: 101 }, pow, challenge, null)
  ).toBe(false);
  expect(
    verifyDiagnosticsBundleProofOfWork({ ...ref, sha256Hex: "b".repeat(64) }, pow, challenge, null)
  ).toBe(false);
});

const payload: FeedbackPowPayload = {
  schemaVersion: 1,
  text: "Diff view stalls when expanding a generated lockfile (#25).",
  sender: { kind: "anonymous" },
  context: {
    appVersion: "0.14.0",
    channel: "stable",
    client: "desktop",
    os: "darwin",
    arch: "arm64",
    performanceClass: "mid",
    view: "review",
  },
  submittedAt: "2026-12-15T19:00:00Z",
};

const solvedPow = await solveFeedbackProofOfWork(payload, challenge);

const validRequest: FeedbackRequest = { ...payload, pow: solvedPow };

describe("Feedback proof-of-work", () => {
  test("solves and verifies using @polaris/telemetry's SHA3-256 proof-of-work", () => {
    expect(verifyFeedbackProofOfWork(validRequest, challenge)).toBe(true);
    expect(verifyProofOfWork(feedbackPowInput(payload, challenge), solvedPow)).toBe(true);
  });

  test("one statement covers just one unsigned request and challenge", () => {
    const { sender: _sender, ...unsigned } = payload;
    const binding = feedbackStatementBinding(unsigned, challenge);
    expect(binding).toMatch(/^[\w-]{43}$/);
    expect(binding).not.toBe(feedbackStatementBinding(unsigned, "other"));
    expect(binding).not.toBe(
      feedbackStatementBinding({ ...unsigned, text: "different" }, challenge)
    );
    expect(verifyFeedbackProofOfWork(validRequest, "other")).toBe(false);
  });

  test("canonicalizes object key order so JSON reserialization preserves validity", () => {
    const reordered: FeedbackRequest = {
      pow: solvedPow,
      submittedAt: payload.submittedAt,
      context: {
        view: payload.context.view,
        performanceClass: payload.context.performanceClass,
        arch: payload.context.arch,
        os: payload.context.os,
        client: payload.context.client,
        channel: payload.context.channel,
        appVersion: payload.context.appVersion,
      },
      sender: { kind: "anonymous" },
      text: payload.text,
      schemaVersion: 1,
    };

    expect(verifyFeedbackProofOfWork(reordered, challenge)).toBe(true);
  });

  test("rejects tampering with text, context, timestamp or nonce", () => {
    expect(
      verifyFeedbackProofOfWork({ ...validRequest, text: `${payload.text}!` }, challenge)
    ).toBe(false);
    expect(
      verifyFeedbackProofOfWork(
        {
          ...validRequest,
          context: { ...payload.context, view: "edit" },
        },
        challenge
      )
    ).toBe(false);
    expect(
      verifyFeedbackProofOfWork({ ...validRequest, submittedAt: "2026-12-15T19:00:01Z" }, challenge)
    ).toBe(false);
    expect(
      verifyFeedbackProofOfWork(
        {
          ...validRequest,
          pow: { ...solvedPow, nonce: solvedPow.nonce + 1 },
        },
        challenge
      )
    ).toBe(false);
  });

  test("enforces minimum difficulty and domain separation from raw telemetry proofs", () => {
    expect(verifyFeedbackProofOfWork(validRequest, challenge, solvedPow.difficultyBits + 1)).toBe(
      false
    );

    const rawBytes = new TextEncoder().encode(JSON.stringify(payload));

    expect(verifyProofOfWork(rawBytes, solvedPow)).toBe(false);
    expect(feedbackPowInput(payload, challenge)).not.toEqual(rawBytes);
  });
});
