import { describe, expect, test } from "bun:test";
import { authorize, devAdmin, type Fetcher } from "./admin";
import { pollSignIn } from "./signIn";

const ME = { personId: "p_admin", login: "octocat", name: "The Octocat" };

/** The Account Server's `/v1/me`: 200 for the one valid token, 401 for anything else. */
const accountServer =
  (validToken = "good"): Fetcher =>
  async (url, init) => {
    const auth = new Headers(init.headers).get("Authorization");

    if (!url.endsWith("/v1/me")) return new Response("{}", { status: 404 });

    return auth === `Bearer ${validToken}`
      ? Response.json(ME)
      : new Response(null, { status: 401 });
  };

const env = (ids: string) => ({ TELEMETRY_ADMIN_PERSON_IDS: ids });

describe("authorize", () => {
  test("lets in an allowlisted person and nobody else", async () => {
    expect(
      await authorize({ token: "good", env: env("p_other, p_admin"), fetch: accountServer() })
    ).toEqual({
      personId: "p_admin",
      login: "octocat",
    });

    expect(
      await authorize({ token: "good", env: env("p_other"), fetch: accountServer() })
    ).toBeNull();
    expect(
      await authorize({ token: "bad", env: env("p_admin"), fetch: accountServer() })
    ).toBeNull();
    expect(
      await authorize({ token: undefined, env: env("p_admin"), fetch: accountServer() })
    ).toBeNull();
  });

  test("an allowlist of logins admits nobody: only person IDs count", async () => {
    expect(
      await authorize({ token: "good", env: env("octocat"), fetch: accountServer() })
    ).toBeNull();
  });

  test("an empty allowlist or an unreachable Account Server admits nobody", async () => {
    expect(await authorize({ token: "good", env: env(""), fetch: accountServer() })).toBeNull();

    const down: Fetcher = async () => {
      throw new Error("offline");
    };

    expect(await authorize({ token: "good", env: env("p_admin"), fetch: down })).toBeNull();
  });

  test("asks the configured issuer, not Polaris Cloud, when one is set", async () => {
    const urls: Array<string> = [];

    const recording: Fetcher = async (url, init) => {
      urls.push(url);

      return accountServer()(url, init);
    };

    await authorize({
      token: "good",
      env: { ...env("p_admin"), TELEMETRY_ACCOUNT_ISSUER: "https://accounts.example.test/" },
      fetch: recording,
    });

    expect(urls).toEqual(["https://accounts.example.test/v1/me"]);
  });
});

describe("devAdmin", () => {
  test("skips sign-in only outside production", () => {
    expect(devAdmin({ NODE_ENV: "development", TELEMETRY_DEV_ADMIN: "1" })?.login).toBe("dev");
    expect(devAdmin({ NODE_ENV: "production", TELEMETRY_DEV_ADMIN: "1" })).toBeNull();
    expect(devAdmin({ NODE_ENV: "development" })).toBeNull();
  });
});

describe("pollSignIn", () => {
  const deviceFlow =
    (tokenResponse: Response): Fetcher =>
    async (url, init) =>
      url.endsWith("/api/auth/device/token") ? tokenResponse.clone() : accountServer()(url, init);

  test("hands back the session token only for an allowlisted person", async () => {
    const approved = deviceFlow(Response.json({ access_token: "good" }));

    expect(await pollSignIn(env("p_admin"), approved, "dc")).toEqual({
      status: "admin",
      token: "good",
      admin: { personId: "p_admin", login: "octocat" },
    });

    expect(await pollSignIn(env("p_other"), approved, "dc")).toEqual({ status: "denied" });
  });

  test("keeps waiting while the code is unapproved, and stops when it expires", async () => {
    const pending = deviceFlow(Response.json({ error: "authorization_pending" }, { status: 400 }));
    const expired = deviceFlow(Response.json({ error: "expired_token" }, { status: 400 }));

    expect(await pollSignIn(env("p_admin"), pending, "dc")).toEqual({ status: "pending" });
    expect(await pollSignIn(env("p_admin"), expired, "dc")).toEqual({ status: "denied" });
  });
});
