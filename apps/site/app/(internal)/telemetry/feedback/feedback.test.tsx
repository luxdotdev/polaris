import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { FeedbackId, decodeFeedbackRecord, type FeedbackRecord } from "@polaris/feedback";
import { Option, Schema } from "effect";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";

let sessionCookie: string | undefined;

void mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "polaris_telemetry_session" && sessionCookie !== undefined
        ? { name, value: sessionCookie }
        : undefined,
  }),
}));

const { issueSession, SESSION_TTL_S } = await import("../../../../lib/telemetry/adminSession");

const { adminStore } = await import("../../../../lib/telemetry/adminStore");

const { default: FeedbackPage, generateMetadata } = await import("./[id]/page");

const { default: FeedbackIndexPage, generateMetadata: indexMetadata } = await import("./page");

const { GET: downloadBundle } = await import("./[id]/bundle/route");

const { bundleToken, BUNDLE_LINK_TTL_S } = await import("./_lib/link");

const { proxy } = await import("../../../../proxy");

const { feedbackAdminPath } = await import("../../../api/feedback/_lib/adminUrl");

const SECRET = "test-secret-0123456789abcdefghijklmnopqrstuv";

const DAY_MS = 86_400_000;

const BUCKET = "feedback-synthetic";

const realFetch = globalThis.fetch;

const savedEnv = { ...process.env };

const generation = await adminStore({ NODE_ENV: "test" })?.generationForSignIn();

if (generation === undefined) throw new Error("Test admin store is missing");

const key = new TextEncoder().encode(SECRET);

const sessionFor = (personId: string, at = Date.now()) =>
  issueSession(key, personId, generation, at);

/** Fake R2 at the network boundary: a map of object keys, and every key a request asked for. */
let objects = new Map<string, string>();

let reads: string[] = [];

let listingFails = false;

async function fakeR2(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const prefix = `/${BUCKET}/`;
  const listed = url.searchParams.get("prefix");

  if (url.pathname === `/${BUCKET}` && listed !== null) {
    reads.push(listed);

    if (listingFails) return new Response(null, { status: 503 });

    const keys = [...objects.keys()].filter((name) => name.startsWith(listed));

    return new Response(keys.map((name) => `<Contents><Key>${name}</Key></Contents>`).join(""));
  }

  if (!url.hostname.endsWith(".r2.cloudflarestorage.com") || !url.pathname.startsWith(prefix))
    throw new Error(`unexpected request to ${url.href}`);

  const objectKey = url.pathname.slice(prefix.length);
  reads.push(objectKey);
  const body = objects.get(objectKey);

  if (body === undefined) return new Response(null, { status: 404 });

  return new Response(body, {
    headers: { etag: '"synthetic"', "last-modified": new Date().toUTCString() },
  });
}

const iso = (at: number) => new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");

const dayOf = (daysAgo: number) => iso(Date.now() - daysAgo * DAY_MS).slice(0, 10);

const BUNDLE_TEXT = JSON.stringify({ logs: ["synthetic log line"], version: "0.14.0" });

const SENDER = {
  kind: "account",
  personId: "p_sender",
  login: "sample-user",
  name: "Sample User",
  email: null,
} as const;

function seed(
  receivedAgoDays: number,
  withBundle: boolean,
  overrides: Partial<(typeof FeedbackRecord)["Encoded"]> = {}
): FeedbackRecord {
  const received = Date.now() - receivedAgoDays * DAY_MS;
  const receivedAt = iso(received);
  const id = `${receivedAt.slice(0, 10)}_0b6f3c1e-5d1a-4f6e-9a3b-${String(receivedAgoDays).padStart(12, "0")}`;
  const bundleKey = `diagnostics/v1/${receivedAt.slice(0, 10).replaceAll("-", "/")}/${"ab".repeat(16)}.json`;

  const record = decodeFeedbackRecord({
    schemaVersion: 1,
    id,
    receivedAt,
    expiresAt: iso(received + 180 * DAY_MS),
    status: "filed",
    text: "The Review pane jumps to the top whenever a new Turn arrives.",
    sender: SENDER,
    context: {
      appVersion: "0.14.0",
      channel: "stable",
      client: "desktop",
      os: "darwin",
      arch: "arm64",
      performanceClass: "high",
      view: "orchestrate",
    },
    crashSignature: null,
    diagnostics: withBundle
      ? {
          bundleId: "cd".repeat(16),
          r2Key: bundleKey,
          sha256Hex: createHash("sha256").update(BUNDLE_TEXT).digest("hex"),
          byteLength: Buffer.byteLength(BUNDLE_TEXT),
          expiresAt: iso(received + 30 * DAY_MS),
        }
      : null,
    classification: { kind: "Bug", severity: "medium", spam: false, area: "Review" },
    issueDraft: { title: "Review pane scrolls to top on new Turn", summary: "Synthetic." },
    linear: {
      issueId: "ENG-9001",
      issueUrl: "https://linear.app/example/issue/ENG-9001",
      duplicateOf: null,
      duplicateMatch: null,
      labels: ["Review"],
      filedAt: receivedAt,
    },
    ...overrides,
  });

  objects.set(
    `feedback/v1/${receivedAt.slice(0, 10).replaceAll("-", "/")}/${record.id}.json`,
    JSON.stringify(record)
  );

  if (withBundle) objects.set(bundleKey, BUNDLE_TEXT);

  return record;
}

beforeEach(() => {
  Object.assign(process.env, {
    NODE_ENV: "test",
    TELEMETRY_ADMIN_PERSON_IDS: "p_admin p_admin2",
    TELEMETRY_ADMIN_SESSION_SECRET: SECRET,
    FEEDBACK_R2_ACCOUNT_ID: "0".repeat(32),
    FEEDBACK_R2_BUCKET: BUCKET,
    FEEDBACK_R2_ACCESS_KEY_ID: "synthetic",
    FEEDBACK_R2_SECRET_ACCESS_KEY: "synthetic",
  });

  for (const name of ["KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "TELEMETRY_DEV_ADMIN"])
    delete process.env[name];

  globalThis.fetch = Object.assign(fakeR2, { preconnect: realFetch.preconnect });
  objects = new Map();
  reads = [];
  listingFails = false;
  sessionCookie = undefined;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env = { ...savedEnv };
});

const decodeDigest = Schema.decodeUnknownOption(Schema.Struct({ digest: Schema.String }));

const digestOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    return Option.getOrElse(decodeDigest(error), () => ({ digest: String(error) })).digest;
  }

  return "rendered";
};

const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";

const render = async (id: string) =>
  renderToStaticMarkup(await FeedbackPage({ params: Promise.resolve({ id }) }));

const download = (id: string, token: string | null) =>
  downloadBundle(
    new Request(
      `https://polaris.lux.dev/telemetry/feedback/${id}/bundle${token === null ? "" : `?t=${encodeURIComponent(token)}`}`
    ),
    { params: Promise.resolve({ id }) }
  );

const linkFrom = (html: string) => {
  const match = /href="(\/telemetry\/feedback\/[^"]+\/bundle\?t=[^"]+)"/.exec(html);

  return match?.[1]?.replaceAll("&amp;", "&") ?? null;
};

describe("the Feedback page's gate", () => {
  test("signed-out and non-admin requests get a 404 and never read the record", async () => {
    const record = seed(1, true);

    expect(await digestOf(render(record.id))).toContain(NOT_FOUND);

    sessionCookie = sessionFor("p_member");
    expect(await digestOf(render(record.id))).toContain(NOT_FOUND);
    expect(await digestOf(generateMetadata())).toContain(NOT_FOUND);
    expect(reads).toEqual([]);

    sessionCookie = sessionFor("p_admin");
    const html = await render(record.id);
    expect(html).toContain("The Review pane jumps to the top whenever a new Turn arrives.");
    expect(html).toContain("https://linear.app/example/issue/ENG-9001");
    expect((await generateMetadata()).title).toBe("Feedback · Internal");
  });

  test("the proxy sends a lapsed admin to sign-in and back, and anyone else to the 404", async () => {
    const path = feedbackAdminPath(
      FeedbackId.make("2026-12-15_0b6f3c1e-5d1a-4f6e-9a3b-000000000001")
    );

    const request = (cookie: string | null) =>
      new NextRequest(`https://polaris.lux.dev${path}`, {
        headers: cookie === null ? {} : { cookie: `polaris_telemetry_session=${cookie}` },
      });

    const lapsed = sessionFor("p_admin", Date.now() - (SESSION_TTL_S + 60) * 1000);
    const redirected = await proxy(request(lapsed));
    expect(redirected.status).toBe(303);
    const location = new URL(redirected.headers.get("location") ?? "");
    expect(location.pathname).toBe("/telemetry/sign-in");
    expect(location.searchParams.get("next")).toBe(path);

    for (const cookie of [null, sessionFor("p_member")]) {
      const hidden = await proxy(request(cookie));
      expect(hidden.headers.get("x-middleware-rewrite")).toContain("/_not-found-telemetry");
    }

    expect((await proxy(request(sessionFor("p_admin")))).headers.get("x-middleware-next")).toBe(
      "1"
    );
  });

  test("the proxy lets a lapsed admin's sign-out reach the route that clears the cookie", async () => {
    const signOut = (method: string, cookie: string) =>
      proxy(
        new NextRequest("https://polaris.lux.dev/telemetry/sign-out", {
          method,
          headers: { cookie: `polaris_telemetry_session=${cookie}` },
        })
      );

    const at = Date.now() - (SESSION_TTL_S + 60) * 1000;
    const lapsed = sessionFor("p_admin", at);
    expect((await signOut("POST", lapsed)).headers.get("x-middleware-next")).toBe("1");
    expect((await signOut("GET", lapsed)).status).toBe(303);

    const hidden = await signOut("POST", sessionFor("p_member", at));
    expect(hidden.headers.get("x-middleware-rewrite")).toContain("/_not-found-telemetry");
  });

  test("an unknown, malformed or past-180-days id is a 404 for an admin too", async () => {
    sessionCookie = sessionFor("p_admin");
    const old = seed(181, false);

    for (const id of [old.id, "2026-12-15_unknown-record", "../../etc", "not-a-dated-id"]) {
      expect(await digestOf(render(id))).toContain(NOT_FOUND);
    }
  });
});

describe("the Feedback index", () => {
  const renderIndex = async () => renderToStaticMarkup(await FeedbackIndexPage());

  const cells = (html: string) =>
    [...html.matchAll(/<tr[^>]*>(<td.*?)<\/tr>/g)].map(([, row = ""]) =>
      [...row.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(([, cell = ""]) =>
        cell.replaceAll(/<[^>]+>/g, "")
      )
    );

  test("signed-out, non-admin and lapsed requests get a 404 and never list Feedback", async () => {
    seed(1, false);
    const lapsed = sessionFor("p_admin", Date.now() - (SESSION_TTL_S + 60) * 1000);

    for (const cookie of [undefined, sessionFor("p_member"), lapsed]) {
      sessionCookie = cookie;
      expect(await digestOf(renderIndex())).toContain(NOT_FOUND);
      expect(await digestOf(indexMetadata())).toContain(NOT_FOUND);
    }

    expect(reads).toEqual([]);
  });

  test("lists the last 30 days newest first with kind, area, Linear issue and age", async () => {
    sessionCookie = sessionFor("p_admin");
    seed(31, false, { text: "Too old to list" });

    seed(12, false, {
      text: "\n  Love the \u202Enew diff view  \nsecond line",
      status: "classified",
      classification: { kind: "Praise", severity: "low", spam: false, area: null },
      issueDraft: null,
      linear: null,
    });

    const filed = seed(3, false);

    seed(1, false, {
      text: "Buy followers",
      status: "dropped-spam",
      classification: { kind: "Other", severity: "low", spam: true, area: null },
      issueDraft: null,
      linear: null,
    });

    seed(0, false, {
      text: "Just sent",
      status: "received",
      classification: null,
      issueDraft: null,
      linear: null,
    });

    const html = await renderIndex();
    expect(cells(html)).toEqual([
      ["Just sent", "Not classified", "None", "None", "Just now"],
      ["Buy followers", "Spam", "None", "None", "1d ago"],
      [filed.text, "Bug", "Review", "ENG-9001", "3d ago"],
      ["Love the new diff view", "Praise", "None", "None", "12d ago"],
    ]);
    expect(html).toContain(`href="${feedbackAdminPath(filed.id)}"`);
    expect(html).toContain('href="https://linear.app/example/issue/ENG-9001"');
  });

  test("one unreadable record is counted and doesn't hide the rest", async () => {
    sessionCookie = sessionFor("p_admin");
    seed(2, false);
    const broken = seed(1, false);
    const brokenKey = [...objects.keys()].find((name) => name.includes(broken.id)) ?? "";
    objects.set(brokenKey, "{");

    const html = await renderIndex();
    expect(cells(html)).toHaveLength(1);
    expect(html).toContain("1 couldn’t be read");
  });

  test("a long month shows the newest 100 and says how many there are", async () => {
    sessionCookie = sessionFor("p_admin");

    for (let i = 0; i < 101; i++) seed(5, false, { id: `${dayOf(5)}_extra-${i}` });
    seed(1, false, { text: "Newest" });

    const html = await renderIndex();
    expect(cells(html)).toHaveLength(100);
    expect(cells(html)[0]?.[0]).toBe("Newest");
    expect(html).toContain("newest 100 of 102");
  });

  test("no Feedback, a failed read and missing storage each say which it is", async () => {
    sessionCookie = sessionFor("p_admin");
    expect(await renderIndex()).toContain("No feedback in the last 30 days.");

    listingFails = true;
    expect(await renderIndex()).toContain("Couldn’t read feedback storage.");

    delete process.env.FEEDBACK_R2_BUCKET;
    expect(await renderIndex()).toContain("Feedback storage isn’t configured.");
  });
});

describe("the sender", () => {
  const rows = (html: string) =>
    new Map(
      [...html.matchAll(/<dt[^>]*>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map(
        ([, label = "", value = ""]) => [label, value] as const
      )
    );

  test("a crafted Account name can't pass for another sender's login or email (ENG-1697)", async () => {
    sessionCookie = sessionFor("p_admin");

    const { id } = seed(1, false, {
      sender: {
        ...SENDER,
        name: "Owner · @owner · \u202Emoc.elpmaxe\u2066@renwo\u200F",
        email: "sample@example.test",
      },
    });

    const shown = rows(await render(id));
    expect(shown.get("From")).toBe("@sample-user");
    expect(shown.get("Display name")).toBe("Owner · @owner · moc.elpmaxe@renwo");
    expect(shown.get("Email")).toBe("sample@example.test");
  });

  test("a name of only direction controls is no name, and an anonymous sender has neither row", async () => {
    sessionCookie = sessionFor("p_admin");
    const blank = seed(1, false, { sender: { ...SENDER, name: "\u202E \u2069" } });
    expect(rows(await render(blank.id)).get("Display name")).toBe("None");

    const anonymous = seed(2, false, { sender: { kind: "anonymous" } });
    const shown = rows(await render(anonymous.id));
    expect(shown.get("From")).toBe("Anonymous");
    expect(shown.has("Display name")).toBe(false);
    expect(shown.has("Email")).toBe(false);
  });
});

describe("the diagnostics bundle", () => {
  test("a fresh bundle offers a short-lived link that downloads it for that admin", async () => {
    const record = seed(2, true);
    sessionCookie = sessionFor("p_admin");
    const link = linkFrom(await render(record.id));

    if (link === null) throw new Error("no download link rendered");

    const token = new URL(link, "https://polaris.lux.dev").searchParams.get("t");
    const response = await download(record.id, token);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(BUNDLE_TEXT);
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  test("the link is refused without the admin's session, for another admin, record or forged", async () => {
    const record = seed(2, true);
    const other = seed(3, true);
    const token = bundleToken(key, record.id, "p_admin", Date.now());

    sessionCookie = undefined;
    expect((await download(record.id, token)).status).toBe(404);
    sessionCookie = sessionFor("p_member");
    expect((await download(record.id, token)).status).toBe(404);
    expect(reads).toEqual([]);

    sessionCookie = sessionFor("p_admin2");
    expect((await download(record.id, token)).status).toBe(404);

    sessionCookie = sessionFor("p_admin");
    const [expires] = token.split(".");

    for (const [id, given] of [
      [other.id, token],
      [record.id, null],
      [record.id, `${expires}.${"A".repeat(43)}`],
      [record.id, `${Number(expires) + 3600}.${token.split(".")[1]}`],
    ] as const) {
      expect((await download(id, given)).status).toBe(404);
    }

    expect((await download(record.id, token)).status).toBe(200);
  });

  test("a link older than five minutes asks for a reload", async () => {
    const record = seed(2, true);
    sessionCookie = sessionFor("p_admin");
    const stale = bundleToken(key, record.id, "p_admin", Date.now() - BUNDLE_LINK_TTL_S * 1000);
    const response = await download(record.id, stale);

    expect(response.status).toBe(410);
    expect(await response.text()).toContain("Reload the Feedback page");
  });

  test("a bundle past 30 days shows as expired and no longer downloads", async () => {
    const record = seed(31, true);
    sessionCookie = sessionFor("p_admin");
    const html = await render(record.id);

    expect(html).toContain("Diagnostics bundles are kept for 30 days.");
    expect(linkFrom(html)).toBeNull();

    const response = await download(record.id, bundleToken(key, record.id, "p_admin", Date.now()));
    expect(response.status).toBe(410);
    expect(reads).not.toContain(record.diagnostics?.r2Key);
  });

  test("a bundle R2 has already deleted is expired, and a changed one is not served", async () => {
    const record = seed(4, true);
    sessionCookie = sessionFor("p_admin");
    const token = bundleToken(key, record.id, "p_admin", Date.now());
    const r2Key = record.diagnostics?.r2Key ?? "";

    objects.set(r2Key, `${BUNDLE_TEXT} `);
    expect((await download(record.id, token)).status).toBe(404);

    objects.delete(r2Key);
    expect((await download(record.id, token)).status).toBe(410);
  });

  test("Feedback without a bundle says so", async () => {
    const record = seed(1, false);
    sessionCookie = sessionFor("p_admin");

    expect(await render(record.id)).toContain("No diagnostics bundle was sent.");
  });
});
