import {
  DiagnosticsBundleId,
  FEEDBACK_CHALLENGE_LIFETIME_MS,
  FEEDBACK_MAX_DIAGNOSTICS_BYTES,
  FEEDBACK_MAX_REQUEST_BYTES,
  FEEDBACK_TEXT_MAX_LENGTH,
  FeedbackProofOfWork,
  decodeDiagnosticsBundle,
  decodeFeedbackRequest,
  verifyDiagnosticsBundleProofOfWork,
  verifyFeedbackProofOfWork,
} from "@polaris/feedback";
import { Schema } from "effect";
import { digest } from "../../_lib/store/bundles";
import { badProof, invalid, readBody, tooLong } from "./http";

const fields = Schema.decodeUnknownSync(
  Schema.Struct({ text: Schema.String, pow: Schema.optionalKey(Schema.Unknown) })
);

const proof = Schema.decodeUnknownSync(Schema.fromJsonString(FeedbackProofOfWork), {
  onExcessProperty: "error",
});

export async function parseFeedback(request: Request, now: number, challenge: string) {
  const body = await readBody(request, FEEDBACK_MAX_REQUEST_BYTES);

  if (body instanceof Response) return body;

  try {
    const raw: unknown = JSON.parse(body.text);
    const { text, pow } = fields(raw);

    if (text.length > FEEDBACK_TEXT_MAX_LENGTH) return tooLong(FEEDBACK_TEXT_MAX_LENGTH);

    if (!Schema.is(FeedbackProofOfWork)(pow)) return badProof();
    const data = decodeFeedbackRequest(raw);

    if (
      Math.abs(now - Date.parse(data.submittedAt)) > FEEDBACK_CHALLENGE_LIFETIME_MS ||
      !verifyFeedbackProofOfWork(data, challenge)
    )
      return badProof();

    return data;
  } catch {
    return invalid();
  }
}

export async function parseBundle(
  request: Request,
  id: string,
  challenge: string,
  statement: string | null
) {
  const body = await readBody(request, FEEDBACK_MAX_DIAGNOSTICS_BYTES);

  if (body instanceof Response) return body;
  const sha256Hex = digest(body.text);

  if (id !== sha256Hex.slice(0, 32)) return invalid();
  const ref = { bundleId: DiagnosticsBundleId.make(id), sha256Hex, byteLength: body.length };

  try {
    const stamp = proof(request.headers.get("feedback-proof"));

    if (!verifyDiagnosticsBundleProofOfWork(ref, stamp, challenge, statement)) return badProof();
  } catch {
    return badProof();
  }

  try {
    const raw: unknown = JSON.parse(body.text);
    decodeDiagnosticsBundle(raw);

    // Persist only JSON.stringify bytes from the Client, not shadowed fields in duplicate keys.
    if (JSON.stringify(raw) !== body.text) return invalid();

    return { text: body.text, ref };
  } catch {
    return invalid();
  }
}
