/**
 * Proof-of-work helpers for `POST /api/feedback/v1` (ADR 0145, ENG-1674).
 * Reuses `@polaris/telemetry`'s SHA3-256 solver and verifier with a Feedback-specific
 * domain separator and canonical payload binding.
 */
import { concatBytes } from "@noble/hashes/utils.js";
import { solveProofOfWork, verifyProofOfWork } from "@polaris/telemetry/identity";
import { Predicate, type Schema } from "effect";
import { FEEDBACK_POW_DIFFICULTY_BITS, FEEDBACK_POW_DOMAIN } from "./constants.ts";
import type { DiagnosticsBundleRef, FeedbackProofOfWork, FeedbackRequest } from "./schema.ts";

function bundleInput({ bundleId, sha256Hex, byteLength }: DiagnosticsBundleRef) {
  return encoder.encode(
    `polaris.feedback.diagnostics.pow.v1\0${JSON.stringify({ bundleId, sha256Hex, byteLength })}`
  );
}

export const solveDiagnosticsBundleProofOfWork = (
  ref: DiagnosticsBundleRef,
  difficultyBits = FEEDBACK_POW_DIFFICULTY_BITS,
  signal?: AbortSignal
) => solveProofOfWork(bundleInput(ref), difficultyBits, signal);

export const verifyDiagnosticsBundleProofOfWork = (
  ref: DiagnosticsBundleRef,
  pow: FeedbackProofOfWork,
  minDifficultyBits = FEEDBACK_POW_DIFFICULTY_BITS
) => pow.difficultyBits >= minDifficultyBits && verifyProofOfWork(bundleInput(ref), pow);

const encoder = new TextEncoder();

const POW_DOMAIN_PREFIX = encoder.encode(`${FEEDBACK_POW_DOMAIN}\0`);

/** Feedback request payload bound into the proof-of-work stamp (everything except `pow`). */
export type FeedbackPowPayload = Omit<FeedbackRequest, "pow">;

const canonicalJsonBytes = (payload: FeedbackPowPayload): Uint8Array =>
  encoder.encode(
    JSON.stringify(payload, (_key, value: Schema.Json) => {
      if (!Predicate.isObject(value) || Array.isArray(value)) return value;

      return Object.fromEntries(
        Object.entries(value).sort(([left], [right]) => Number(left > right) - Number(left < right))
      );
    })
  );

/** Canonical domain-separated bytes hashed by `@polaris/telemetry`'s SHA3-256 proof-of-work. */
export const feedbackPowInput = (payload: FeedbackPowPayload): Uint8Array =>
  concatBytes(POW_DOMAIN_PREFIX, canonicalJsonBytes(payload));

/** Solves a proof-of-work stamp bound to `payload` using `@polaris/telemetry`'s solver. */
export const solveFeedbackProofOfWork = (
  payload: FeedbackPowPayload,
  difficultyBits = FEEDBACK_POW_DIFFICULTY_BITS,
  signal?: AbortSignal
): Promise<FeedbackProofOfWork> =>
  solveProofOfWork(feedbackPowInput(payload), difficultyBits, signal);

/** Verifies `request.pow` against `request`'s canonical payload and minimum difficulty target. */
export const verifyFeedbackProofOfWork = (
  request: FeedbackRequest,
  minDifficultyBits = FEEDBACK_POW_DIFFICULTY_BITS
): boolean => {
  if (request.pow.difficultyBits < minDifficultyBits) return false;
  const { pow, ...payload } = request;

  return verifyProofOfWork(feedbackPowInput(payload), pow);
};
