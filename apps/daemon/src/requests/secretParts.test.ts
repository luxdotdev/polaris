import { expect, test } from "bun:test";
import { sessionRedaction } from "../secrets/sessionRedaction.ts";
import { masker } from "./record.ts";

const both = (secret: string) => [
  (text: string) => sessionRedaction([secret])!.text(text),
  (text: string) => masker([secret]).text(text),
];

const PEM =
  "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\nkqhkiG9w0BAQ\n-----END PRIVATE KEY-----\n";

test("the credential inside a connection URL is redacted when used alone (V-282)", () => {
  const url = "postgres://app:Hunter2-pw%2F9Zq@db.example.test:5432/app";

  for (const redact of both(url)) {
    for (const text of [
      "PGPASSWORD=Hunter2-pw/9Zq psql -h db.example.test -U app app",
      "postgresql://app:Hunter2-pw%2F9Zq@db.example.test:5432/app",
      `Basic ${Buffer.from("app:Hunter2-pw/9Zq").toString("base64")}`,
    ])
      expect(redact(text), text).not.toMatch(/Hunter2|SHVudGVyMi/);

    // Only the credential is one: the host and user stay readable.
    expect(redact("psql -h db.example.test -U app")).toBe("psql -h db.example.test -U app");
  }

  for (const [secret, part] of [
    ["https://ghp-9fQ2xLmT7v@github.example/x.git", "ghp-9fQ2xLmT7v"],
    ["https://hooks.example/run?team=platform&access_token=tk-9fQ2xLmT", "tk-9fQ2xLmT"],
    ["mongodb://u:mongoPw-77@a.test,b.test/db", "mongoPw-77"],
    ["https://tok-9fQ2xLmT:@git.example/x.git", "tok-9fQ2xLmT"],
    ["https://tok-9fQ2xLmT:x-oauth-basic@git.example/x.git", "tok-9fQ2xLmT"],
    ["https://maps.example/js?v=platform&key=mk-9fQ2xLmT", "mk-9fQ2xLmT"],
    ["postgres://app:raw/pw?9Zq#x@db.test/app?mail=a@b.test", "raw/pw?9Zq#x"],
  ] as const)
    for (const redact of both(secret)) {
      const redacted = redact(`use ${part} platform`);

      expect(redacted).not.toContain(part);
      expect(redacted).toEndWith(" platform");
    }
});

test("a URL's credential is found whatever the URL is wrapped in (V-282)", () => {
  const url = "postgres://app:EnvPw-123456@db.example.test/app";

  for (const [secret, part] of [
    ["jdbc:mysql://app:JdbcPw-12345@db.example.test:3306/app", "JdbcPw-12345"],
    ["jdbc:postgresql://db.example.test/app?user=app&password=JdbcPw-12345", "JdbcPw-12345"],
    ["jdbc:sqlserver://db.example.test:1433;user=app;password=JdbcPw-12345", "JdbcPw-12345"],
    ["jdbc:aws-wrapper:mysql://app:JdbcPw-12345@db.example.test/app", "JdbcPw-12345"],
    [`"jdbc:mysql://db.example.test/app?password=JdbcPw-12345"`, "JdbcPw-12345"],
    [`"${url}"`, "EnvPw-123456"],
    [`'${url}'`, "EnvPw-123456"],
    [`<${url}?token=tk-9fQ2xLmT>`, "tk-9fQ2xLmT"],
    [`DATABASE_URL=${url}`, "EnvPw-123456"],
    [`export DATABASE_URL="${url}?sslpassword=tk-9fQ2xLmT";`, "tk-9fQ2xLmT"],
    [`A=redis://:first-pw-1@a.test\nB=redis://:other-pw-2@b.test`, "other-pw-2"],
    [`DATABASE_URL="${url}"`, url],
    ["HOOK='https://hooks.example/T01/B02/x9fQ2'", "https://hooks.example/T01/B02/x9fQ2"],
  ] as const)
    for (const redact of both(secret)) {
      const redacted = redact(`use ${part} on db.example.test as app`);

      expect(redacted, secret).not.toContain(part);
      expect(redacted, secret).toEndWith(" on db.example.test as app");
    }

  // The bare URL's limits hold: a short password, or one that repeats a name, is an ordinary word.
  for (const secret of [
    '"mysql://root:test@localhost/app"',
    "X=postgres://postgres:postgres@h/app",
  ])
    for (const redact of both(secret))
      expect(redact("postgres listens; root logs in to test")).toBe(
        "postgres listens; root logs in to test"
      );
});

test("the keys inside a JSON credential are redacted, escaped or not (V-282)", () => {
  const file = JSON.stringify({
    type: "service_account",
    project_id: "ledger-prod",
    private_key: PEM,
    nested: { client_secret: ["cs-9fQ2xLmT"], pin_token: 48219377 },
    database: "redis://:redisPw-42@cache.test/0",
  });

  for (const redact of both(file)) {
    const text = redact(`key:\n${PEM} cs-9fQ2xLmT 48219377 redisPw-42 ledger-prod`);

    expect(text).not.toMatch(/MIIEvQ|kqhkiG9|9fQ2|48219377|redisPw/);
    expect(text).toEndWith("ledger-prod");
    expect(redact(JSON.stringify({ pem: PEM }))).not.toContain("MIIEvQ");
    // Trimmed, with Windows line ends, and the body alone wrapped differently.
    expect(redact(PEM.trim())).not.toContain("MIIEvQ");
    expect(redact(PEM.replaceAll("\n", "\r\n"))).not.toContain("MIIEvQ");
    expect(redact("MIIEv\nQIBADANBgkqhkiG9w0BAQ")).not.toContain("MIIEv");
  }
});

test("a private key is found bare whatever its frame, headers and line breaks (V-282)", () => {
  const body = "MIIEvQIBADANBgkqhkiG9w0BAQ";
  const second = "MHcCAQEEIBkg7Zq9fQ2xLmT7vB";

  const frame = (key: string) =>
    `-----BEGIN RSA PRIVATE KEY-----\n${key}\n-----END RSA PRIVATE KEY-----\n`;

  for (const secret of [
    PEM,
    PEM.replaceAll("\n", "\\n"),
    `${frame(second)}${PEM}`,
    frame(`Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0A1B\n\n${body}`),
  ])
    for (const redact of both(secret)) {
      expect(redact(`key ${body} end`), secret).toMatch(/^key \S+ end$/);
      expect(redact(`key ${body} end`), secret).not.toContain("MIIEvQ");
    }

  for (const redact of both(`${PEM}${frame(second)}`))
    expect(redact(`key ${second} end`)).not.toContain("MHcCAQ");
});

test("a part that is an ordinary or short word redacts nothing on its own (V-282)", () => {
  const text = "postgres listens; root logs in to test";

  for (const secret of [
    "postgres://postgres:postgres@localhost/app",
    "mysql://root:test@localhost/app",
    '{"password":"root"}',
  ])
    for (const redact of both(secret)) expect(redact(text), secret).toBe(text);
});

test("every credential in a JSON secret counts, however many come before it", () => {
  const many = Object.fromEntries(
    Array.from({ length: 300 }, (_, i) => [`k${i}_token`, `tok-value-${i}-x`])
  );

  for (const redact of both(JSON.stringify(many)))
    expect(redact("use tok-value-299-x now")).not.toContain("value-299");
}, 60_000);

test("a JSON secret nested as deep as its size allows is still redacted", () => {
  const deep = `${"[".repeat(8000)}1${"]".repeat(8000)}`;

  for (const redact of both(deep)) expect(redact(`x ${deep} y`)).not.toContain(deep);
}, 60_000);
