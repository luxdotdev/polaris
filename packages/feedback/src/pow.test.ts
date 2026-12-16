import { describe, expect, test } from "bun:test";
import { verifyProofOfWork } from "@polaris/telemetry/identity";
import {
  feedbackPowInput,
  solveFeedbackProofOfWork,
  verifyFeedbackProofOfWork,
  type FeedbackPowPayload,
} from "./pow.ts";
import type { FeedbackRequest } from "./schema.ts";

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

const solvedPow = await solveFeedbackProofOfWork(payload);

const validRequest: FeedbackRequest = { ...payload, pow: solvedPow };

describe("Feedback proof-of-work", () => {
  test("solves and verifies using @polaris/telemetry's SHA3-256 proof-of-work", () => {
    expect(verifyFeedbackProofOfWork(validRequest)).toBe(true);
    expect(verifyProofOfWork(feedbackPowInput(payload), solvedPow)).toBe(true);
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

    expect(verifyFeedbackProofOfWork(reordered)).toBe(true);
  });

  test("rejects tampering with text, context, timestamp or nonce", () => {
    expect(verifyFeedbackProofOfWork({ ...validRequest, text: `${payload.text}!` })).toBe(false);
    expect(
      verifyFeedbackProofOfWork({
        ...validRequest,
        context: { ...payload.context, view: "edit" },
      })
    ).toBe(false);
    expect(
      verifyFeedbackProofOfWork({ ...validRequest, submittedAt: "2026-12-15T19:00:01Z" })
    ).toBe(false);
    expect(
      verifyFeedbackProofOfWork({
        ...validRequest,
        pow: { ...solvedPow, nonce: solvedPow.nonce + 1 },
      })
    ).toBe(false);
  });

  test("enforces minimum difficulty and domain separation from raw telemetry proofs", () => {
    expect(verifyFeedbackProofOfWork(validRequest, solvedPow.difficultyBits + 1)).toBe(false);

    const rawBytes = new TextEncoder().encode(JSON.stringify(payload));

    expect(verifyProofOfWork(rawBytes, solvedPow)).toBe(false);
    expect(feedbackPowInput(payload)).not.toEqual(rawBytes);
  });
});
