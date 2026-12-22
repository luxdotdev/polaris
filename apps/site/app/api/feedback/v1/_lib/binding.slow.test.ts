import { createHash } from "node:crypto";
import {
  DiagnosticsBundleId,
  decodeFeedbackChallenge,
  diagnosticsStatementBinding,
  feedbackStatementBinding,
  solveDiagnosticsBundleProofOfWork,
  solveFeedbackProofOfWork,
} from "@polaris/feedback";
import { expect, test } from "bun:test";
import { generateKeyPair, SignJWT } from "jose";
import { memoryStore } from "../../../email/_lib/limiter";
import { verifyStatement } from "./account";
import { routes } from "./ingest";

// Use a real challenge, freshly signed statements and both full-cost Client solvers.
// The nonces are random, so the limit is only a hang guard.
test("V-450: each signed POST needs its own commitment, even with a fresh proof", async () => {
  const issuer = "https://auth.polaris.lux.dev";
  const keys = await generateKeyPair("EdDSA");

  const sign = (binding: string) =>
    new SignJWT({
      login: "alex",
      name: "Alex",
      avatarUrl: null,
      commitEmail: null,
      cnf: { noiseKey: binding },
    })
      .setSubject("person1")
      .setProtectedHeader({ alg: "EdDSA" })
      .setIssuedAt()
      .setExpirationTime("15m")
      .setIssuer(issuer)
      .setAudience(issuer)
      .sign(keys.privateKey);

  const api = routes(
    { dry: true, secret: "synthetic", limits: memoryStore() },
    Date.now,
    (statement, binding) => verifyStatement(statement, binding, async () => keys.publicKey)
  );

  const url = "https://example.org/api/feedback/v1/dry-run";
  const headers = new Headers({ "x-vercel-forwarded-for": "192.0.2.1" });
  const response = await api.challenge(new Request(url, { headers }));
  const { challenge } = decodeFeedbackChallenge(await response.json());
  headers.set("feedback-challenge", challenge);

  const bundle = JSON.stringify({
    schemaVersion: 1,
    logTail: ["ready"],
    recentCrashSignatures: [],
  });

  const sha256Hex = createHash("sha256").update(bundle).digest("hex");
  const bundleId = DiagnosticsBundleId.make(sha256Hex.slice(0, 32));
  const ref = { bundleId, sha256Hex, byteLength: Buffer.byteLength(bundle) };
  const uploadStatement = await sign(diagnosticsStatementBinding(ref, challenge));
  const stamp = await solveDiagnosticsBundleProofOfWork(ref, challenge, uploadStatement);
  headers.set("feedback-statement", uploadStatement);
  headers.set("feedback-proof", JSON.stringify(stamp));

  const upload = new Request(`${url}/diagnostics/${bundleId}`, {
    headers,
    method: "POST",
    body: bundle,
  });

  expect((await api.diagnostics(upload, bundleId)).status).toBe(204);
  headers.delete("feedback-proof");

  const unsigned = {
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
    submittedAt: new Date().toISOString(),
    diagnostics: ref,
  } as const;

  const send = async (statement: string) => {
    const payload = { ...unsigned, sender: { kind: "account", statement } } as const;
    const pow = await solveFeedbackProofOfWork(payload, challenge);
    headers.set("feedback-statement", statement);
    const body = JSON.stringify({ ...payload, pow });

    return api.feedback(new Request(url, { headers, method: "POST", body }));
  };

  expect((await send(uploadStatement)).status).toBe(400);
  const statement = await sign(feedbackStatementBinding(unsigned, challenge));
  expect((await send(statement)).status).toBe(202);
}, 180_000);
