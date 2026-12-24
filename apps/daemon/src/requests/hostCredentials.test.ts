import { expect, test } from "bun:test";
import {
  credentialsIn,
  credentialsOf,
  hostHoldsCredential,
  isCredential,
} from "./hostCredentials.ts";

const held = (url: string, value: string) =>
  hostHoldsCredential(url, URL.canParse(url) ? new URL(url).origin : "", [value]);

test("a credential is refused in the host even when a separator inside it ends the host (V-314)", () => {
  expect(held("https://s3cr3tValue.example.com/x", "s3cr3tValue")).toBe(true);
  expect(held("https://abcdef/ghijkl.example.com/x", "abcdef/ghijkl")).toBe(true);
  expect(held("https://abcdef?ghijkl", "abcdef?ghijkl")).toBe(true);
  expect(held("https://u:p@s3cr3tValue.example.com", "s3cr3tValue")).toBe(true);
  // The first occurrence is in the user info, the second in the host.
  expect(held("https://s3cr3tValue@s3cr3tValue.example.com", "s3cr3tValue")).toBe(true);
});

test("a credential in the user info, path or query of a URL is allowed", () => {
  for (const url of [
    "https://u:s3cr3tValue@example.com/",
    "https://example.com/s3cr3tValue",
    "https://example.com?key=s3cr3tValue",
    "https://example.com/a@s3cr3tValue",
  ])
    expect(held(url, "s3cr3tValue"), url).toBe(false);
});

test("a secret is a credential by its name or shape, and a place never by its name", () => {
  for (const name of ["API_TOKEN", "$dotenv GITHUB_PAT", "SESSION_JWT", "DB_PASSWORD", "TOKEN_A"])
    expect(isCredential(name, "plainvalue1"), name).toBe(true);

  for (const name of ["API_HOST", "AUTH_HOST", "TOKEN_URL", "$dotenv SECRET_DOMAIN", "PATH_ID"])
    expect(isCredential(name, "auth.example.com"), name).toBe(false);

  expect(isCredential("WHATEVER", `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`)).toBe(true);
  expect(isCredential("DB_SECRET", "postgres://db.example.com/app")).toBe(false);
});

test("the credentials inside a URL or JSON variable count, its host and plain words don't", () => {
  const url = "postgres://bob:s3cr3t-pw9@db.example.com/app";

  expect(credentialsOf("DATABASE_URL", url)).toEqual(["s3cr3t-pw9"]);
  const parts = credentialsOf("CONFIG", '{"token":"tok-Plain-123","host":"db.example.com"}');
  expect(parts).toContain("tok-Plain-123");
  expect(parts).not.toContain("db.example.com");
  expect(credentialsIn({ DATABASE_URL: url, DB_PASSWORD: "postgres" })).toEqual(["s3cr3t-pw9"]);
});
