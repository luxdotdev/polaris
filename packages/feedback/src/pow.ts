import { sha256 } from "@noble/hashes/sha2.js";
import { solveProofOfWork, verifyProofOfWork } from "@polaris/telemetry/identity";
import { Predicate, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { FEEDBACK_POW_DIFFICULTY_BITS, FEEDBACK_POW_DOMAIN } from "./constants.ts";
import type { DiagnosticsBundleRef, FeedbackProofOfWork, FeedbackRequest } from "./schema.ts";

const encoder = new TextEncoder();

/** GET the Feedback base URL once per send, then echo this opaque value in Feedback-Challenge on both POSTs. */
export const decodeFeedbackChallenge = Schema.decodeUnknownSync(
  Schema.Struct({
    challenge: Schema.String.check(Schema.isPattern(/^\d{13}\.[0-9a-f]{32}\.[0-9a-f]{64}$/)),
  }),
  { onExcessProperty: "error" }
);

export type FeedbackPowPayload = Omit<FeedbackRequest, "pow">;

type Unsigned = Omit<FeedbackPowPayload, "sender">;

function input(domain: string, challenge: string, payload: Schema.Json) {
  const json = JSON.stringify(payload, (_key, value: Schema.Json) => {
    if (!Predicate.isObject(value) || Array.isArray(value)) return value;

    return Object.fromEntries(
      Object.entries(value).sort(([left], [right]) => Number(left > right) - Number(left < right))
    );
  });

  return encoder.encode(`${domain}\0${challenge}\0${json}`);
}

function bundle({ bundleId, sha256Hex, byteLength }: DiagnosticsBundleRef) {
  return { bundleId, sha256Hex, byteLength };
}

/**
 * Pass the result to accounts.statementFor(accountId, binding), not the device's relay key.
 * The Account Server signs this one-request commitment in cnf.noiseKey. Build the unsigned
 * request first (including submittedAt and any diagnostics), then add the JWT and solve the PoW.
 */
export function feedbackStatementBinding(payload: Unsigned, challenge: string) {
  return Base64Url.encode(sha256(input("polaris.feedback.statement.v1", challenge, payload)));
}

/** Request a separate Account statement for the upload, using the exact UTF-8 body digest. */
export function diagnosticsStatementBinding(ref: DiagnosticsBundleRef, challenge: string) {
  return Base64Url.encode(
    sha256(input("polaris.feedback.diagnostics.statement.v1", challenge, bundle(ref)))
  );
}

function bundleInput(ref: DiagnosticsBundleRef, challenge: string, statement: string | null) {
  return input("polaris.feedback.diagnostics.pow.v1", challenge, { ...bundle(ref), statement });
}

export const solveDiagnosticsBundleProofOfWork = (
  ref: DiagnosticsBundleRef,
  challenge: string,
  statement: string | null,
  difficultyBits = FEEDBACK_POW_DIFFICULTY_BITS,
  signal?: AbortSignal
) => solveProofOfWork(bundleInput(ref, challenge, statement), difficultyBits, signal);

export const verifyDiagnosticsBundleProofOfWork = (
  ref: DiagnosticsBundleRef,
  pow: FeedbackProofOfWork,
  challenge: string,
  statement: string | null,
  minDifficultyBits = FEEDBACK_POW_DIFFICULTY_BITS
) =>
  pow.difficultyBits >= minDifficultyBits &&
  verifyProofOfWork(bundleInput(ref, challenge, statement), pow);

export const feedbackPowInput = (payload: FeedbackPowPayload, challenge: string): Uint8Array =>
  input(FEEDBACK_POW_DOMAIN, challenge, payload);

export const solveFeedbackProofOfWork = (
  payload: FeedbackPowPayload,
  challenge: string,
  difficultyBits = FEEDBACK_POW_DIFFICULTY_BITS,
  signal?: AbortSignal
): Promise<FeedbackProofOfWork> =>
  solveProofOfWork(feedbackPowInput(payload, challenge), difficultyBits, signal);

export const verifyFeedbackProofOfWork = (
  request: FeedbackRequest,
  challenge: string,
  minDifficultyBits = FEEDBACK_POW_DIFFICULTY_BITS
): boolean => {
  if (request.pow.difficultyBits < minDifficultyBits) return false;
  const { pow, ...payload } = request;

  return verifyProofOfWork(feedbackPowInput(payload, challenge), pow);
};
