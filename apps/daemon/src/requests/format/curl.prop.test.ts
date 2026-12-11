import { expect, test } from "bun:test";
import { HttpMethod, RequestAuth, type AdHocRequest } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Match, Result } from "effect";
import { formatCurl, parseCurl, shellQuote } from "./curl.ts";
import { shellWords } from "./shellWords.ts";

const method = gen.constantFrom(...HttpMethod.literals);

const safeChar = gen.constantFrom(
  "a",
  "b",
  "0",
  " ",
  "\t",
  "\n",
  "\r",
  "'",
  '"',
  "\\",
  ":",
  "=",
  "&",
  "%",
  "$"
);

const safeBody = gen.array(safeChar, { minLength: 0, maxLength: 10 }).map((cs) => cs.join(""));

// RFC 9110 5.5: a field value has no leading whitespace, so parsing drops it (pinned below).
const headerValue = safeBody.map((s) => s.replace(/^\s+/, ""));

const bearerToken = safeBody;

// RFC 7617 2: a user-id holds no colon, so `-u` splits at the first one (pinned below).
const basicUser = safeBody.map((s) => s.replaceAll(":", ""));

const url = gen
  .array(gen.constantFrom("a", "b", "1", "/", "?", "=", "&", "-", "_", "%20", "'"), {
    minLength: 1,
    maxLength: 10,
  })
  .map((cs) => `https://api.test/${cs.join("")}`);

const headerName = gen.constantFrom("Accept", "Content-Type", "X-Custom", "X-Note", "User-Agent");

const header = gen.record({ name: headerName, value: headerValue });

const auth = gen.oneOf(
  gen.constant(undefined),
  bearerToken.map((token): RequestAuth => RequestAuth.cases.Bearer.make({ token })),
  gen
    .tuple(basicUser, safeBody)
    .map(([user, password]): RequestAuth => RequestAuth.cases.Basic.make({ user, password }))
);

const adHocRequest = gen
  .tuple(
    method,
    url,
    gen.array(header, { minLength: 0, maxLength: 3 }),
    gen.option(safeBody, { nil: undefined }),
    auth
  )
  .map(([m, u, headers, body, a]): AdHocRequest => ({
    method: m,
    url: u,
    headers,
    ...(body === undefined ? undefined : { body }),
    ...(a === undefined ? undefined : { auth: a }),
  }));

const secret = gen
  .array(gen.constantFrom("a", "b", "x", "1", "9", "_", "-", "'", '"'), {
    minLength: 6,
    maxLength: 10,
  })
  .map((cs) => `sk_${cs.join("")}`);

propTest(
  "parseCurl(formatCurl(r)) round-trips clean AdHocRequest",
  property(adHocRequest, (request) => {
    const formatted = formatCurl(request);
    const parsed = parseCurl(formatted);

    expect(Result.isSuccess(parsed), "curl-parse-succeeds").toBe(true);

    if (Result.isSuccess(parsed)) expect(parsed.success, "curl-roundtrip").toEqual(request);
  })
);

propTest(
  "shellWords(shellQuote(w)) round-trips any string",
  property(safeBody, (word) => {
    expect(shellWords(shellQuote(word)), "shell-quote-roundtrip").toEqual([word]);
  })
);

const secretAuth = gen.constantFrom("bearer", "basic-user", "basic-password");

/** Every string the command carries once parsed back, so shell quoting can't hide a raw secret. */
const parsedStrings = (formatted: string) => {
  const parsed = parseCurl(formatted);

  expect(Result.isSuccess(parsed), "masked-curl-parses").toBe(true);

  if (!Result.isSuccess(parsed)) return [];
  const request = parsed.success;
  const auth = request.auth === undefined ? [] : Object.values(request.auth).map(String);

  return [
    request.url,
    request.body ?? "",
    ...request.headers.flatMap((h) => [h.name, h.value]),
    ...auth,
  ];
};

propTest(
  "formatCurl masks raw secrets in url, headers, auth, and body",
  property(method, secret, secretAuth, (m, s, kind) => {
    const auth = Match.value(kind).pipe(
      Match.when("bearer", () => RequestAuth.cases.Bearer.make({ token: s })),
      Match.when("basic-user", () => RequestAuth.cases.Basic.make({ user: s, password: "p" })),
      Match.when("basic-password", () => RequestAuth.cases.Basic.make({ user: "u", password: s })),
      Match.exhaustive
    );

    const request: AdHocRequest = {
      method: m,
      url: `https://api.test/u/${s}`,
      headers: [{ name: "X-Key", value: `v=${s}` }],
      body: `{"k":"${s}"}`,
      auth,
    };

    const leaked = parsedStrings(formatCurl(request, [s])).filter((text) => text.includes(s));

    expect(leaked, "formatCurl-no-raw-secret").toEqual([]);
  })
);

const roundTrip = (request: AdHocRequest) => {
  const parsed = parseCurl(formatCurl(request));

  expect(Result.isSuccess(parsed) && parsed.success).toEqual(request);
};

const parsedOk = (command: string) => {
  const parsed = parseCurl(command);

  expect(Result.isSuccess(parsed), command).toBe(true);

  // SAFETY: the expect above stops the test unless parsing succeeded.
  return (parsed as Result.Success<AdHocRequest, unknown>).success;
};

// Formerly pinned as known bugs (ENG-1448).

test.each([
  ["q=a b&c=1", "q=a%20b%26c%3D1"],
  ["=a b", "a%20b"],
  ["a b!*'()~", "a%20b%21%2A%27%28%29~"],
  ["name=é", "name=%C3%A9"],
])("--data-urlencode %p sends %p", (value, body) => {
  expect(parsedOk(`curl https://api.test/x --data-urlencode ${shellQuote(value)}`).body).toBe(body);
});

test.each(["@file", "name@file"])("--data-urlencode %p, a file, is refused", (value) => {
  expect(Result.isFailure(parseCurl(`curl https://api.test/x --data-urlencode ${value}`))).toBe(
    true
  );
});

test("a header value loses its leading whitespace, as RFC 9110 5.5 reads a field value", () => {
  expect(parsedOk("curl https://api.test/x -H 'X-Pad:  \tfoo'").headers).toEqual([
    { name: "X-Pad", value: "foo" },
  ]);
});

test("-u splits at the first colon, as curl does and RFC 7617 2 requires", () => {
  expect(parsedOk("curl https://api.test/x -u a:b:c").auth).toEqual(
    RequestAuth.cases.Basic.make({ user: "a", password: "b:c" })
  );
});

test.each(["", " ", " padded ", "a b", "a\nb"])("a Bearer token %p round-trips", (token) => {
  roundTrip({
    method: "GET",
    url: "https://api.test/x",
    headers: [],
    auth: RequestAuth.cases.Bearer.make({ token }),
  });
});

test("a plain Bearer token still goes as an Authorization header", () => {
  const request: AdHocRequest = {
    method: "GET",
    url: "https://api.test/x",
    headers: [],
    auth: RequestAuth.cases.Bearer.make({ token: "abc" }),
  };

  expect(formatCurl(request)).toContain("-H 'Authorization: Bearer abc'");
});

test.each(["a\\\nb", "a\\\r\nb", "\\\n"])(
  "a body %p with backslash-newline round-trips",
  (body) => {
    roundTrip({ method: "POST", url: "https://api.test/x", headers: [], body });
  }
);

// RV-FX (ENG-1448): curl's default form Content-Type, and ANSI-C words over whole code points.

test.each([
  ["-d a=1", [{ name: "Content-Type", value: "application/x-www-form-urlencoded" }]],
  ["--data-urlencode a=1", [{ name: "Content-Type", value: "application/x-www-form-urlencoded" }]],
  ["-H 'content-type: text/plain' -d a=1", [{ name: "content-type", value: "text/plain" }]],
  ["-H 'Content-Type:' -d a=1", []],
  [
    "-H 'X-Empty;' -d a=1",
    [
      { name: "X-Empty", value: "" },
      { name: "Content-Type", value: "application/x-www-form-urlencoded" },
    ],
  ],
])("curl … %s sends the headers curl does", (options, headers) => {
  expect(parsedOk(`curl https://api.test/x ${options}`).headers).toEqual(headers);
});

const wideChar = gen.constantFrom("a", " ", "é", "😀", "𝄞", "\u{10FFFF}", "﻿");

const wideWord = gen
  .tuple(gen.bool(), gen.array(wideChar, { minLength: 0, maxLength: 8 }))
  .map(([bom, cs]) => `${bom ? "﻿" : ""}${cs.join("")}`);

propTest(
  "a $'…' word keeps non-BMP characters and a leading BOM as written",
  property(wideWord, (word) => {
    expect(shellWords(`$'${word}'`), "ansi-c-literal-roundtrip").toEqual([word]);
  })
);

propTest(
  "parseCurl(formatCurl(r)) round-trips a body and header values with non-BMP characters",
  property(wideWord, wideWord, (body, value) => {
    roundTrip({
      method: "POST",
      url: "https://api.test/x",
      headers: [{ name: "X-Wide", value: value.replace(/^\s+/, "") }],
      body,
    });
  })
);
