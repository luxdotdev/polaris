import { expect, test } from "bun:test";
import { HttpMethod, RequestAuth, type AdHocRequest } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Result } from "effect";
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

// Avoids known bug shellWords-backslash-newline-in-quotes (shellWords.ts:83).
const noLineCont = (s: string) => s.replace(/\\\r?\n/g, "\\n");

const safeBody = gen
  .array(safeChar, { minLength: 0, maxLength: 10 })
  .map((cs) => noLineCont(cs.join("")));

// Avoids known bug curl-header-leading-whitespace (curl.ts:85).
const safeHeaderVal = safeBody.map((s) => s.replace(/^\s+/, ""));

// Avoids known bug curl-bearer-empty-or-padded-token (auth.ts:8).
const safeBearerToken = gen
  .array(gen.constantFrom("a", "b", "0", "_", "-", ".", "'", '"', "\\", "%", "$"), {
    minLength: 1,
    maxLength: 8,
  })
  .map((cs) => noLineCont(cs.join("")));

// Avoids known bug curl-basic-user-colon (curl.ts:170, 226).
const safeBasicUser = gen
  .array(gen.constantFrom("a", "b", "0", " ", "'", '"', "\\", "=", "&", "%", "$"), {
    minLength: 0,
    maxLength: 6,
  })
  .map((cs) => noLineCont(cs.join("")));

const url = gen
  .array(gen.constantFrom("a", "b", "1", "/", "?", "=", "&", "-", "_", "%20", "'"), {
    minLength: 1,
    maxLength: 10,
  })
  .map((cs) => `https://api.test/${cs.join("")}`);

const headerName = gen.constantFrom("Accept", "Content-Type", "X-Custom", "X-Note", "User-Agent");

const header = gen.record({ name: headerName, value: safeHeaderVal });

const auth = gen.oneOf(
  gen.constant(undefined),
  safeBearerToken.map((token): RequestAuth => RequestAuth.cases.Bearer.make({ token })),
  gen
    .tuple(safeBasicUser, safeBody)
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
  "shellWords(shellQuote(w)) round-trips strings without backslash-newline",
  property(safeBody, (word) => {
    expect(shellWords(shellQuote(word)), "shell-quote-roundtrip").toEqual([word]);
  })
);

propTest(
  "formatCurl masks raw secrets in url, headers, auth, and body",
  property(method, secret, (m, s) => {
    const request: AdHocRequest = {
      method: m,
      url: `https://api.test/u/${s}`,
      headers: [{ name: "X-Key", value: `v=${s}` }],
      body: `{"k":"${s}"}`,
      auth: RequestAuth.cases.Bearer.make({ token: s }),
    };

    const formatted = formatCurl(request, [s]);

    expect(formatted.includes(s), "formatCurl-no-raw-secret").toBe(false);
  })
);

test.failing("known bug: curl-data-urlencode-not-encoded", () => {
  // apps/daemon/src/requests/format/curl.ts:16-23, 98-102 — --data-urlencode pushes raw unencoded value.
  const parsed = parseCurl("curl https://api.test/x --data-urlencode 'q=a b&c=1'");

  expect(Result.isSuccess(parsed) && parsed.success.body, "data-urlencode-encoded").toBe(
    "q=a%20b%26c%3D1"
  );
});

test.failing("known bug: curl-header-leading-whitespace", () => {
  // apps/daemon/src/requests/format/curl.ts:84-88 — /^([^:]+):\s*(.*)$/s strips leading whitespace in value.
  const request: AdHocRequest = {
    method: "GET",
    url: "https://api.test/x",
    headers: [{ name: "X-Pad", value: "  foo" }],
  };

  const parsed = parseCurl(formatCurl(request));

  expect(Result.isSuccess(parsed) && parsed.success, "header-leading-ws-preserved").toEqual(
    request
  );
});

test.failing("known bug: curl-basic-user-colon", () => {
  // apps/daemon/src/requests/format/curl.ts:169-175, 226 — -u splits on first colon, losing colons in user.
  const request: AdHocRequest = {
    method: "GET",
    url: "https://api.test/x",
    headers: [],
    auth: RequestAuth.cases.Basic.make({ user: "a:b", password: "c" }),
  };

  const parsed = parseCurl(formatCurl(request));

  expect(Result.isSuccess(parsed) && parsed.success, "basic-user-colon-preserved").toEqual(request);
});

test.failing("known bug: shellWords-ansi-c-hex-escape", () => {
  // apps/daemon/src/requests/format/shellWords.ts:3-11, 28-47 — $'\x41' is left literal instead of "A".
  expect(shellWords("$'\\x41'"), "ansi-c-hex-decoded").toEqual(["A"]);
});

test.failing("known bug: shellWords-backslash-newline-in-quotes", () => {
  // apps/daemon/src/requests/format/shellWords.ts:83 — global replace(/\\\r?\n/g, " ") corrupts single-quoted \\\n.
  const request: AdHocRequest = {
    method: "POST",
    url: "https://api.test/x",
    headers: [],
    body: "a\\\nb",
  };

  const parsed = parseCurl(formatCurl(request));

  expect(Result.isSuccess(parsed) && parsed.success, "body-backslash-newline-preserved").toEqual(
    request
  );
});

test.failing("known bug: curl-bearer-empty-or-padded-token", () => {
  // apps/daemon/src/requests/format/auth.ts:8, curl.ts:225 — empty or whitespace-padded Bearer token fails round-trip.
  const request: AdHocRequest = {
    method: "GET",
    url: "https://api.test/x",
    headers: [],
    auth: RequestAuth.cases.Bearer.make({ token: "" }),
  };

  const parsed = parseCurl(formatCurl(request));

  expect(Result.isSuccess(parsed) && parsed.success, "bearer-empty-token-preserved").toEqual(
    request
  );
});
