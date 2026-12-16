import { expect, test } from "bun:test";
import { ConfigProvider, Effect, Redacted } from "effect";
import { readConfig } from "../config.ts";

const read = (env: Record<string, string>) => {
  const provider = ConfigProvider.fromUnknown({
    BETTER_AUTH_URL: "https://auth.example",
    DATABASE_URL: "postgres://localhost/test",
    BETTER_AUTH_SECRET: "test server secret",
    GITHUB_CLIENT_ID: "test github",
    GITHUB_CLIENT_SECRET: "test github secret",
    ...env,
  });

  return Effect.runSync(Effect.provideService(readConfig, ConfigProvider.ConfigProvider, provider))
    .webApp;
};

test("Web App redirects require explicitly configured secure origins and a client secret", () => {
  expect(read({})).toBeUndefined();
  const WEB_APP_ORIGINS = "https://app.example, http://127.0.0.1:3000";
  expect(() => read({ WEB_APP_ORIGINS })).toThrow();
  const config = read({ WEB_APP_ORIGINS, WEB_APP_CLIENT_SECRET: "client secret" });
  expect(config?.origins).toEqual(["https://app.example", "http://127.0.0.1:3000"]);

  if (!config) throw new Error("Missing Web App config");
  expect(Redacted.value(config.secret)).toBe("client secret");

  for (const bad of [
    "http://app.example",
    "https://app.example/",
    "https://app.example/path",
    "https://a@app.example",
    "https://app.example?query",
    "https://app.example#fragment",
  ]) {
    expect(() =>
      read({ WEB_APP_ORIGINS: `https://ok.example,${bad}`, WEB_APP_CLIENT_SECRET: "secret" })
    ).toThrow();
  }
});
