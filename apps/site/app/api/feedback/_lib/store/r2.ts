import { AwsClient } from "aws4fetch";
import { readWithTriage } from "./triage";

const MAX_LIST_PAGES = 100;

const KEY_RE = /^[a-zA-Z0-9_/-]+\.json$/;

const PREFIX_RE = /^[a-zA-Z0-9_/-]+\/$/;

export interface FeedbackBucket {
  get(key: string): Promise<{ text: string; etag: string; uploadedAt: string } | null>;
  getRaw?: FeedbackBucket["get"];
  put(key: string, text: string, condition: "create" | { etag: string }): Promise<boolean>;
}

export interface FeedbackListBucket extends FeedbackBucket {
  list(prefix: string): Promise<readonly string[]>;
}

export type ListObjectsV2Page = {
  readonly keys: readonly string[];
  readonly nextContinuationToken: string | null;
};

function namedXmlEntity(name: string | undefined, fallback: string): string {
  switch (name) {
    case "amp":
      return "&";
    case "lt":
      return "<";
    case "gt":
      return ">";
    case "quot":
      return '"';
    case "apos":
      return "'";
    default:
      return fallback;
  }
}

function decodeXml(value: string): string {
  return value.replaceAll(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g,
    (match: string, dec?: string, hex?: string, named?: string) => {
      if (dec) return String.fromCodePoint(Number.parseInt(dec, 10));

      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));

      return namedXmlEntity(named, match);
    }
  );
}

/** Parses S3 ListObjectsV2 XML keys and continuation state without external XML dependencies. */
export function parseListObjectsV2Xml(xml: string): ListObjectsV2Page {
  const keys: string[] = [];

  for (const match of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) {
    const raw = match[1];

    if (raw) keys.push(decodeXml(raw));
  }

  const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
  const tokenMatch = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/);

  return {
    keys,
    nextContinuationToken: truncated && tokenMatch?.[1] ? decodeXml(tokenMatch[1]) : null,
  };
}

export function feedbackBucket(
  env: Readonly<Record<string, string | undefined>> = process.env
): FeedbackListBucket {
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

  const baseUrl = `https://${account}.r2.cloudflarestorage.com/${bucket}`;

  const send = async (key: string, init: RequestInit) => {
    if (!KEY_RE.test(key)) throw new Error("Invalid Feedback key");
    const signed = await client.sign(`${baseUrl}/${key}`, init);

    return fetch(signed, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
  };

  const getRaw: FeedbackBucket["get"] = async (key) => {
    const response = await send(key, { method: "GET" });

    if (response.status === 404) return null;
    const etag = response.headers.get("etag");
    const modified = response.headers.get("last-modified");

    if (!response.ok || !etag || !modified) throw new Error("Feedback read failed");

    return { text: await response.text(), etag, uploadedAt: new Date(modified).toISOString() };
  };

  return {
    getRaw,
    get: (key) => readWithTriage(getRaw, key),
    async put(key, body, condition) {
      const headers = new Headers({ "content-type": "application/json" });

      if (condition === "create") headers.set("if-none-match", "*");
      else headers.set("if-match", condition.etag);
      const response = await send(key, { method: "PUT", headers, body });

      if (response.status === 412) return false;

      if (!response.ok) throw new Error("Feedback write failed");

      return true;
    },
    async list(prefix) {
      if (!PREFIX_RE.test(prefix)) throw new Error("Invalid Feedback prefix");
      const all: string[] = [];
      let token: string | null = null;

      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const params = new URLSearchParams({ "list-type": "2", prefix });

        if (token) params.set("continuation-token", token);
        const signed = await client.sign(`${baseUrl}?${params.toString()}`, { method: "GET" });

        const response = await fetch(signed, {
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
        });

        if (!response.ok) throw new Error("Feedback list failed");
        const parsed = parseListObjectsV2Xml(await response.text());

        for (const key of parsed.keys) {
          if (KEY_RE.test(key)) all.push(key);
        }

        if (!parsed.nextContinuationToken) return all;
        token = parsed.nextContinuationToken;
      }

      throw new Error("Feedback list exceeded page limit");
    },
  };
}
