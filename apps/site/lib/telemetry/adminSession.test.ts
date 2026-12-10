import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  gateStartupWarning,
  hideFromVisitor,
  issueSession,
  readSession,
  SESSION_TTL_S,
} from "./adminSession";
import { adminStore } from "./adminStore";

const SECRET = "test-secret-0123456789abcdefghijklmnopqrstuv";

const now = Date.UTC(2026, 11, 9, 12);

const env = {
  NODE_ENV: "production",
  TELEMETRY_ADMIN_SESSION_SECRET: SECRET,
  TELEMETRY_ADMIN_PERSON_IDS: "p_admin",
  KV_REST_API_URL: "https://store.example.test",
  KV_REST_API_TOKEN: "synthetic",
};

const key = (secret: string) => new TextEncoder().encode(secret);

const store = adminStore({ NODE_ENV: "test" });

if (store === null) throw new Error("Test admin store is missing");

const generation = await store.generationForSignIn();

const session = issueSession(key(SECRET), "p_admin", generation, now);

describe("the site session", () => {
  test("admits an allowlisted person for 12 hours, then expires", async () => {
    expect(await readSession(session, env, now, store)).toEqual({ personId: "p_admin" });
    expect(await readSession(session, env, now + (SESSION_TTL_S - 1) * 1000, store)).not.toBeNull();
    expect(await readSession(session, env, now + SESSION_TTL_S * 1000, store)).toBeNull();
  });

  test("rejects a tampered payload with the old signature and a cookie signed with another secret", async () => {
    const [, signature] = session.split(".");
    const member = issueSession(key(SECRET), "p_member", generation, now);
    const [memberBody] = member.split(".");
    const wrongSecret = issueSession(key("another-secret"), "p_admin", generation, now);

    expect(await readSession(`${memberBody}.${signature}`, env, now, store)).toBeNull();
    expect(await readSession(wrongSecret, env, now, store)).toBeNull();
  });

  test("rejects a correctly signed legacy cookie without a generation", async () => {
    const iat = now / 1000;

    const legacy = Buffer.from(
      JSON.stringify({ p: "p_admin", iat, exp: iat + SESSION_TTL_S })
    ).toString("base64url");

    const mac = createHmac("sha256", key(SECRET)).update(`session.${legacy}`).digest("base64url");

    expect(await readSession(`${legacy}.${mac}`, env, now, store)).toBeNull();
  });

  test("removing the person from the allowlist takes effect on the next request", async () => {
    expect(
      await readSession(session, { ...env, TELEMETRY_ADMIN_PERSON_IDS: "p_other" }, now, store)
    ).toBeNull();
  });

  test.each([
    ["x".repeat(31), null],
    ["é".repeat(16), { personId: "p_admin" }],
  ])("enforces the minimum secret length in bytes: %s", async (secret, expected) => {
    const token = issueSession(key(secret), "p_admin", generation, now);
    expect(
      await readSession(token, { ...env, TELEMETRY_ADMIN_SESSION_SECRET: secret }, now, store)
    ).toEqual(expected);
  });
});

describe("the proxy gate", () => {
  test("shows only the exact sign-in routes to a visitor, not dashboards or retired polling", async () => {
    for (const path of [
      "/telemetry",
      "/telemetry/latency",
      "/telemetry/sign-in-x",
      "/telemetry/sign-in/poll",
    ]) {
      expect(await hideFromVisitor(path, undefined, env, now, store)).toBe(true);
    }

    for (const path of [
      "/telemetry/sign-in",
      "/telemetry/sign-in/start",
      "/telemetry/sign-in/callback",
    ]) {
      expect(await hideFromVisitor(path, undefined, env, now, store)).toBe(false);
    }

    expect(await hideFromVisitor("/telemetry/latency", session, env, now, store)).toBe(false);
  });

  test("production without a secret, allowlist or shared Redis hides sign-in and warns", async () => {
    const missingSecret = { ...env, TELEMETRY_ADMIN_SESSION_SECRET: undefined };
    const missingAllowlist = { ...env, TELEMETRY_ADMIN_PERSON_IDS: "" };
    const missingStore = { ...env, KV_REST_API_TOKEN: undefined };

    for (const disabled of [missingSecret, missingAllowlist, missingStore]) {
      expect(await hideFromVisitor("/telemetry/sign-in", undefined, disabled, now)).toBe(true);
      expect(await hideFromVisitor("/telemetry/latency", session, disabled, now)).toBe(true);
    }

    expect(gateStartupWarning(missingSecret)).toContain(
      "TELEMETRY_ADMIN_SESSION_SECRET (at least 32 bytes)"
    );
    expect(gateStartupWarning(missingAllowlist)).toContain("TELEMETRY_ADMIN_PERSON_IDS");
    expect(gateStartupWarning(missingStore)).toContain("KV_REST_API_URL and KV_REST_API_TOKEN");
    expect(gateStartupWarning({ ...missingStore, NODE_ENV: "development" })).toBeNull();
    expect(gateStartupWarning(env)).toBeNull();
  });

  test("production ignores the development bypass", async () => {
    const bypass = { ...env, TELEMETRY_DEV_ADMIN: "1" };
    expect(await hideFromVisitor("/telemetry/latency", undefined, bypass, now, store)).toBe(true);
    expect(
      await hideFromVisitor(
        "/telemetry/latency",
        undefined,
        { ...bypass, NODE_ENV: "development" },
        now,
        store
      )
    ).toBe(false);
  });
});
