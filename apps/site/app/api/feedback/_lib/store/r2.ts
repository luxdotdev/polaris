import { AwsClient } from "aws4fetch";

export interface FeedbackBucket {
  get(key: string): Promise<{ text: string; etag: string; uploadedAt: string } | null>;
  put(key: string, text: string, condition: "create" | { etag: string }): Promise<boolean>;
}

export function feedbackBucket(
  env: Readonly<Record<string, string | undefined>> = process.env
): FeedbackBucket {
  const account = env.FEEDBACK_R2_ACCOUNT_ID?.trim() ?? "";
  const bucket = env.FEEDBACK_R2_BUCKET?.trim() ?? "";
  const accessKeyId = env.FEEDBACK_R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.FEEDBACK_R2_SECRET_ACCESS_KEY?.trim();

  if (
    !/^[a-f0-9]{32}$/.test(account) ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    bucket === env.TELEMETRY_R2_BUCKET?.trim() ||
    !accessKeyId ||
    !secretAccessKey
  )
    throw new Error("Feedback storage not configured");

  const client = new AwsClient({
    service: "s3",
    region: "auto",
    accessKeyId,
    secretAccessKey,
    retries: 0,
  });

  const send = async (key: string, init: RequestInit) => {
    if (!/^[a-zA-Z0-9_/-]+\.json$/.test(key)) throw new Error("Invalid Feedback key");

    const signed = await client.sign(
      `https://${account}.r2.cloudflarestorage.com/${bucket}/${key}`,
      init
    );

    return fetch(signed, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
  };

  return {
    async get(key) {
      const response = await send(key, { method: "GET" });

      if (response.status === 404) return null;
      const etag = response.headers.get("etag");
      const modified = response.headers.get("last-modified");

      if (!response.ok || !etag || !modified) throw new Error("Feedback read failed");

      return { text: await response.text(), etag, uploadedAt: new Date(modified).toISOString() };
    },
    async put(key, body, condition) {
      const headers = new Headers({ "content-type": "application/json" });

      if (condition === "create") headers.set("if-none-match", "*");
      else headers.set("if-match", condition.etag);
      const response = await send(key, { method: "PUT", headers, body });

      if (response.status === 412) return false;

      if (!response.ok) throw new Error("Feedback write failed");

      return true;
    },
  };
}
