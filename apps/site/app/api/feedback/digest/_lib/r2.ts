import { decodeFeedbackRecordJson, type FeedbackRecord } from "@polaris/feedback";
import { AwsClient } from "aws4fetch";

const DAY_MS = 24 * 60 * 60 * 1000;

const MAX_LIST_PAGES = 100;

const READ_CONCURRENCY = 16;

const RECORD_KEY_RE = /^feedback\/v1\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9_-]+\.json$/;

const PREFIX_RE = /^feedback\/v1\/\d{4}\/\d{2}\/\d{2}\/$/;

export interface DigestStore {
  listKeys(prefix: string): Promise<readonly string[]>;
  getText(key: string): Promise<string | null>;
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

/** UTC `feedback/v1/YYYY/MM/DD/` prefixes covering `[windowStartMs, windowEndMs]`. */
export function utcDayPrefixes(windowStartMs: number, windowEndMs: number): readonly string[] {
  const prefixes: string[] = [];

  const startDay = Date.UTC(
    new Date(windowStartMs).getUTCFullYear(),
    new Date(windowStartMs).getUTCMonth(),
    new Date(windowStartMs).getUTCDate()
  );

  const endDay = Date.UTC(
    new Date(windowEndMs).getUTCFullYear(),
    new Date(windowEndMs).getUTCMonth(),
    new Date(windowEndMs).getUTCDate()
  );

  for (let day = startDay; day <= endDay; day += DAY_MS) {
    const d = new Date(day);
    const yyyy = String(d.getUTCFullYear()).padStart(4, "0");
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");

    prefixes.push(`feedback/v1/${yyyy}/${mm}/${dd}/`);
  }

  return prefixes;
}

export function feedbackDigestStore(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetcher: typeof fetch = fetch
): DigestStore | null {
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
    return null;

  const client = new AwsClient({
    service: "s3",
    region: "auto",
    accessKeyId,
    secretAccessKey,
    retries: 0,
  });

  const baseUrl = `https://${account}.r2.cloudflarestorage.com/${bucket}`;

  return {
    async listKeys(prefix) {
      if (!PREFIX_RE.test(prefix)) throw new Error("Invalid Feedback prefix");
      const all: string[] = [];
      let token: string | null = null;

      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const params = new URLSearchParams({ "list-type": "2", prefix });

        if (token) params.set("continuation-token", token);
        const signed = await client.sign(`${baseUrl}?${params.toString()}`, { method: "GET" });

        const response = await fetcher(signed, {
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
        });

        if (!response.ok) throw new Error("Feedback list failed");
        const parsed = parseListObjectsV2Xml(await response.text());

        for (const key of parsed.keys) {
          if (RECORD_KEY_RE.test(key)) all.push(key);
        }

        if (!parsed.nextContinuationToken) return all;
        token = parsed.nextContinuationToken;
      }

      throw new Error("Feedback list exceeded page limit");
    },
    async getText(key) {
      if (!RECORD_KEY_RE.test(key)) throw new Error("Invalid Feedback key");
      const signed = await client.sign(`${baseUrl}/${key}`, { method: "GET" });

      const response = await fetcher(signed, {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      });

      if (response.status === 404) return null;

      if (!response.ok) throw new Error("Feedback read failed");

      return response.text();
    },
  };
}

async function listWindowKeys(
  store: DigestStore,
  windowStartMs: number,
  windowEndMs: number
): Promise<readonly string[]> {
  const keySet = new Set<string>();

  for (const prefix of utcDayPrefixes(windowStartMs, windowEndMs)) {
    for (const key of await store.listKeys(prefix)) {
      if (RECORD_KEY_RE.test(key)) keySet.add(key);
    }
  }

  return [...keySet];
}

function parseActiveRecord(
  text: string | null,
  windowStartMs: number,
  windowEndMs: number,
  nowMs: number
): FeedbackRecord | null {
  if (text === null) return null;
  const record = decodeFeedbackRecordJson(text);
  const receivedMs = Date.parse(record.receivedAt);

  if (Date.parse(record.expiresAt) <= nowMs) return null;

  if (receivedMs < windowStartMs || receivedMs >= windowEndMs) return null;

  return record;
}

/** Loads non-expired Feedback records received inside `[windowStartMs, windowEndMs)`. */
export async function loadWeekRecords(
  store: DigestStore,
  windowStartMs: number,
  windowEndMs: number,
  nowMs: number = windowEndMs
): Promise<readonly FeedbackRecord[]> {
  const keys = await listWindowKeys(store, windowStartMs, windowEndMs);
  const records: FeedbackRecord[] = [];

  for (let i = 0; i < keys.length; i += READ_CONCURRENCY) {
    const batch = keys.slice(i, i + READ_CONCURRENCY);
    const texts = await Promise.all(batch.map((key) => store.getText(key)));

    for (const text of texts) {
      const record = parseActiveRecord(text, windowStartMs, windowEndMs, nowMs);

      if (record) records.push(record);
    }
  }

  return records;
}
