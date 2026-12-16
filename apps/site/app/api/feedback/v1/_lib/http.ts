import { FEEDBACK_POW_DIFFICULTY_BITS, type FeedbackErrorBody } from "@polaris/feedback";

export function failure(status: number, body: FeedbackErrorBody) {
  const headers = new Headers({ "cache-control": "no-store" });

  if ("retryAfterSeconds" in body) headers.set("retry-after", String(body.retryAfterSeconds));

  return Response.json(body, { status, headers });
}

export const invalid = () =>
  failure(400, {
    code: "invalid",
    error: "Invalid Feedback request.",
    fix: "Check the request fields and Account statement.",
  });

export const badProof = () =>
  failure(400, {
    code: "bad_proof",
    error: "Invalid Feedback proof.",
    fix: "Solve a new proof for this request.",
    requiredDifficultyBits: FEEDBACK_POW_DIFFICULTY_BITS,
  });

export const unavailable = () =>
  failure(503, {
    code: "unavailable",
    error: "Feedback is unavailable.",
    fix: "Try again in a minute.",
    retryAfterSeconds: 60,
  });

export const tooLong = (maxLength: number) =>
  failure(413, {
    code: "too_long",
    error: "Feedback exceeds the size limit.",
    fix: "Send a smaller request.",
    maxLength,
  });

export async function readBody(request: Request, limit: number) {
  if (Number(request.headers.get("content-length")) > limit) return tooLong(limit);
  const reader = request.body?.getReader();

  if (!reader) return invalid();
  let length = 0;
  let text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

  try {
    for (;;) {
      const chunk = await reader.read();

      if (chunk.done) return { text: text + decoder.decode(), length };
      length += chunk.value.byteLength;

      if (length > limit) return tooLong(limit);
      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch {
    return invalid();
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
