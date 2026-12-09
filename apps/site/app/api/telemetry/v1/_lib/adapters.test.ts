import type { Fetcher } from "./http";
import { expect, test } from "bun:test";
import { InstallationId, ProfileId } from "@polaris/telemetry";
import { Schema } from "effect";
import { RELEASES_API } from "../../../update/_lib/releases";
import { axiomIngest } from "./axiom";
import { guarded } from "./http";
import { r2Presign } from "./r2";
import { createReleasedVersions } from "./releases";
import { createTelemetryRoutes } from "./runtime";
import { upstashTelemetry } from "./store";
import { corrupt, registration } from "./test-fixtures";

const now = () => Date.parse("2026-12-09T12:24:00Z");

const ip = "203.0.113.177";

const json = Schema.decodeUnknownSync(Schema.Json);

const redisCommand = Schema.decodeUnknownSync(
  Schema.Array(Schema.Union([Schema.String, Schema.Number]))
);

function inputRequest() {
  return new Request("https://example.test/api", {
    method: "POST",
    headers: { "x-vercel-forwarded-for": ip },
  });
}

test("telemetry is unavailable without a shared store rather than relying on ephemeral key pins", async () => {
  const routes = createTelemetryRoutes({});

  for (const route of Object.values(routes)) expect((await route(inputRequest())).status).toBe(503);
});

test("shared limiter uses only Vercel's source and deletes the raw IP before the route handles a limit", async () => {
  const commands: Array<ReadonlyArray<string | number>> = [];
  const counts = new Map<string | number | undefined, number>();

  const store = upstashTelemetry({
    url: "https://redis.test",
    token: "test-token",
    vercel: true,
    now,
    fetcher: async (input, init) => {
      const command = redisCommand(await new Request(input, init).json());
      const key = command[4];
      const count = (counts.get(key) ?? 0) + 1;

      counts.set(key, count);
      commands.push(command);

      return Response.json({ result: Number(count <= Number(command[6])) });
    },
  });

  const route = guarded(store.admit, "profiles", async () => new Response(null, { status: 204 }));

  for (let attempt = 0; attempt < 15; attempt += 1) {
    const incoming = inputRequest();

    incoming.headers.set("x-forwarded-for", `198.51.100.${attempt}`);
    expect((await route(incoming)).status).toBe(204);
  }

  const limited = await route(inputRequest());

  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("60");
  expect(await limited.text()).not.toContain(ip);
  const next = inputRequest();

  next.headers.set("x-vercel-forwarded-for", "203.0.113.178");
  expect((await route(next)).status).toBe(204);
  expect(JSON.stringify(commands)).not.toContain(ip);
  expect(JSON.stringify(commands)).not.toContain("198.51.100");
  expect(counts.size).toBe(2);
});

test("an Upstash error is sanitized even when a backend includes the IP in its response", async () => {
  const store = upstashTelemetry({
    url: "https://redis.test",
    token: "test-token",
    vercel: true,
    now,
    fetcher: async () => Response.json({ error: ip }),
  });

  const response = await guarded(
    store.admit,
    "register",
    async () => new Response(null)
  )(inputRequest());

  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain(ip);
});

test("Upstash registration is atomic across independent route instances", async () => {
  const entries = new Map<string, string>();

  const fetcher: Fetcher = async (input, init) => {
    const [op, key, value, flag] = redisCommand(await new Request(input, init).json()).map(String);

    if (!key) return new Response(null, { status: 400 });

    if (op === "GET") return Response.json({ result: entries.get(key) ?? null });

    if (flag === "NX" && entries.has(key)) return Response.json({ result: null });

    if (op === "SET" && value) entries.set(key, value);

    return Response.json({ result: "OK" });
  };

  const config = { url: "https://redis.test", token: "test-token", vercel: false, fetcher };
  const id = InstallationId.make("8".repeat(32));
  const first = registration.publicKeys;
  const second = { ...first, ed25519: corrupt(first.ed25519) };
  const one = upstashTelemetry({ ...config, now: () => Date.parse("2026-12-01T23:59:59Z") });
  const two = upstashTelemetry({ ...config, now });

  expect(await one.register(id, first)).toBe(true);
  expect(await two.register(id, second)).toBe(false);
  expect(await two.getRegistration(id)).toEqual({
    publicKeys: first,
    registrationDay: "2026-12-01",
  });

  const pinKey = [...entries.keys()][0];

  if (!pinKey) throw new Error("Expected a pin");
  entries.set(pinKey, JSON.stringify(first));
  expect(await two.register(id, first)).toBe(false);
  expect(await two.getRegistration(id)).toEqual({ publicKeys: first, registrationDay: null });
});

test("release versions come from the update feed and must match the published channel", async () => {
  const urls: string[] = [];
  const live = { draft: false, prerelease: false, published_at: "2026-11-30T00:01:00Z" };

  const released = createReleasedVersions(async (url) => {
    urls.push(String(url));

    return Response.json([
      { ...live, tag_name: "v2.0.0" },
      { ...live, tag_name: "v1.9.0" },
      { ...live, tag_name: "v3.0.0", draft: true, published_at: null },
      { ...live, tag_name: "v2.1.0-nightly.20261209", prerelease: true },
      { ...live, tag_name: "v4.0.0", published_at: "2027-01-01T00:01:00Z" },
    ]);
  }, now);

  expect(await released({ channel: "stable", appVersion: "2.0.0" })).toBe(true);
  expect(await released({ channel: "stable", appVersion: "1.9.0" })).toBe(true);
  expect(await released({ channel: "nightly", appVersion: "2.1.0-nightly.20261209" })).toBe(true);
  expect(await released({ channel: "stable", appVersion: "2.1.0-nightly.20261209" })).toBe(false);
  expect(await released({ channel: "stable", appVersion: "3.0.0" })).toBe(false);
  expect(await released({ channel: "stable", appVersion: "4.0.0" })).toBe(false);
  expect(urls).toEqual([RELEASES_API]);
});

test.each([
  [200, { ingested: 1, failed: 0 }, "confirmed"],
  [200, { ingested: 0, failed: 1 }, "refused"],
  [200, {}, "unknown"],
  [403, {}, "refused"],
  [503, {}, "unknown"],
] as const)(
  "Axiom HTTP %d response is classified without trusting status alone",
  async (status, body, expected) => {
    const row = { hour: "2026-12-09T10:00:00Z", processKind: "daemon" };
    const sent: Array<{ url: string; headers: Record<string, string>; body: Schema.Json }> = [];

    const ingest = axiomIngest("test-token", "us-east-1", async (input, init) => {
      const request = new Request(input, init);

      sent.push({
        url: request.url,
        headers: Object.fromEntries(request.headers),
        body: json(await request.json()),
      });

      return Response.json(body, { status });
    });

    expect(await ingest("telemetry-reports", row)).toBe(expected);
    expect(sent).toEqual([
      {
        url: "https://us-east-1.aws.edge.axiom.co/v1/ingest/telemetry-reports?timestamp-field=hour",
        headers: { authorization: "Bearer test-token", "content-type": "application/json" },
        body: row,
      },
    ]);
  }
);

test("the real R2 presigner binds object, expiry, content length, content type and create-only semantics", async () => {
  const accountId = "c".repeat(32);

  const presign = r2Presign(
    {
      accountId,
      bucket: "telemetry-profiles",
      accessKeyId: "test-key",
      secretAccessKey: "test-secret",
    },
    now
  );

  const installationId = InstallationId.make("d".repeat(32));
  const id = ProfileId.make("e".repeat(32));

  const put = {
    id,
    installationId,
    byteLength: 1_250,
    sha256Hex: "f".repeat(64),
    expiresAtUnixSeconds: now() / 1_000 + 37,
  };

  const result = await presign(put);
  const url = new URL(result.url);
  const other = new URL((await presign({ ...put, byteLength: 1_251 })).url);

  expect(url.origin).toBe(`https://${accountId}.r2.cloudflarestorage.com`);
  expect(url.pathname).toBe(`/telemetry-profiles/${installationId}/${id}`);
  expect(url.searchParams.get("X-Amz-Expires")).toBe("37");
  expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
    "content-length;content-type;host;if-none-match;x-amz-meta-sha256"
  );
  expect(url.searchParams.get("X-Amz-Signature")).not.toBe(
    other.searchParams.get("X-Amz-Signature")
  );
  expect(result.headers).toEqual({
    "content-type": "application/gzip",
    "content-length": "1250",
    "if-none-match": "*",
    "x-amz-meta-sha256": "f".repeat(64),
  });
  expect(result.url).not.toContain("test-secret");
});
