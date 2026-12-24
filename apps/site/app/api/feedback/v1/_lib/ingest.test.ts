import type { Schema } from "effect";
import { PersonId } from "@polaris/protocol";
import { expect, test } from "bun:test";
import {
  CrashSignature,
  DiagnosticsBundleId,
  decodeFeedbackChallenge,
  decodeFeedbackAccepted,
  decodeFeedbackRecordJson,
  decodeFeedbackWireResponse,
  StoredFeedbackSenderAccount,
  type StoredFeedbackSender,
  type FeedbackId,
} from "@polaris/feedback";
import { memoryStore } from "../../../email/_lib/limiter";
import { loadFeedback, recordKey, recordTriage, type FeedbackBucket } from "../../_lib/store";
import { lookupBundle, saveBundle } from "../../_lib/store/bundles";
import { begin } from "./admission";
import { routes } from "./ingest";

// Fixed solved stamps keep real 17-bit verification in the fast tier.
const submittedAt = "2030-01-15T12:00:00Z";

const now = () => Date.parse(submittedAt);

const stamp = (nonce: number) => ({ difficultyBits: 17, nonce });

const challenge =
  "1894708800000.00000000000000000000000000000001.c4bde067da111de341c5f1e7d70e69d15afb50a1638bc71cfe77a564c4456e02";

const retry =
  "1894708800000.00000000000000000000000000000002.c0a85eef756b3ed72fa295ea62cd73ad3af533e193a72dd75d301332feacf715";

const other =
  "1894708800000.00000000000000000000000000000001.ee2b024a10188c93cc15a9e2140ac6603f58f146f4f458ede6d1ff2e85b684a4";

const dev =
  "1894708800000.00000000000000000000000000000001.478735565433a928824203f589bbb92f932a9f93b51cc8f063938d8b8bbe8c12";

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
  pow: stamp(134695),
};

const account = {
  ...anonymous,
  sender: { kind: "account", statement: "aaa.bbb.ccc" },
  pow: stamp(390800),
};

const bundle = JSON.stringify({ schemaVersion: 1, logTail: ["ready"], recentCrashSignatures: [] });

const bundleId = "8f9ce3dfccbe825287f15031972c1eaf";

const diagnostics = {
  bundleId,
  sha256Hex: `${bundleId}3fad8475b95fc034ab677a5b3d66bdb6`,
  byteLength: 66,
};

const attached = { ...anonymous, diagnostics, pow: stamp(111797) };

const ip = "192.0.2.1";

const post = (body: Schema.Json, address = ip, token = challenge) =>
  new Request("https://example.org", {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "feedback-challenge": token,
      "x-vercel-forwarded-for": address,
      "content-type": "application/json",
    },
  });

const upload = (nonce = 266519, token = challenge) =>
  new Request("https://example.org", {
    method: "POST",
    body: bundle,
    headers: {
      "feedback-challenge": token,
      "x-vercel-forwarded-for": ip,
      "feedback-proof": JSON.stringify(stamp(nonce)),
    },
  });

function signed(address = ip, token = challenge) {
  const request = post(account, address, token);
  request.headers.set("feedback-statement", account.sender.statement);

  return request;
}

const alex = StoredFeedbackSenderAccount.make({
  kind: "account",
  personId: PersonId.make("alex"),
  login: "alex",
  name: "Alex",
  email: null,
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

  const verify = async () => alex;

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
  const { api, live, objects, started } = fixture();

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
  live.limits = memoryStore();
  await rejected(await api.feedback(post("a".repeat(32769))), 413, "too_long");
  await rejected(await api.feedback(post({ ...anonymous, pow: null })), 400, "bad_proof");
  await rejected(await api.feedback(post({ ...anonymous, text: "Changed" })), 400, "bad_proof");
  await rejected(await api.diagnostics(upload(1), bundleId), 400, "bad_proof");
  await rejected(await api.diagnostics(upload(), "0".repeat(32)), 400, "invalid");
  live.limits = memoryStore();
  await rejected(await api.diagnostics(post("a".repeat(2097153)), bundleId), 413, "too_long");
  expect(objects.size).toBe(0);
  expect(started).toHaveLength(0);
});

test("anonymous requests share five slots with uploads, isolated by source", async () => {
  const { api, started } = fixture();
  expect((await api.diagnostics(upload(), bundleId)).status).toBe(204);

  expect((await api.feedback(post(anonymous))).status).toBe(202);

  for (let i = 0; i < 3; i++) await api.feedback(post({}));
  const limited = await api.feedback(post(anonymous));
  expect(limited.headers.get("retry-after")).toBe("3600");
  await rejected(limited, 429, "rate_limited");
  expect(
    (await api.feedback(post({ ...anonymous, pow: stamp(216036) }, "192.0.2.4", other))).status
  ).toBe(202);
  expect(started).toHaveLength(2);
});

test("Account quota follows verified person across networks; only the snapshot is persisted", async () => {
  const { api, live, read, objects, started } = fixture();
  await rejected(await routes(live, now, async () => null).feedback(signed()), 400, "invalid");
  const record = await read(await api.feedback(signed()));
  expect(record.sender).toEqual({
    kind: "account",
    personId: PersonId.make("alex"),
    login: "alex",
    name: "Alex",
    email: null,
  });
  expect(objects.has(`by-account/v1/alex/${record.id}.json`)).toBe(true);
  expect([...objects.values()].join(" ")).not.toMatch(/installationId|aaa\.bbb|192\.0\.2|nonce/);

  for (let i = 1; i <= 20; i++) {
    const address = `192.0.${i}.4`;
    const response = await api.challenge(post({}, address));
    const token = decodeFeedbackChallenge(await response.json()).challenge;
    const attempt = await begin(live, signed(address, token), now);

    if (attempt instanceof Response) throw new Error("Unexpected source refusal");
    const result = await attempt.consume("feedback", record.sender);

    if (i < 20) expect(result).toBeString();
    else expect(result).toHaveProperty("status", 429);
  }

  expect(started).toHaveLength(1);
});

test("only a matching upload is linked, idempotently and separately from Feedback", async () => {
  const { api, read, objects } = fixture();
  expect((await read(await api.feedback(post(attached)))).diagnostics).toBeNull();

  expect((await api.diagnostics(upload(), bundleId)).status).toBe(204);
  expect((await api.diagnostics(upload(11646, retry), bundleId)).status).toBe(204);
  expect(objects.size).toBe(2);

  const record = await read(
    await api.feedback(post({ ...attached, pow: stamp(10261) }, ip, retry))
  );

  expect(record.diagnostics).toMatchObject({
    ...diagnostics,
    expiresAt: "2030-02-14T12:00:00.000Z",
  });
  expect(objects.get(record.diagnostics?.r2Key ?? "")).toBe(bundle);
  expect(JSON.stringify(record)).not.toContain("ready");
  expect(
    (await read(await api.feedback(post({ ...attached, pow: stamp(394744) }, "192.0.2.4", other))))
      .diagnostics
  ).toBeNull();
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
    bundleId: ref.bundleId,
    r2Key: linked?.r2Key ?? "",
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

test("V-455: the stored record keeps who reported the crash", async () => {
  const { api, read } = fixture();

  const crashed = {
    ...anonymous,
    crashSignature: "0123456789abcdef".repeat(2),
    crashOrigin: "this-computer",
  };

  expect(await read(await api.feedback(post({ ...crashed, pow: stamp(41138) })))).toMatchObject({
    crashSignature: crashed.crashSignature,
    crashOrigin: "this-computer",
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

test("dry runs share the size caps, never create objects or start Workflows, and reject live challenges", async () => {
  const { live, objects, started } = fixture();
  const dry = routes({ ...live, dry: true }, now);
  expect((await dry.diagnostics(upload(65339, dev), bundleId)).status).toBe(204);
  expect((await dry.feedback(post({ ...attached, pow: stamp(15055) }, ip, dev))).status).toBe(202);
  await rejected(await dry.feedback(post(anonymous)), 400, "bad_proof");
  await rejected(await dry.feedback(post("a".repeat(32769), ip, dev)), 413, "too_long");
  await rejected(
    await dry.diagnostics(post("a".repeat(2097153), ip, dev), bundleId),
    413,
    "too_long"
  );
  expect(objects.size).toBe(0);
  expect(started).toHaveLength(0);
});

for (const dry of [false, true]) {
  for (const diagnostics of [false, true]) {
    test(`V-443/V-449/V-453: dry=${dry} upload=${diagnostics} limits attempts before reading`, async () => {
      const { live } = fixture();
      const api = routes(dry ? { ...live, dry: true } : live, now);

      const send = (req: Request) =>
        diagnostics ? api.diagnostics(req, bundleId) : api.feedback(req);

      for (let i = 0; i < 5; i++) await send(post({}));
      const request = diagnostics ? upload() : post(anonymous);
      await rejected(await send(request), 429, "rate_limited");
      expect(request.bodyUsed).toBe(false);
    });
  }
}

const junk = (address: string, statement: boolean) => {
  const request = post({}, address, "junk");

  if (statement) request.headers.set("feedback-statement", "x");

  return request;
};

test("V-461: junk POSTs from many networks never close either lane to other senders", async () => {
  const { api } = fixture();

  for (let i = 0; i < 400; i++) await api.feedback(junk(`198.51.${i % 80}.10`, i % 2 === 0));
  expect((await api.feedback(post(anonymous))).status).toBe(202);
  expect((await api.feedback(signed(ip, retry))).status).not.toBe(429);
});

test("V-461: POSTs without a valid challenge don't spend their network's budget", async () => {
  const { api } = fixture();

  for (let i = 0; i < 50; i++) await api.feedback(junk(`192.0.2.${10 + (i % 10)}`, false));
  expect((await api.feedback(post(anonymous))).status).toBe(202);
});

test("V-460: challenge GETs from many networks never stop other sources getting one", async () => {
  const { api } = fixture();

  for (let i = 0; i < 1000; i++)
    expect((await api.challenge(post({}, `198.51.${i % 100}.10`))).status).toBe(200);
  expect((await api.challenge(post({}))).status).toBe(200);
});

test("V-445: verified anonymous sends share a deployment ceiling that reopens within minutes", async () => {
  let elapsed = 0;
  const { live } = fixture();
  const time = () => now() + elapsed;
  const env = { ...live, limits: memoryStore(time) };

  const consume = async (address: string, sender: StoredFeedbackSender) => {
    const issued = await routes(env, time).challenge(post({}, address));
    const token = decodeFeedbackChallenge(await issued.json()).challenge;
    const attempt = await begin(env, post({}, address, token), time);

    if (attempt instanceof Response) throw new Error("Unexpected source refusal");

    return attempt.consume("feedback", sender);
  };

  for (let i = 0; i < 20; i++)
    expect(await consume(`198.51.${i}.10`, { kind: "anonymous" })).toBeString();
  const refused = await consume(ip, { kind: "anonymous" });

  if (!(refused instanceof Response)) throw new Error("Expected the ceiling to refuse");
  expect(refused.headers.get("retry-after")).toBe("720");
  await rejected(refused, 429, "rate_limited");
  expect(await consume(ip, alex)).toBeString();
  elapsed = 720_000;
  expect(await consume(ip, { kind: "anonymous" })).toBeString();
});

test("a full ceiling costs a signed-in sender neither their hourly sends nor their challenge", async () => {
  let elapsed = 0;
  const { live } = fixture();
  const time = () => now() + elapsed;
  const env = { ...live, limits: memoryStore(time) };

  const attemptFrom = async (address: string) => {
    const issued = await routes(env, time).challenge(post({}, address));
    const token = decodeFeedbackChallenge(await issued.json()).challenge;
    const attempt = await begin(env, signed(address, token), time);

    if (attempt instanceof Response) throw new Error("Unexpected source refusal");

    return attempt;
  };

  const send = async (address: string, personId: string) =>
    (await attemptFrom(address)).consume("feedback", {
      ...alex,
      personId: PersonId.make(personId),
    });

  for (let i = 0; i < 80; i++) expect(await send(`198.51.${i}.10`, `other-${i}`)).toBeString();
  const waiting = await attemptFrom(ip);

  for (let i = 0; i < 25; i++)
    expect(await waiting.consume("feedback", alex)).toHaveProperty("status", 429);

  elapsed = 720_000;
  expect(await waiting.consume("feedback", alex)).toBeString();
  // Admitted once, the same proof is spent.
  expect(await waiting.consume("feedback", alex)).toHaveProperty("status", 400);

  for (let i = 1; i < 20; i++) expect(await send(`203.0.${i}.10`, "alex")).toBeString();
  expect(await send("203.0.99.10", "alex")).toHaveProperty("status", 429);
});

test("replaying one solved proof can't spend the deployment ceiling", async () => {
  const { api, live } = fixture();
  const attempt = await begin(live, post({}), now);

  if (attempt instanceof Response) throw new Error("Unexpected source refusal");

  for (let i = 0; i < 30; i++) await attempt.consume("diagnostics", { kind: "anonymous" });
  expect((await api.feedback(post(anonymous))).status).toBe(202);
});

test("V-454: concurrent Feedback retries cannot start two Workflows", async () => {
  const { api, started } = fixture();
  const replies = await Promise.all([api.feedback(post(anonymous)), api.feedback(post(anonymous))]);
  expect(replies.map((r) => r.status).sort((a, b) => a - b)).toEqual([202, 400]);
  expect(started).toHaveLength(1);
});

test("V-444: one diagnostics stamp admits only one upload", async () => {
  const { api } = fixture();
  expect((await api.diagnostics(upload(), bundleId)).status).toBe(204);
  await rejected(await api.diagnostics(upload(), bundleId), 400, "bad_proof");
});

test("V-447: diagnostics stamp cannot move to a new sender or survive the window", async () => {
  const { api, live } = fixture();
  const moved = upload();
  moved.headers.set("x-vercel-forwarded-for", "192.0.2.2");
  await rejected(await api.diagnostics(moved, bundleId), 400, "bad_proof");
  await rejected(
    await routes(live, () => now() + 900001).diagnostics(upload(), bundleId),
    400,
    "bad_proof"
  );
});

test("the challenge GET is bounded, uncached and separate from POST attempts", async () => {
  const { api, objects, started } = fixture();
  const request = new Request("https://example.org", { headers: { "x-vercel-forwarded-for": ip } });
  const first = await api.challenge(request);
  expect(first.headers.get("cache-control")).toBe("no-store");
  const second = await api.challenge(request);
  expect(decodeFeedbackChallenge(await first.json())).not.toEqual(
    decodeFeedbackChallenge(await second.json())
  );

  for (let i = 2; i < 40; i++) await api.challenge(request);
  await rejected(await api.challenge(request), 429, "rate_limited");
  expect(objects.size).toBe(0);
  expect(started).toHaveLength(0);
  expect((await api.feedback(post(anonymous))).status).toBe(202);
});

test("V-449: claiming an Account cannot bypass admission or authorize anonymous Feedback", async () => {
  const { api, started } = fixture();
  await rejected(await api.feedback(post(account)), 400, "invalid");
  const mismatch = post(anonymous);
  mismatch.headers.set("feedback-statement", account.sender.statement);
  await rejected(await api.feedback(mismatch), 400, "invalid");

  for (let i = 1; i < 20; i++) await api.feedback(signed(ip, "invalid"));
  const request = signed();
  await rejected(await api.feedback(request), 429, "rate_limited");
  expect(request.bodyUsed).toBe(false);
  expect(started).toHaveLength(0);
});

test("V-454: Feedback proof cannot move networks, be rebound or outlive the challenge", async () => {
  const { api, live, started } = fixture();
  await rejected(await api.feedback(post(anonymous, "192.0.2.4")), 400, "bad_proof");
  await rejected(await api.feedback(post(anonymous, ip, retry)), 400, "bad_proof");
  await rejected(
    await routes(live, () => now() + 900000).feedback(post(anonymous)),
    400,
    "bad_proof"
  );
  expect(started).toHaveLength(0);
});

test("the replay ledger fails closed before storage and Workflow start", async () => {
  const { api, live, objects, started } = fixture();
  live.limits.claim = async () => {
    throw new Error("unavailable");
  };

  await rejected(await api.feedback(post(anonymous)), 503, "unavailable");
  await rejected(await api.diagnostics(upload(), bundleId), 503, "unavailable");
  expect(objects.size).toBe(0);
  expect(started).toHaveLength(0);
});
