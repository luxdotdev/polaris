import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText } from "./redact.ts";

// A generated secret cannot also be the next unquoted key=value pair.
const secret = gen
  .array(gen.constantFrom(..."abcXYZ0129-_.!@#$%^*,;&+/~".split("")), {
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

const filler = gen
  .constantFrom("", "ok ", " x=1 ", "see https://example.com/a?b=1 ", "\n", "(", "'", '"', "{", "&")
  .map<string>((text) => text);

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
  }).example(["kv", "password", "abc", "=", "'", "", "tail"])
);

propTest(
  "redactText removes credentials without changing adjacent text",
  property(
    secret.map((value) => `password=${value},page=2`),
    gen.constant<string>("password=[redacted],page=2"),
    (input, expected) => {
      const once = redactText(input);
      expect(once).toBe(expected);
      expect(redactText(once)).toBe(once);
    }
  )
    .example(["Authorization: token ghx123", "Authorization: token [redacted]"])
    .example([
      'proxy-Authorization: Digest username="admin", response="pass"\nstatus=200',
      "proxy-Authorization: Digest [redacted]\nstatus=200",
    ])
    .example(["Authorization: Bearer hello+more/words==", "Authorization: Bearer [redacted]"])
    .example(["Authorization: Bot https://x/private", "Authorization: Bot [redacted]"])
    .example([
      '{"Authorization":"Bot pass","status":200}',
      '{"Authorization":"Bot [redacted]","status":200}',
    ])
    .example(["password=Bearer one-two", "password=[redacted]"])
    .example(["--session X", "--session [redacted]"])
    .example(["--auth X", "--auth [redacted]"])
    .example(["--credentials X", "--credentials [redacted]"])
    .example(["--cookie X", "--cookie [redacted]"])
    .example(["--private_key=pass", "--private_key=[redacted]"])
    .example(["curl -u admin:pass https://x", "curl -u admin:[redacted] https://x"])
    .example([
      'curl --user="admin:pass word" https://x',
      'curl --user="admin:[redacted]" https://x',
    ])
    .example(["password=hunter2,more9", "password=[redacted]"])
    .example(["password=hunter2;more9&last;status:200", "password=[redacted];status:200"])
    .example(["password=hunter2&status=200", "password=[redacted]&status=200"])
    .example(["password='abc'tail", "password=[redacted]tail"])
    .example(['password="one\\"two"tail', "password=[redacted]tail"])
    .example(["ALTER USER app PASSWORD 'one''two';", "ALTER USER app PASSWORD [redacted];"])
    .example(["https://x/?token?label=pass", "https://x/?token?label=[redacted]"])
    .example(["ghp_sample=1", "[redacted]=1"])
);

propTest(
  "redactText leaves harmless text unchanged",
  property(
    gen
      .int({ min: 0, max: 100_000 })
      .map((page) => `ok: name=atlas,page=${page} https://x/page=${page}`),
    (input) => expect(redactText(input)).toBe(input)
  )
    .example(["a=1,b=2"])
    .example(["curl --user admin https://x"])
    .example(["public link: https://x/password=docs?page=2"])
);
