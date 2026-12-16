import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  AppVersion,
  CrashSignature,
  decodeFeedbackRequestJson,
  type DiagnosticsBundle,
  FEEDBACK_SCHEMA_VERSION,
  FeedbackRateLimitedError,
  FEEDBACK_MAX_DIAGNOSTICS_BYTES,
  FeedbackProofOfWork,
  FeedbackUnavailableError,
  DiagnosticsBundleId,
  decodeDiagnosticsBundle,
  solveDiagnosticsBundleProofOfWork,
  solveFeedbackProofOfWork,
  verifyDiagnosticsBundleProofOfWork,
  verifyFeedbackProofOfWork,
} from "@polaris/feedback";
import { Effect, Exit, Schema } from "effect";
import {
  type FeedbackContextView,
  type FeedbackDraft,
  previewSource,
  whatsSent,
} from "../../shared/feedbackContract.ts";
import { createFeedbackSender, type FeedbackSenderDeps } from "./index.ts";

const STATEMENT = "aaaa.bbbb.cccc";

const STAMP = { nonce: 0, difficultyBits: 17 };

const VIEW: FeedbackContextView = {
  context: {
    appVersion: AppVersion.make("0.14.0"),
    channel: "nightly",
    client: "desktop",
    os: "darwin",
    arch: "arm64",
    performanceClass: "high",
  },
  account: { label: "sam@example.dev" },
  diagnosticsFit: true,
};

const BUNDLE: DiagnosticsBundle = {
  schemaVersion: FEEDBACK_SCHEMA_VERSION,
  logTail: ['{"kind":"unresponsive"}'],
  recentCrashSignatures: [],
};

interface Sent {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

const harness = (
  respond?: (url: string) => Response,
  overrides: Partial<FeedbackSenderDeps> = {}
) => {
  const sent: Array<Sent> = [];
  let signed = 0;
  let bundlesRead = 0;

  const { submit } = createFeedbackSender({
    context: () => VIEW.context,
    account: () => ({
      label: "sam@example.dev",
      statement: async () => {
        signed += 1;

        return STATEMENT;
      },
    }),
    diagnostics: () => {
      bundlesRead += 1;

      return BUNDLE;
    },
    fetch: async (url, init) => {
      sent.push({
        url,
        headers: Object.fromEntries(new Headers(init.headers).entries()),
        body: await new Response(init.body).text(),
      });

      return (
        respond?.(url) ??
        (url.includes("/diagnostics/")
          ? new Response(null, { status: 204 })
          : Response.json({ id: "fb_0123456789" }, { status: 202 }))
      );
    },
    development: false,
    now: () => new Date("2026-12-15T10:00:00.000Z"),
    solve: async () => STAMP,
    solveBundle: async () => STAMP,
    ...overrides,
  });

  return {
    sent,
    signed: () => signed,
    bundlesRead: () => bundlesRead,
    run: (draft: FeedbackDraft) => Effect.runPromiseExit(submit(draft)),
    error: (draft: FeedbackDraft) => Effect.runPromise(Effect.flip(submit(draft))),
    sent_: (draft: FeedbackDraft) => Effect.runPromise(submit(draft)),
  };
};

const draft = (over: Partial<FeedbackDraft> = {}): FeedbackDraft => ({
  text: "Review jumps back to the top of a long diff.",
  view: "review",
  includeDiagnostics: false,
  anonymous: false,
  ...over,
});

const requestOf = (h: ReturnType<typeof harness>) => {
  const last = h.sent.at(-1)!;

  expect(last.url).toBe("https://polaris.lux.dev/api/feedback/v1");

  return decodeFeedbackRequestJson(last.body);
};

describe("What's sent", () => {
  test.each([
    ["as the Account", draft()],
    ["anonymously", draft({ anonymous: true })],
    ["with diagnostics", draft({ includeDiagnostics: true })],
    [
      "from a crash",
      draft({ crashSignature: CrashSignature.make("7f3ac21e0011223344556677889900aa") }),
    ],
  ])("%s, the dialog's rows describe the request actually sent", async (_, d) => {
    const h = harness();

    expect(Exit.isSuccess(await h.run(d))).toBe(true);
    const request = requestOf(h);

    expect(whatsSent(request, VIEW.account)).toEqual(
      whatsSent(previewSource(d, VIEW), VIEW.account)
    );
  });
});

test("the proof-of-work is bound to the request sent", async () => {
  const h = harness(undefined, { solve: (payload) => solveFeedbackProofOfWork(payload) });

  await h.run(draft());

  expect(verifyFeedbackProofOfWork(requestOf(h))).toBe(true);
});

describe("identity", () => {
  test("anonymous sends no Account identity and never asks for a statement", async () => {
    const h = harness();

    await h.run(draft({ anonymous: true, includeDiagnostics: true }));

    expect(requestOf(h).sender).toEqual({ kind: "anonymous" });
    expect(h.signed()).toBe(0);

    for (const s of h.sent) {
      expect(s.body).not.toContain(STATEMENT);
      expect(Object.keys(s.headers)).not.toContain("feedback-statement");
    }
  });

  test("signed in, it is sent as the Account", async () => {
    const h = harness();

    await h.run(draft());

    expect(requestOf(h).sender).toEqual({ kind: "account", statement: STATEMENT });
  });

  test("no request or header ever carries an Installation ID", async () => {
    const h = harness();

    await h.run(draft({ includeDiagnostics: true }));

    for (const s of h.sent) {
      expect(`${JSON.stringify(s.headers)}${s.body}`.toLowerCase()).not.toContain("installation");
    }
  });
});

describe("diagnostics", () => {
  test("unticked, nothing is read or uploaded", async () => {
    const h = harness();

    await h.run(draft());

    expect(h.bundlesRead()).toBe(0);
    expect(h.sent).toHaveLength(1);
    expect(requestOf(h).diagnostics).toBeUndefined();
  });

  test("ticked, the bundle goes first and the request references exactly its bytes", async () => {
    const h = harness();

    await h.run(draft({ includeDiagnostics: true }));
    const [upload] = h.sent;
    const ref = requestOf(h).diagnostics!;
    const digest = createHash("sha256").update(upload!.body).digest("hex");

    expect(h.sent).toHaveLength(2);
    expect(upload!.url).toBe(`https://polaris.lux.dev/api/feedback/v1/diagnostics/${ref.bundleId}`);
    expect(JSON.parse(upload!.body)).toEqual(BUNDLE);
    expect(ref.sha256Hex).toBe(digest);
    expect(ref.byteLength).toBe(Buffer.byteLength(upload!.body));
    expect(upload!.headers["feedback-statement"]).toBe(STATEMENT);
  });

  test("a development build posts to the dry-run routes", async () => {
    const h = harness(undefined, { development: true });

    await h.run(draft({ includeDiagnostics: true }));

    expect(h.sent.map((s) => new URL(s.url).pathname.replace(/[0-9a-f]{32}$/, "<id>"))).toEqual([
      "/api/feedback/v1/dry-run/diagnostics/<id>",
      "/api/feedback/v1/dry-run",
    ]);
  });
});

describe("failures", () => {
  test("an unreachable site fails as unavailable, naming it", async () => {
    const h = harness(undefined, {
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });

    const error = await h.error(draft());

    expect(error).toBeInstanceOf(FeedbackUnavailableError);
    expect(error.message).toBe("Polaris can't reach polaris.lux.dev");
  });

  test("a rate-limited answer keeps its typed error and wait", async () => {
    const h = harness(() =>
      Response.json(
        { code: "rate_limited", error: "Too many", fix: "Wait", retryAfterSeconds: 600 },
        { status: 429 }
      )
    );

    const error = await h.error(draft());

    expect(error).toBeInstanceOf(FeedbackRateLimitedError);
    expect(error).toMatchObject({ retryAfterSeconds: 600 });
  });

  test("blank text is refused before anything is sent", async () => {
    const h = harness();

    const exit = await h.run(draft({ text: "   " }));

    expect(Exit.isFailure(exit)).toBe(true);
    expect(h.sent).toHaveLength(0);
  });
});

describe("the server's checks", () => {
  const decodeProof = Schema.decodeUnknownSync(Schema.fromJsonString(FeedbackProofOfWork), {
    onExcessProperty: "error",
  });

  // Mirrors apps/site/app/api/feedback/v1/_lib/parse.ts (parseBundle and parseFeedback).
  test("an upload and a request built for real pass what the ingest route verifies", async () => {
    const at = new Date();

    const h = harness(undefined, {
      now: () => at,
      solve: (payload) => solveFeedbackProofOfWork(payload),
      solveBundle: (ref) => solveDiagnosticsBundleProofOfWork(ref),
    });

    await h.sent_(draft({ includeDiagnostics: true }));
    const [upload, posted] = h.sent;
    const sha256Hex = createHash("sha256").update(upload!.body).digest("hex");
    const bundleId = new URL(upload!.url).pathname.split("/").at(-1)!;

    expect(bundleId).toBe(sha256Hex.slice(0, 32));
    expect(JSON.stringify(JSON.parse(upload!.body))).toBe(upload!.body);
    expect(decodeDiagnosticsBundle(JSON.parse(upload!.body))).toEqual(BUNDLE);

    const ref = {
      bundleId: DiagnosticsBundleId.make(bundleId),
      sha256Hex,
      byteLength: Buffer.byteLength(upload!.body),
    };

    expect(
      verifyDiagnosticsBundleProofOfWork(ref, decodeProof(upload!.headers["feedback-proof"]))
    ).toBe(true);

    const request = decodeFeedbackRequestJson(posted!.body);

    expect(request.diagnostics).toMatchObject(ref);
    expect(verifyFeedbackProofOfWork(request)).toBe(true);
    expect(Date.parse(request.submittedAt)).toBe(at.getTime());
  });
});

describe("diagnostics that can't be attached", () => {
  const huge: DiagnosticsBundle = {
    ...BUNDLE,
    logTail: Array.from({ length: 500 }, () => "\u0001".repeat(800)),
  };

  test("over 2 MB, it's left out, the Feedback still goes, and the dialog said so", async () => {
    expect(new TextEncoder().encode(JSON.stringify(huge)).byteLength).toBeGreaterThan(
      FEEDBACK_MAX_DIAGNOSTICS_BYTES
    );
    const h = harness(undefined, { diagnostics: () => huge });

    const sent = await h.sent_(draft({ includeDiagnostics: true }));

    expect(h.sent).toHaveLength(1);
    expect(requestOf(h).diagnostics).toBeUndefined();
    expect(sent.diagnosticsMissing).toBe("over 2 MB");

    const preview = whatsSent(
      previewSource(draft({ includeDiagnostics: true }), { ...VIEW, diagnosticsFit: false }),
      VIEW.account
    );

    expect(preview.find((r) => r.label === "diagnostics")?.value).toBe("not attached: over 2 MB");
  });

  test("a failed upload still sends the Feedback, without diagnostics, and says why", async () => {
    const h = harness((url) =>
      url.includes("/diagnostics/")
        ? new Response("busy", { status: 503 })
        : Response.json({ id: "fb_0123456789" }, { status: 202 })
    );

    const sent = await h.sent_(draft({ includeDiagnostics: true }));

    expect(h.sent).toHaveLength(2);
    expect(requestOf(h).diagnostics).toBeUndefined();
    expect(sent).toMatchObject({
      id: "fb_0123456789",
      diagnosticsMissing: "polaris.lux.dev answered 503",
    });
  });
});
