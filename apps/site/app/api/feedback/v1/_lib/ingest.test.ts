import type { Schema } from "effect";
import { PersonId } from "@polaris/protocol";
import { expect, test } from "bun:test";
import {
  decodeFeedbackAccepted,
  decodeFeedbackRecordJson,
  decodeFeedbackWireResponse,
  StoredFeedbackSenderAccount,
  type FeedbackId,
} from "@polaris/feedback";
import { memoryStore } from "../../../email/_lib/limiter";
import { loadFeedback, recordKey, recordTriage, type FeedbackBucket } from "../../_lib/store";
import { lookupBundle, saveBundle } from "../../_lib/store/bundles";
import { CrashSignature, DiagnosticsBundleId } from "@polaris/feedback";
import { routes } from "./ingest";

// Fixed solved stamps keep real 17-bit verification in the fast tier.
const submittedAt = "2030-01-15T12:00:00Z";

const now = () => Date.parse(submittedAt);

const stamp = (nonce: number) => ({ difficultyBits: 17, nonce });

const anonymous = {
  schemaVersion: 1,
  text: "Slow diff",
  context: {
    appVersion: "0.14.0",
    channel: "stable",
    client: "desktop",
    os: "darwin",
    arch: "arm64",
    performanceClass: "mid",
    view: "review",
  },
  submittedAt,
  sender: { kind: "anonymous" },
  pow: stamp(36269),
};

const account = {
  ...anonymous,
  sender: { kind: "account", statement: "aaa.bbb.ccc" },
  pow: stamp(70508),
};

const bundle = JSON.stringify({ schemaVersion: 1, logTail: ["ready"], recentCrashSignatures: [] });

const bundleId = "8f9ce3dfccbe825287f15031972c1eaf";

const diagnostics = {
  bundleId,
  sha256Hex: `${bundleId}3fad8475b95fc034ab677a5b3d66bdb6`,
  byteLength: 66,
};

const attached = { ...anonymous, diagnostics, pow: stamp(237870) };

const ip = "192.0.2.1";

const post = (body: Schema.Json, address = ip) =>
  new Request("https://example.org", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "x-vercel-forwarded-for": address, "content-type": "application/json" },
  });

const upload = (nonce = 36631) =>
  new Request("https://example.org", {
    method: "POST",
    body: bundle,
    headers: { "x-vercel-forwarded-for": ip, "feedback-proof": JSON.stringify(stamp(nonce)) },
  });

function fixture() {
  const objects = new Map<string, string>();
  const started: FeedbackId[] = [];

  const bucket: FeedbackBucket = {
    async get(key) {
      const text = objects.get(key);

      return text ? { text, etag: text, uploadedAt: submittedAt } : null;
    },
    async put(key, text, condition) {
      if (condition === "create" ? objects.has(key) : objects.get(key) !== condition.etag)
        return false;
      objects.set(key, text);

      return true;
    },
  };

  const live = {
    bucket,
    limits: memoryStore(),
    secret: "synthetic",
    start: async (id: FeedbackId) => {
      if (!objects.has(recordKey(id))) throw new Error("not stored");
      started.push(id);
    },
  };

  const verify = async () =>
    StoredFeedbackSenderAccount.make({
      kind: "account",
      personId: PersonId.make("alex"),
      login: "alex",
      name: "Alex",
      email: null,
    });

  const api = routes(live, now, verify);

  const read = async (response: Response) => {
    const { id } = decodeFeedbackAccepted(await response.json());

    return decodeFeedbackRecordJson(objects.get(recordKey(id)));
  };

  return { api, live, read, objects, started };
}

async function rejected(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(decodeFeedbackWireResponse(await response.json())).toMatchObject({ code });
}

test("invalid requests, oversize streams and missing or altered proofs never reach storage", async () => {
  const { api, objects, started } = fixture();

  for (const value of [
    { ...anonymous, text: " " },
    { ...anonymous, installationId: "x" },
    { ...anonymous, sender: { kind: "anonymous", installationId: "x" } },
    { ...anonymous, context: { ...anonymous.context, installationId: "x" } },
  ])
    await rejected(await api.feedback(post(value)), 400, "invalid");
  await rejected(
    await api.feedback(post({ ...anonymous, text: "a".repeat(4001) })),
    413,
    "too_long"
  );
  await rejected(await api.feedback(post("a".repeat(32769))), 413, "too_long");
  await rejected(await api.feedback(post({ ...anonymous, pow: null })), 400, "bad_proof");
  await rejected(await api.feedback(post({ ...anonymous, text: "Changed" })), 400, "bad_proof");
  await rejected(await api.diagnostics(upload(1), bundleId), 400, "bad_proof");
  await rejected(await api.diagnostics(upload(), "0".repeat(32)), 400, "invalid");
  await rejected(await api.diagnostics(post("a".repeat(2097153)), bundleId), 413, "too_long");
  expect(objects.size).toBe(0);
  expect(started).toHaveLength(0);
});

test("anonymous requests share five slots with uploads, isolated by source", async () => {
  const { api, started } = fixture();
  expect((await api.diagnostics(upload(), bundleId)).status).toBe(204);

  for (let i = 0; i < 4; i++) expect((await api.feedback(post(anonymous))).status).toBe(202);
  const limited = await api.feedback(post(anonymous));
  expect(limited.headers.get("retry-after")).toBe("3600");
  await rejected(limited, 429, "rate_limited");
  expect((await api.feedback(post(anonymous, "192.0.2.2"))).status).toBe(202);
  expect(started).toHaveLength(5);
});

test("Account quota follows verified person across networks; only the snapshot is persisted", async () => {
  const { api, live, read, objects, started } = fixture();
  await rejected(await routes(live, now, async () => null).feedback(post(account)), 400, "invalid");
  const record = await read(await api.feedback(post(account)));
  expect(record.sender).toEqual({
    kind: "account",
    personId: PersonId.make("alex"),
    login: "alex",
    name: "Alex",
    email: null,
  });
  expect(objects.has(`by-account/v1/alex/${record.id}.json`)).toBe(true);
  expect([...objects.values()].join(" ")).not.toMatch(/installationId|aaa\.bbb|192\.0\.2|nonce/);

  for (let i = 1; i < 20; i++) expect((await api.feedback(post(account))).status).toBe(202);
  await rejected(await api.feedback(post(account, "192.0.2.2")), 429, "rate_limited");
  expect(started).toHaveLength(20);
});

test("only a matching upload is linked, idempotently and separately from Feedback", async () => {
  const { api, read, objects } = fixture();
  expect((await read(await api.feedback(post(attached)))).diagnostics).toBeNull();

  for (let i = 0; i < 2; i++) expect((await api.diagnostics(upload(), bundleId)).status).toBe(204);
  expect(objects.size).toBe(2);
  const record = await read(await api.feedback(post(attached)));
  expect(record.diagnostics).toMatchObject({
    ...diagnostics,
    expiresAt: "2030-02-14T12:00:00.000Z",
  });
  expect(objects.get(record.diagnostics?.r2Key ?? "")).toBe(bundle);
  expect(JSON.stringify(record)).not.toContain("ready");
  expect((await read(await api.feedback(post(attached, "192.0.2.4")))).diagnostics).toBeNull();
});

test("the 180-day reference contains only lookup metadata, never bundle content", async () => {
  const { live } = fixture();

  const ref = {
    ...diagnostics,
    bundleId: DiagnosticsBundleId.make(bundleId),
    recentCrashSignatures: [CrashSignature.make("a".repeat(32))],
  };

  await saveBundle(live.bucket, "sender", ref, submittedAt, bundle);
  const linked = await lookupBundle(live.bucket, "sender", ref, submittedAt);
  expect(linked).toEqual({
    ...diagnostics,
    r2Key: linked?.r2Key,
    expiresAt: "2030-02-14T12:00:00.000Z",
  });
});

test("the workflow receives just the persisted id; record saves classification and Linear link", async () => {
  const { api, live, read, objects, started } = fixture();
  const record = await read(await api.feedback(post(anonymous)));
  expect(record).toMatchObject({
    text: "Slow diff",
    sender: { kind: "anonymous" },
    status: "received",
    expiresAt: "2030-07-14T12:00:00.000Z",
    diagnostics: null,
  });
  expect(started).toEqual([record.id]);
  const before = objects.get(recordKey(record.id));

  const classified = {
    classification: { kind: "Bug", area: null, severity: "high", spam: false },
    issueDraft: null,
    linear: null,
  } as const;

  await recordTriage(live.bucket, record.id, classified);
  expect(objects.get(recordKey(record.id))).toBe(before);
  expect((await loadFeedback(live.bucket, record.id))?.record.status).toBe("classified");
  await recordTriage(live.bucket, record.id, {
    classification: { kind: "Other", area: null, severity: "low", spam: false },
    issueDraft: null,
    linear: {
      issueId: "ENG-12",
      issueUrl: "https://linear.app/luxdev/issue/ENG-12",
      duplicateOf: null,
      duplicateMatch: null,
      labels: ["Feedback"],
      filedAt: submittedAt,
    },
  });
  await recordTriage(live.bucket, record.id, classified);
  expect(objects.get(recordKey(record.id))).toBe(before);
  expect((await loadFeedback(live.bucket, record.id))?.record).toMatchObject({
    text: "Slow diff",
    status: "filed",
    classification: { kind: "Bug" },
    linear: { issueId: "ENG-12" },
  });
});

test("untrusted source or provider errors never acknowledge a submission or expose provider details", async () => {
  const { api, live, objects } = fixture();
  const request = post(anonymous);
  request.headers.delete("x-vercel-forwarded-for");
  request.headers.set("x-forwarded-for", ip);
  await rejected(await api.feedback(request), 503, "unavailable");
  expect(objects.size).toBe(0);

  const failed = routes(
    {
      ...live,
      start: async () => {
        throw new Error("private provider detail");
      },
    },
    now
  );

  const response = await failed.feedback(post(anonymous));
  expect(await response.clone().text()).not.toContain("private provider detail");
  await rejected(response, 503, "unavailable");
  expect(objects.size).toBe(1);
});

test("dry runs validate both payloads without a store or Workflow", async () => {
  const dry = routes(null, now);
  expect((await dry.diagnostics(upload(), bundleId)).status).toBe(204);
  expect((await dry.feedback(post(attached))).status).toBe(202);
  await rejected(await dry.feedback(post({ ...anonymous, text: "changed" })), 400, "bad_proof");
});
