import { afterEach, describe, expect, mock, test } from "bun:test";
import { Option, Schema } from "effect";
import { memoryStore } from "../../app/api/email/_lib/limiter";

let sessionCookie: string | undefined;

void mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "polaris_telemetry_session" && sessionCookie !== undefined
        ? { name, value: sessionCookie }
        : undefined,
  }),
}));

const {
  devAdmin,
  gateStartupWarning,
  hideFromVisitor,
  issueSession,
  pollSignIn,
  readSession,
  requireAdmin,
  SESSION_TTL_S,
  SIGN_IN_LIMITS,
  startSignIn,
} = await import("./adminSession");

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const SECRET = "a-test-secret-that-is-long-enough-0123456789";

const OTHER_SECRET = "another-secret-that-is-also-long-enough-987";

const key = (secret: string) => new TextEncoder().encode(secret);

const ISSUER = "https://accounts.example.test";

const NOW = Date.UTC(2026, 11, 9, 12);

const env = (overrides: Record<string, string | undefined> = {}) => ({
  NODE_ENV: "production",
  VERCEL: "1",
  TELEMETRY_ADMIN_PERSON_IDS: "p_admin",
  TELEMETRY_ADMIN_SESSION_SECRET: SECRET,
  TELEMETRY_ACCOUNT_ISSUER: ISSUER,
  ...overrides,
});

const savedEnv = { ...process.env };

afterEach(() => {
  process.env = { ...savedEnv };
  sessionCookie = undefined;
});

const decodeDigest = Schema.decodeUnknownOption(Schema.Struct({ digest: Schema.String }));

const outcome = async (promise: Promise<unknown>): Promise<string> => {
  try {
    return JSON.stringify(await promise);
  } catch (error) {
    return Option.getOrElse(decodeDigest(error), () => ({ digest: String(error) })).digest;
  }
};

describe("the site session", () => {
  const admin = issueSession(key(SECRET), "p_admin", NOW);

  test("admits an allowlisted person for 12 hours, then expires", () => {
    expect(readSession(admin, env(), NOW)).toEqual({ personId: "p_admin" });
    expect(readSession(admin, env(), NOW + (SESSION_TTL_S - 1) * 1000)).not.toBeNull();
    expect(readSession(admin, env(), NOW + SESSION_TTL_S * 1000)).toBeNull();
  });

  test("rejects a cookie signed with another secret", () => {
    expect(readSession(issueSession(key(OTHER_SECRET), "p_admin", NOW), env(), NOW)).toBeNull();
  });

  test("rejects a tampered payload that keeps the original signature", () => {
    const [, signature] = admin.split(".");

    const forged = Buffer.from(
      JSON.stringify({ p: "p_admin", iat: NOW / 1000, exp: NOW / 1000 + 10 * SESSION_TTL_S })
    ).toString("base64url");

    const member = issueSession(key(SECRET), "p_member", NOW);
    const [memberBody] = member.split(".");

    expect(readSession(`${forged}.${signature}`, env(), NOW + SESSION_TTL_S * 1000)).toBeNull();
    expect(readSession(`${memberBody}.${signature}`, env(), NOW)).toBeNull();
    expect(readSession(`${admin}.extra`, env(), NOW)).toBeNull();
    expect(readSession("", env(), NOW)).toBeNull();
  });

  test("a person removed from the allowlist loses access on their next request", () => {
    expect(readSession(admin, env({ TELEMETRY_ADMIN_PERSON_IDS: "p_other" }), NOW)).toBeNull();
  });

  test("production without a usable secret accepts no session at all", () => {
    const unsigned = env({ TELEMETRY_ADMIN_SESSION_SECRET: undefined });
    const short = env({ TELEMETRY_ADMIN_SESSION_SECRET: "too-short" });

    expect(readSession(admin, unsigned, NOW)).toBeNull();
    expect(readSession(issueSession(key("too-short"), "p_admin", NOW), short, NOW)).toBeNull();
  });
});

describe("a missing or short secret", () => {
  test("the secret is measured in bytes: 31 is refused, 32 accepted", () => {
    const at31 = env({ TELEMETRY_ADMIN_SESSION_SECRET: "x".repeat(31) });
    const at32 = env({ TELEMETRY_ADMIN_SESSION_SECRET: "é".repeat(16) });

    expect(readSession(issueSession(key("x".repeat(31)), "p_admin", NOW), at31, NOW)).toBeNull();
    expect(readSession(issueSession(key("é".repeat(16)), "p_admin", NOW), at32, NOW)).toEqual({
      personId: "p_admin",
    });
  });

  test("production warns at startup, naming the variable and never its value", () => {
    const short = "s".repeat(20);

    expect(gateStartupWarning(env())).toBeNull();
    expect(gateStartupWarning(env({ TELEMETRY_ADMIN_SESSION_SECRET: undefined }))).toBe(
      "Telemetry dashboards are off and every /telemetry URL is a 404: set TELEMETRY_ADMIN_SESSION_SECRET (at least 32 bytes)."
    );

    const warning = gateStartupWarning(
      env({ TELEMETRY_ADMIN_SESSION_SECRET: short, TELEMETRY_ADMIN_PERSON_IDS: "" })
    );

    expect(warning).toContain(
      "TELEMETRY_ADMIN_SESSION_SECRET (at least 32 bytes) and TELEMETRY_ADMIN_PERSON_IDS"
    );
    expect(warning).not.toContain(short);
    expect(
      gateStartupWarning(
        env({ NODE_ENV: "development", TELEMETRY_ADMIN_SESSION_SECRET: undefined })
      )
    ).toBeNull();
  });
});

describe("the proxy's check", () => {
  const admin = issueSession(key(SECRET), "p_admin", NOW);

  test("hides every dashboard from anyone without a valid admin session", () => {
    for (const path of ["/telemetry", "/telemetry/latency", "/telemetry/sign-in-x"]) {
      expect(hideFromVisitor(path, undefined, env(), NOW)).toBe(true);
      expect(hideFromVisitor(path, issueSession(key(SECRET), "p_member", NOW), env(), NOW)).toBe(
        true
      );
      expect(hideFromVisitor(path, admin, env(), NOW)).toBe(false);
    }
  });

  test("shows sign-in only while the gate is configured", () => {
    expect(hideFromVisitor("/telemetry/sign-in", undefined, env(), NOW)).toBe(false);
    expect(hideFromVisitor("/telemetry/sign-in/poll", undefined, env(), NOW)).toBe(false);

    const unsigned = env({ TELEMETRY_ADMIN_SESSION_SECRET: undefined });
    const nobody = env({ TELEMETRY_ADMIN_PERSON_IDS: "" });

    expect(hideFromVisitor("/telemetry/sign-in", undefined, unsigned, NOW)).toBe(true);
    expect(hideFromVisitor("/telemetry/sign-in/start", undefined, nobody, NOW)).toBe(true);
  });

  test("TELEMETRY_DEV_ADMIN opens nothing in production", () => {
    const bypass = env({ TELEMETRY_DEV_ADMIN: "1" });

    expect(hideFromVisitor("/telemetry/latency", undefined, bypass, NOW)).toBe(true);
    expect(
      hideFromVisitor("/telemetry/latency", undefined, { ...bypass, NODE_ENV: "development" }, NOW)
    ).toBe(false);
  });
});

describe("requireAdmin", () => {
  test("is a 404 for no session and for a non-admin, and lets an admin through", async () => {
    Object.assign(process.env, env());

    expect(await outcome(requireAdmin())).toContain("NEXT_HTTP_ERROR_FALLBACK;404");

    sessionCookie = issueSession(key(SECRET), "p_member");
    expect(await outcome(requireAdmin())).toContain("NEXT_HTTP_ERROR_FALLBACK;404");

    sessionCookie = issueSession(key(SECRET), "p_admin");
    expect(await outcome(requireAdmin())).toBe(JSON.stringify({ personId: "p_admin" }));
  });

  test("the TELEMETRY_DEV_ADMIN bypass is refused in production", async () => {
    Object.assign(process.env, env({ TELEMETRY_DEV_ADMIN: "1" }));

    expect(devAdmin(env({ TELEMETRY_DEV_ADMIN: "1" }))).toBeNull();
    expect(await outcome(requireAdmin())).toContain("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(devAdmin(env({ NODE_ENV: "development", TELEMETRY_DEV_ADMIN: "1" }))).toEqual({
      personId: "dev",
    });
  });
});

/** The Account Server: a device code, then the token once approved, then `/v1/me` for it. */
function accountServer(options: {
  readonly approvedAs?: string;
  readonly tokenError?: string;
  readonly verificationUri?: string;
}) {
  const calls: Array<{ url: string; body: string }> = [];

  const fetcher: Fetcher = async (url, init) => {
    calls.push({ url, body: await new Response(init.body).text() });

    if (url === `${ISSUER}/api/auth/device/code`)
      return Response.json({
        device_code: "dc-minted",
        user_code: "ABCD-EFGH",
        verification_uri_complete:
          options.verificationUri ?? `${ISSUER}/device?user_code=ABCD-EFGH`,
        expires_in: 1800,
        interval: 5,
      });

    if (url === `${ISSUER}/api/auth/device/token`) {
      if (options.approvedAs === undefined)
        return Response.json(
          {
            error: options.tokenError ?? "authorization_pending",
            detail: "upstream-secret-detail",
          },
          { status: 400 }
        );

      return Response.json({ access_token: `cloud-token-${options.approvedAs}` });
    }

    if (url === `${ISSUER}/v1/me`) {
      const auth = new Headers(init.headers).get("Authorization") ?? "";

      return Response.json({ personId: auth.replace("Bearer cloud-token-", ""), login: "someone" });
    }

    return new Response("unexpected", { status: 500 });
  };

  return { fetcher, calls };
}

const deps = (fetcher: Fetcher, overrides: Record<string, string | undefined> = {}) => ({
  env: env(overrides),
  fetch: fetcher,
  store: memoryStore(() => NOW),
  now: () => NOW,
});

const request = (path: string, cookie?: string, ip = "198.51.100.7") => {
  const headers = new Headers({ "x-vercel-forwarded-for": ip });

  if (cookie !== undefined) headers.set("cookie", cookie);

  return new Request(`https://polaris.example.test/telemetry/sign-in/${path}`, {
    method: "POST",
    headers,
  });
};

const cookiesOf = (response: Response) => response.headers.getSetCookie();

const cookieValue = (response: Response, name: string) =>
  cookiesOf(response)
    .find((cookie) => cookie.startsWith(`${name}=`))
    ?.split(";")[0]
    ?.slice(name.length + 1);

const signInCookie = async (fetcher: Fetcher, d: ReturnType<typeof deps>) => {
  const started = await startSignIn(request("start"), d);

  return `polaris_telemetry_sign_in=${cookieValue(started, "polaris_telemetry_sign_in")}`;
};

describe("sign-in", () => {
  test("start keeps the device code in a signed cookie and gives the browser the user code only", async () => {
    const { fetcher } = accountServer({});
    const response = await startSignIn(request("start"), deps(fetcher));
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(text).toContain("ABCD-EFGH");
    expect(text).not.toContain("dc-minted");
    expect(cookiesOf(response)[0]).toMatch(
      /^polaris_telemetry_sign_in=[^;]+; Path=\/telemetry\/sign-in; Max-Age=900; HttpOnly; Secure; SameSite=Strict$/
    );
  });

  test("an admin's approval issues the site's own 12-hour session; the Cloud token is discarded", async () => {
    const { fetcher, calls } = accountServer({ approvedAs: "p_admin" });
    const d = deps(fetcher);
    const response = await pollSignIn(request("poll", await signInCookie(fetcher, d)), d);
    const session = cookieValue(response, "polaris_telemetry_session");

    expect(response.status).toBe(204);
    expect(cookiesOf(response).join("\n")).not.toContain("cloud-token");
    expect(cookiesOf(response)).toContain(
      `polaris_telemetry_session=${session}; Path=/telemetry; Max-Age=43200; HttpOnly; Secure; SameSite=Strict`
    );
    expect(readSession(session, d.env, NOW)).toEqual({ personId: "p_admin" });
    expect(calls.find((call) => call.url.endsWith("/device/token"))?.body).toContain("dc-minted");
    expect(calls.filter((call) => call.url.endsWith("/v1/me"))).toHaveLength(1);
  });

  test("a non-admin's approval is a 404 with no session", async () => {
    const { fetcher } = accountServer({ approvedAs: "p_member" });
    const d = deps(fetcher);
    const response = await pollSignIn(request("poll", await signInCookie(fetcher, d)), d);

    expect(response.status).toBe(404);
    expect(cookieValue(response, "polaris_telemetry_session")).toBeUndefined();
  });

  test("poll only polls device codes this server minted", async () => {
    const { fetcher, calls } = accountServer({ approvedAs: "p_admin" });

    const forged = `polaris_telemetry_sign_in=${Buffer.from(
      JSON.stringify({ d: "dc-stolen", exp: NOW / 1000 + 600 })
    ).toString("base64url")}.AAAA`;

    expect((await pollSignIn(request("poll"), deps(fetcher))).status).toBe(404);
    expect((await pollSignIn(request("poll", forged), deps(fetcher))).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  test("pending is a 202, and upstream errors are never echoed", async () => {
    const pending = accountServer({});
    const d = deps(pending.fetcher);
    const cookie = await signInCookie(pending.fetcher, d);

    expect((await pollSignIn(request("poll", cookie), d)).status).toBe(202);

    const expired = accountServer({ tokenError: "expired_token" });
    const response = await pollSignIn(request("poll", cookie), deps(expired.fetcher));

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });

  test("start refuses a verification link off the issuer", async () => {
    const { fetcher } = accountServer({ verificationUri: "https://phish.example.test/device" });
    const response = await startSignIn(request("start"), deps(fetcher));

    expect(response.status).toBe(502);
    expect(await response.text()).toBe("");
  });

  test("start and poll are rate limited per IP", async () => {
    const { fetcher } = accountServer({});
    const d = deps(fetcher);
    const cookie = await signInCookie(fetcher, d);

    for (let i = 1; i < SIGN_IN_LIMITS.start; i++) await startSignIn(request("start"), d);

    expect((await startSignIn(request("start"), d)).status).toBe(429);
    expect((await startSignIn(request("start", undefined, "203.0.113.9"), d)).status).toBe(200);

    for (let i = 0; i < SIGN_IN_LIMITS.poll; i++) await pollSignIn(request("poll", cookie), d);

    expect((await pollSignIn(request("poll", cookie), d)).status).toBe(429);
  });

  test("production without the session secret offers no sign-in", async () => {
    const { fetcher, calls } = accountServer({ approvedAs: "p_admin" });
    const d = deps(fetcher, { TELEMETRY_ADMIN_SESSION_SECRET: undefined });

    expect((await startSignIn(request("start"), d)).status).toBe(404);
    expect((await pollSignIn(request("poll"), d)).status).toBe(404);
    expect(calls).toHaveLength(0);
  });
});
