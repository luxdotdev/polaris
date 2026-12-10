import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText } from "./redact.ts";

const secret = gen
  .array(gen.constantFrom(..."abcXYZ0129-_.!@#$%^*,;&+/=".split("")), {
    minLength: 6,
    maxLength: 12,
  })
  .map((cs) => cs.join(""))
  .map((s) => `S3cr${s}`);

const key = gen.constantFrom(
  "password",
  "api_key",
  "token",
  "authToken",
  "client_secret",
  "pwd",
  "session"
);

const sep = gen.constantFrom("=", ": ", "=", ":");

const filler = gen.constantFrom(
  "",
  "ok ",
  "x=1 ",
  "see https://example.com/a?b=1 ",
  "\n",
  "(",
  "'",
  '"',
  "{",
  "&"
);

const quote = gen.constantFrom("", "'", '"');

const contexts = gen.constantFrom(
  "kv",
  "url-query",
  "url-userinfo",
  "bearer",
  "cli-flag",
  "json",
  "env",
  "url-then-kv"
);

const render = (ctx: string, k: string, s: string, sp: string, q: string): string => {
  switch (ctx) {
    case "kv":
      return `${k}${sp}${q}${s}${q}`;
    case "url-query":
      return `https://h.example/p?x=1&${k}=${s}#f`;
    case "url-userinfo":
      return `postgres://user:${s}@db.example:5432/x`;
    case "bearer":
      return `Authorization: Bearer ${s}`;
    case "cli-flag":
      return `--${k.replace(/_/g, "-")} ${q}${s}${q}`;
    case "json":
      return `{"${k}":"${s}"}`;
    case "env":
      return `${k.toUpperCase()}=${s}`;
    default:
      return `https://h.example/p ${k}=${s}`;
  }
};

propTest(
  "redactText removes the secret in every context",
  property(contexts, key, secret, sep, quote, filler, filler, (ctx, k, s, sp, q, pre, post) => {
    const v = ctx.startsWith("url") ? encodeURIComponent(s) : s;
    const out = redactText(`${pre}${render(ctx, k, v, sp, q)}${post}`);

    for (const part of v.split(/[,;&\s]/).filter((p) => p.length >= 4))
      expect(out.includes(part), `leaked:${ctx}`).toBe(false);
  })
);

propTest(
  "redactText is idempotent",
  property(contexts, key, secret, sep, quote, filler, filler, (ctx, k, s, sp, q, pre, post) => {
    const once = redactText(`${pre}${render(ctx, k, s, sp, q)}${post}`);
    expect(redactText(once), "idempotent").toBe(once);
  })
);
