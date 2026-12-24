import { expect, test } from "bun:test";
import { redactText } from "./index.ts";

// Construct synthetic tokens at runtime so scanners do not flag the fixtures.
const alnum = (length: number) => "a1B2mN3pQ4".repeat(Math.ceil(length / 10)).slice(0, length);

const tokens = [
  ["Apify API token", ["apify", "_api_", alnum(36)]],
  ["Cloudflare user token", ["cfut", "_", alnum(46)]],
  ["Docker PAT", ["dckr", "_pat_", alnum(27)]],
  ["PlanetScale database password", ["pscale", "_pw_", alnum(43)]],
  ["PlanetScale service token", ["pscale", "_tkn_", alnum(43)]],
  ["Grafana service account", ["gl", "sa_", alnum(32), "_ab0909ff"]],
  ["Grafana Cloud token", ["gl", "c_eyJ", alnum(80)]],
  ["Sentry organization token", ["sntry", "s_", alnum(48), "_", alnum(42), "/"]],
  ["Sentry organization token with padding", ["sntry", "s_", alnum(46), "==_", alnum(42), "+"]],
  ["Tailscale auth key", ["tskey", "-auth-", alnum(12), "-", alnum(32)]],
  [
    "Tailscale wrapped auth key",
    ["tskey", "-auth-", alnum(24), "--TL", alnum(80), "/+-", alnum(42), "+"],
  ],
  ["xAI API key", ["xai", "-", alnum(80)]],
  ["Tavily API key", ["tvly", "-dev-", alnum(32)]],
  ["Fly scoped token", ["FlyV1", " fm", "2_", alnum(128), "/+=="]],
  ["Google refresh token", ["1", "//0", alnum(42)]],
  ["Notion token", ["ntn", "_", alnum(50)]],
  ["Replicate token", ["r8", "_", alnum(35), "-_"]],
  ["Shopify access token", ["shp", "at_", "ab09".repeat(8)]],
  ["Shopify delegate access token", ["shp", "pa_", "ab09".repeat(8)]],
  ["Supabase PAT", ["sbp", "_", "ab09".repeat(10)]],
  ["1Password service account", ["ops", "_ey", "J", alnum(632)]],
] as const;

test.each(tokens)("redacts a bare %s (V-529)", (_name, parts) => {
  expect(redactText(`got (${parts.join("")}), then continued`)).toBe(
    "got ([redacted]), then continued"
  );
});

test.each([
  `r8_${alnum(36)}`,
  `r8_${alnum(38)}`,
  `r8_${"rewrite".repeat(5)}xx`,
  `ops_${"deployment".repeat(16)}.json`,
  `ops_eyJ${alnum(12)}`,
  `secret_${alnum(50)}.json`,
  `fly_${alnum(80)}.toml`,
  `path/1//0${alnum(42)}`,
])("keeps a near-miss vendor shape: %s (V-529)", (text) => {
  expect(redactText(text)).toBe(text);
});
