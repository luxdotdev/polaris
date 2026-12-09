import { expect, test } from "bun:test";
import { Schema } from "effect";
import type { Fetcher } from "./http";
import { createReleasedVersions } from "./releases";
import { reportsRoute } from "./reports";
import { createTelemetryReleaseRefresh } from "./runtime";
import { upstashTelemetry } from "./store";
import { fakeAxiom, fakeStore, NOW, registration, request, signReport } from "./test-fixtures";

const argsOf = Schema.decodeUnknownSync(Schema.Array(Schema.Union([Schema.String, Schema.Number])));

const redisUrl = "https://redis.test";

const githubToken = "test-github-token";

const cronSecret = "test-cron-secret";

const retired = "2.1.0-nightly.20261201";

const oldest = "0.9.0";

const live = { draft: false, prerelease: false, published_at: "2026-12-01T00:00:00Z" };

const nextPage = {
  Link: '<https://example.test/>; rel="next", <https://example.test/>; rel="last"',
};

function releaseRedis(now: () => number): Fetcher {
  const versions = new Set<string>();
  const strings = new Map<string, { value: string; until: number }>();

  return async (input, init) => {
    const [op, key, ...args] = argsOf(await new Request(input, init).json()).map(String);

    if (!key) throw new Error("Expected a Redis key");
    const entry = strings.get(key);
    const current = entry && entry.until > now() ? entry.value : null;

    switch (op) {
      case "SET": {
        if (args.includes("NX") && current !== null) return Response.json({ result: null });
        const [value = ""] = args;
        const ttl = Number(args[args.indexOf("EX") + 1]) * 1_000;

        strings.set(key, { value, until: now() + ttl });

        return Response.json({ result: "OK" });
      }

      case "GET":
        return Response.json({ result: current });
      case "SISMEMBER":
        return Response.json({ result: Number(versions.has(args[0] ?? "")) });
      case "SADD": {
        const before = versions.size;

        for (const version of args) versions.add(version);

        return Response.json({ result: versions.size - before });
      }

      default:
        throw new Error(`Unexpected Redis operation: ${op}`);
    }
  };
}

const cronRequest = (secret?: string) =>
  new Request("https://telemetry.test/api/telemetry/refresh-releases", {
    headers: secret ? { Authorization: `Bearer ${secret}` } : {},
  });

const releaseEnv = { KV_REST_API_URL: redisUrl, KV_REST_API_TOKEN: "test-redis" };

function lookup(fetcher: Fetcher, now: () => number) {
  const { releaseHistory } = upstashTelemetry({
    sourceSecret: "test-source-secret",
    url: redisUrl,
    token: "test-redis",
    vercel: false,
    fetcher,
  });

  return createReleasedVersions(releaseHistory, { fetcher, now });
}

test("the authorized hourly refresh archives all pages; a pruned Nightly and old Stable survive a GitHub outage", async () => {
  let time = NOW;
  const now = () => time;
  const redis = releaseRedis(now);
  let rotated = false;
  let unavailable = false;
  const calls: Array<{ page: string | null; auth: string | null }> = [];

  const fetcher: Fetcher = async (input, init) => {
    const url = new URL(input);

    if (url.origin === redisUrl) return redis(input, init);
    expect(url.origin).toBe("https://api.github.com");
    expect(url.pathname).toBe("/repos/luxdotdev/polaris/releases");
    expect(url.searchParams.get("per_page")).toBe("100");
    const page = url.searchParams.get("page");

    calls.push({ page, auth: new Headers(init.headers).get("authorization") });

    if (unavailable) return new Response(null, { status: 403 });

    if (rotated)
      return Response.json([{ ...live, tag_name: "v2.1.0-nightly.20261209", prerelease: true }]);

    if (page === "2") {
      return Response.json([
        { ...live, tag_name: `v${oldest}` },
        { ...live, tag_name: `v${retired}`, prerelease: true },
      ]);
    }

    return Response.json(
      [
        { ...live, tag_name: "v2.0.0" },
        { ...live, tag_name: "v3.0.0", draft: true, published_at: null },
        { ...live, tag_name: "v4.0.0", published_at: "2027-01-01T00:00:00Z" },
        { ...live, tag_name: "v2.1.0-rc.1", prerelease: true },
      ],
      { headers: nextPage }
    );
  };

  const run = createTelemetryReleaseRefresh(
    { ...releaseEnv, CRON_SECRET: cronSecret, GITHUB_TOKEN: githubToken },
    fetcher,
    now
  );

  expect((await run(cronRequest())).status).toBe(404);
  expect((await run(cronRequest("incorrect"))).status).toBe(404);
  const unconfigured = createTelemetryReleaseRefresh(releaseEnv, fetcher, now);

  expect((await unconfigured(cronRequest(cronSecret))).status).toBe(404);
  expect(calls).toHaveLength(0);
  expect((await run(cronRequest(cronSecret))).status).toBe(204);
  expect(calls).toEqual([
    { page: "1", auth: `Bearer ${githubToken}` },
    { page: "2", auth: `Bearer ${githubToken}` },
  ]);

  const { has } = lookup(fetcher, now);

  expect(await has({ channel: "stable", appVersion: "2.0.0" })).toBe(true);
  expect(await has({ channel: "stable", appVersion: retired })).toBe(false);
  expect(await has({ channel: "stable", appVersion: "3.0.0" })).toBe(false);
  expect(await has({ channel: "stable", appVersion: "4.0.0" })).toBe(false);
  expect(await has({ channel: "nightly", appVersion: "2.1.0-rc.1" })).toBe(false);
  expect(calls).toHaveLength(2);

  time += 3_600_000;
  rotated = true;
  expect((await run(cronRequest(cronSecret))).status).toBe(204);
  expect(await lookup(fetcher, now).has({ channel: "nightly", appVersion: retired })).toBe(true);
  expect(calls).toHaveLength(3);

  time += 3_600_000;
  unavailable = true;
  expect((await run(cronRequest(cronSecret))).status).toBe(503);
  const cold = lookup(fetcher, now);
  const { store, keys } = fakeStore();
  const { ingest, writes } = fakeAxiom();

  keys.set(registration.installationId, registration.publicKeys);

  const post = reportsRoute({
    store,
    released: cold.has,
    ingest,
    admit: async () => true,
    now,
    seedIds: new Set(),
  });

  const report = await signReport({ channel: "nightly", appVersion: retired });

  expect((await post(request(report))).status).toBe(204);
  expect(await cold.has({ channel: "stable", appVersion: oldest })).toBe(true);
  expect(writes).toHaveLength(1);
  expect(calls).toHaveLength(4);
  const unknown = await signReport({ appVersion: "9.9.9", hour: "2026-12-09T11:00:00Z" });

  expect((await post(request(unknown))).status).toBe(503);
  expect(writes).toHaveLength(1);
  expect(calls).toHaveLength(4);
});

test("on-demand refresh records a verified page but does not reject unknown versions after a partial outage", async () => {
  const now = () => NOW;
  const redis = releaseRedis(now);

  const fetcher: Fetcher = async (input, init) => {
    const url = new URL(input);

    if (url.origin === redisUrl) return redis(input, init);
    expect(new Headers(init.headers).has("authorization")).toBe(false);

    if (url.searchParams.get("page") === "1") {
      return Response.json([{ ...live, tag_name: `v${retired}`, prerelease: true }], {
        headers: nextPage,
      });
    }

    return new Response(null, { status: 503 });
  };

  const { has } = lookup(fetcher, now);

  expect(await has({ channel: "nightly", appVersion: retired })).toBe(true);

  const refused = await has({ channel: "stable", appVersion: "9.9.9" }).then(
    () => false,
    () => true
  );

  expect(refused).toBe(true);
});
