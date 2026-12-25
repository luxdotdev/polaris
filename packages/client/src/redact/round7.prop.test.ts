import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText, redactUrls, sensitive } from "./index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x2eda_0007n };

const value = "Zx9Qv7Lm2Kp4w";

const urls: ReadonlyArray<readonly [string, string]> = [
  [
    `DATABASE_URL="postgres://bob:pa'ss${value}@db.example/app"`,
    'DATABASE_URL="postgres://[redacted]@db.example/app"',
  ],
  [`postgres://bob:pa<ss${value}@db.example/app`, "postgres://[redacted]@db.example/app"],
  [`postgres://bob:pa;x=${value}@db.example/app`, "postgres://[redacted]@db.example/app"],
  [`postgres://bob:'${value}'@db.example/app`, "postgres://[redacted]@db.example/app"],
  [
    `REDIS_URLS=redis://:${value}@a.example:6379/0,redis://:${value}@b.example:6379/0`,
    "REDIS_URLS=redis://[redacted]@a.example:6379/0,redis://[redacted]@b.example:6379/0",
  ],
  [`a://u:${value}@h,b://u:${value}@h`, "a://[redacted]@h,b://[redacted]@h"],
  [`https://proxy.example/https://u:${value}@h/x`, "https://proxy.example/https://[redacted]@h/x"],
  // A password before any `@` may hold what looks like the next URL.
  [`a://u:${value}/,b://x@h`, "a://[redacted]@h"],
];

test.each(urls)(
  "a URL's password is hidden whole, in every URL of a list: %s (V-559)",
  (url, expected) => {
    expect(redactText(url)).toBe(expected);
    expect(redactText(expected)).toBe(expected);
  }
);

const part = gen.constantFrom(
  "Zx9Q",
  "v7",
  "=",
  ";x=",
  ",y=",
  "|",
  ")",
  "(",
  "&",
  "'",
  "<",
  ">",
  "$",
  "$()",
  "%2C"
);

const password = gen
  .array(part, { minLength: 1, maxLength: 6 })
  .map((parts) => `pa${parts.join("")}Zx9Q`);

const port = gen.constantFrom("", ":5432");

propTest(
  "V-559: no quote, bracket or separator in a URL's password shows any of it",
  prOptions,
  property(password, port, gen.constantFrom(",", ";", "|"), (secret, at, comma) => {
    const url = `a://bob:${secret}@db.example${at}/x`;

    for (const text of [`"${url}"`, `U="${url}${comma}${url}" ok`]) {
      const once = redactText(text);

      expect(once, text).toBe(text.replaceAll(`bob:${secret}`, "[redacted]"));
      expect(redactText(once)).toBe(once);
    }
  })
);

test.each([
  '{"url":"https://h.test:8080","email":"bob@x.test"}',
  '{"url":"https://h.test","to":"bob@x.test"}',
  '<a href="https://h.test:80">bob@x.test</a>',
  "['https://h.test:80','bob@x.test']",
  'fetch("https://h.test:"+port,"bob@x")',
  "see https://a.test/x,https://b.test/y;https://c.test",
])("a URL before an address is no login: %s", (text) => {
  expect(redactText(text)).toBe(text);
});

test("redactUrls hides the same passwords", () => {
  expect(redactUrls(`a://u:pa'${value}@h,b://u:${value}@h/x`)).toBe(
    "a://[redacted]@h,b://[redacted]@h/x"
  );
});

const names = gen.constantFrom(
  "password",
  "db_password",
  "token",
  "client_secret",
  "api_key",
  "auth",
  "otp",
  "cookie"
);

propTest(
  "V-559: a credential's name is known in any mix of cases",
  prOptions,
  property(names, gen.array(gen.bool(), { minLength: 13, maxLength: 13 }), (name, capitals) => {
    const mixed = name
      .split("")
      .map((c, i) => (capitals[i] === true ? c.toUpperCase() : c))
      .join("");

    expect(sensitive(mixed), mixed).toBe(true);
    expect(redactText(`${mixed}=${value}`)).toBe(`${mixed}=[redacted]`);
  }).example(["password", "TfffTffffffff".split("").map((c) => c === "T")])
);

test.each([
  "sessId",
  "SessId",
  "sessID",
  "phpSessId",
  "PHPSessId",
  "jSessionId",
  "JSessionId",
  "JSessionID",
])("%s names a login's cookie, as sessid and JSESSIONID do (ENG-1806)", (name) => {
  expect(redactText(`${name}=${value}`)).toBe(`${name}=[redacted]`);
});

test.each([
  "sessionId",
  "SessionID",
  "agentSessionId",
  "objSessionId",
  "sId",
  "pageToKen",
  "PassWordPolicy",
  "sort_kEy",
  "apiKeyUsage",
  "passThrough",
])("%s still names no credential", (name) => {
  expect(sensitive(name)).toBe(false);
});

test("a route's parameter that names a record is no credential, however it is spelled", () => {
  expect(sensitive("thread/[hostId]/[sessionId]")).toBe(false);
});
