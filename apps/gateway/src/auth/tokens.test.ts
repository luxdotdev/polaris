import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PersonId } from "@polaris/protocol";
import { Schema } from "effect";
import { startFakeIssuer, type FakeIssuer } from "../testing/issuer.ts";
import { tokenVerifier } from "./tokens.ts";

const RESOURCE = "https://mcp.example.dev/mcp";

const P1 = Schema.decodeSync(PersonId)("p1");

let issuer: FakeIssuer;

beforeAll(async () => {
  issuer = await startFakeIssuer();
});

afterAll(() => issuer.stop());

const verifier = () => tokenVerifier({ issuer: issuer.origin, resource: RESOURCE });

describe("access tokens", () => {
  test("a Remote Agent's token names its person and client", async () => {
    const token = await issuer.access(RESOURCE, { sub: "p1", azp: "https://claude.ai/client" });

    expect(await verifier().access(token)).toEqual({
      ok: true,
      value: { personId: P1, clientId: "https://claude.ai/client" },
    });
  });

  test.each([
    ["another gateway's audience", { aud: "https://other.example/mcp" }, "invalid"],
    [
      "a Telemetry MCP token",
      { aud: "https://polaris.example/api/telemetry/mcp", scope: "telemetry offline_access" },
      "invalid",
    ],
    ["the telemetry scope, even for this gateway", { scope: "telemetry offline_access" }, "scope"],
    ["a registration token's typ", { typ: "polaris-registration+jwt" }, "invalid"],
    ["an expired token", { expiresInS: -120 }, "invalid"],
    ["no azp", { azp: "" }, "invalid"],
    ["no agent scope", { scope: "offline_access" }, "scope"],
  ] as const)("%s is refused", async (_, options, reason) => {
    const token = await issuer.access(RESOURCE, { sub: "p1", ...options });

    expect(await verifier().access(token)).toEqual({ ok: false, reason });
  });

  test("an issuer whose keys can't be fetched refuses everything as unavailable", async () => {
    const token = await issuer.access(RESOURCE, { sub: "p1" });
    const down = tokenVerifier({ issuer: "http://127.0.0.1:9", resource: RESOURCE });

    expect(await down.access(token)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("registration tokens", () => {
  test("are accepted on the registry and nowhere else, and access tokens never there", async () => {
    const registration = await issuer.registration(RESOURCE, "p1");
    const access = await issuer.access(RESOURCE, { sub: "p1" });

    expect(await verifier().registration(registration)).toEqual({ ok: true, value: P1 });
    expect(await verifier().access(registration)).toEqual({ ok: false, reason: "invalid" });
    expect(await verifier().registration(access)).toEqual({ ok: false, reason: "invalid" });
  });
});
