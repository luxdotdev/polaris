import { expect, test } from "bun:test";
import { RequestAuth, type AdHocRequest } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Result, Schema } from "effect";
import { MASK, maskSecrets, resolveRequest, type VariableSources } from "./format/variables.ts";
import { basicCredential } from "./prepare.ts";
import { masker, sendRecord, type SendFacts } from "./record.ts";

const secretChar = gen.constantFrom("a", "b", "Z", "1", "9", "/", "+", " ", "!", "&", "=", "?");

const secret = gen
  .array(secretChar, { minLength: 6, maxLength: 10 })
  .map((cs) => `s3c_${cs.join("")}`);

const secretPair = gen
  .tuple(secret, gen.array(secretChar, { minLength: 1, maxLength: 5 }))
  .map(([short, tail]) => [short, `${short}${tail.join("")}`] as const);

const sensitiveHeaderName = gen.constantFrom(
  "Authorization",
  "Cookie",
  "X-Api-Key",
  "X-Auth-Token",
  "X-Secret",
  "Proxy-Authorization"
);

const safePlacement = gen.constantFrom(
  "url",
  "reqHeaderValue",
  "reqBody",
  "resHeaderValue",
  "resBody",
  "errorMessage"
);

const baseFacts = (): SendFacts => ({
  id: "send-1",
  checkout: "/repo",
  ref: null,
  method: "POST",
  url: "https://api.test/items",
  headers: [{ name: "Accept", value: "application/json" }],
  body: "{}",
  response: {
    status: 200,
    statusText: "OK",
    headers: [{ name: "Content-Type", value: "application/json" }],
    body: "{}",
    bytes: 2,
    truncated: false,
  },
  outcome: "ok",
  errorMessage: "ok",
  traceId: null,
  startedAt: new Date("2026-12-01T00:00:00.000Z"),
  durationMs: 5,
  by: { kind: "user" },
});

const placeInFacts = (facts: SendFacts, place: string, value: string): SendFacts => {
  switch (place) {
    case "url":
      return { ...facts, url: `https://api.test/p/${value}?q=${value}` };
    case "reqHeaderValue":
      return { ...facts, headers: [{ name: "X-Trace", value: `v=${value}` }] };
    case "reqBody":
      return { ...facts, body: `payload=${value}` };
    case "resHeaderValue":
      return {
        ...facts,
        response: { ...facts.response!, headers: [{ name: "X-Echo", value }] },
      };
    case "resBody":
      return { ...facts, response: { ...facts.response!, body: `echo=${value}` } };
    default:
      return { ...facts, errorMessage: `failed: ${value}` };
  }
};

propTest(
  "sendRecord masks raw overlapping secrets across masked fields",
  property(secretPair, safePlacement, ([short, long], place) => {
    const facts = placeInFacts(baseFacts(), place, long);
    const record = sendRecord(facts, masker([short, long]));
    const serialized = JSON.stringify(record);

    expect(serialized.includes(long), `no-long-secret:${place}`).toBe(false);
    expect(serialized.includes(short), `no-short-secret:${place}`).toBe(false);

    if (place === "reqBody")
      expect(record.requestBody, "exact-reqBody-masked").toBe(`payload=${MASK}`);
    else if (place === "resBody")
      expect(record.responseBody, "exact-resBody-masked").toBe(`echo=${MASK}`);
    else if (place === "reqHeaderValue")
      expect(record.requestHeaders[0]?.value, "exact-reqHeader-masked").toBe(`v=${MASK}`);
    else if (place === "resHeaderValue")
      expect(record.responseHeaders[0]?.value, "exact-resHeader-masked").toBe(MASK);
    else if (place === "url")
      expect(record.url, "exact-url-masked").toBe(`https://api.test/p/${MASK}?q=${MASK}`);
    else expect(record.errorMessage, "exact-error-masked").toBe(`failed: ${MASK}`);
  })
);

propTest(
  "sendRecord masks sensitive header values and URL credentials even without known secrets",
  property(sensitiveHeaderName, secret, (headerName, value) => {
    const cleanToken = value.replace(/[^a-zA-Z0-9_-]/g, "a");

    const facts: SendFacts = {
      ...baseFacts(),
      url: `https://ops:${cleanToken}@api.test/items?token=${cleanToken}`,
      headers: [{ name: headerName, value }],
      response: {
        ...baseFacts().response!,
        headers: [{ name: headerName, value }],
      },
    };

    const record = sendRecord(facts, masker([]));
    const serialized = JSON.stringify(record);

    expect(serialized.includes(cleanToken), "url-creds-redacted").toBe(false);
    expect(record.requestHeaders[0]?.value, "req-sensitive-header-masked").toBe(MASK);
    expect(record.responseHeaders[0]?.value, "res-sensitive-header-masked").toBe(MASK);
  })
);

propTest(
  "maskSecrets is idempotent and resolveRequest marks transitive secrets",
  property(secret, gen.constantFrom("private", "dotenv"), (s, sourceKind) => {
    const sources: VariableSources = {
      file: { derived: `prefix-${sourceKind === "private" ? "{{sec}}" : "{{$dotenv SEC}}"}` },
      public: { pub: "visible" },
      private: sourceKind === "private" ? { sec: s } : {},
      dotenv: sourceKind === "dotenv" ? { SEC: s } : {},
    };

    const req: AdHocRequest = {
      method: "POST",
      url: "https://api.test/{{pub}}",
      headers: [{ name: "X-Derived", value: "{{derived}}" }],
      body: "{{derived}}",
      auth: RequestAuth.cases.Bearer.make({ token: "{{derived}}" }),
    };

    const resolved = resolveRequest(req, sources);

    expect(Result.isSuccess(resolved), "resolve-succeeds").toBe(true);

    if (Result.isFailure(resolved)) return;

    const { request, variables, secrets } = resolved.success;
    const pubRecord = variables.find((v) => v.name === "pub");

    expect(pubRecord?.masked, "public-not-masked").toBe(false);
    expect(pubRecord?.value, "public-value-kept").toBe("visible");
    expect(secrets.includes("visible"), "public-not-a-secret").toBe(false);
    expect(request.url, "public-in-url").toBe("https://api.test/visible");
    expect(maskSecrets(request.url, secrets), "public-survives-mask").toBe(request.url);

    const derivedRecord = variables.find((v) => v.name === "derived");

    expect(derivedRecord?.masked, "derived-marked-masked").toBe(true);
    expect(derivedRecord?.value, "derived-value-omitted").toBeUndefined();
    expect(secrets.includes(s), "leaf-secret-collected").toBe(true);
    expect(secrets.includes(`prefix-${s}`), "derived-secret-collected").toBe(true);

    const once = maskSecrets(`a prefix-${s} b ${s}`, secrets);

    expect(once.includes(s), "masked-removes-secret").toBe(false);
    expect(maskSecrets(once, secrets), "maskSecrets-idempotent").toBe(once);
  })
);

test("record-percent-encoded-secret-leaked", () => {
  const s = "s3c/a+b!1";
  const encoded = encodeURIComponent(s);

  const record = sendRecord(
    {
      ...baseFacts(),
      url: `https://api.test/items/${encoded}?q=${encoded}`,
      body: `k=${encoded}`,
    },
    masker([s])
  );

  expect(JSON.stringify(record).includes(encoded), "no-percent-encoded-secret").toBe(false);
});

test("record-base64-secret-leaked", () => {
  const s = "s3c_hunter2";
  const b64 = Buffer.from(s, "utf8").toString("base64");

  const record = sendRecord(
    {
      ...baseFacts(),
      headers: [{ name: "X-Debug", value: b64 }],
      body: b64,
      response: { ...baseFacts().response!, body: b64 },
    },
    masker([s])
  );

  expect(JSON.stringify(record).includes(b64), "no-base64-secret").toBe(false);
});

test("record-header-name-secret-leaked", () => {
  const s = "s3c_aaaaaa";

  const record = sendRecord(
    {
      ...baseFacts(),
      headers: [{ name: `X-${s}`, value: "1" }],
    },
    masker([s])
  );

  expect(JSON.stringify(record).includes(s), "no-secret-in-header-name").toBe(false);
});

test("record-status-text-secret-leaked", () => {
  const s = "s3c_aaaaaa";

  const record = sendRecord(
    {
      ...baseFacts(),
      response: { ...baseFacts().response!, statusText: `Bad ${s}` },
    },
    masker([s])
  );

  expect(JSON.stringify(record).includes(s), "no-secret-in-status-text").toBe(false);
});

test("record-basic-credential-echo-masked", () => {
  const s = "s3c_hunter2";
  const basic = Buffer.from(`alice:${s}`, "utf8").toString("base64");

  const record = sendRecord(
    { ...baseFacts(), response: { ...baseFacts().response!, body: `{"auth":"Basic ${basic}"}` } },
    masker([
      s,
      ...basicCredential(RequestAuth.cases.Basic.make({ user: "alice", password: s }), [s]),
    ])
  );

  expect(JSON.stringify(record).includes(basic), "no-basic-credential").toBe(false);
});

test("record-json-escaped-secret-masked", () => {
  const s = 's3c_"quoted"/x';
  const escapedBody = JSON.stringify({ k: s, u: "\\u0073" });
  const unicodeBody = '{"k":"\\u0073\\u0033c_hunter2"}';

  const record = sendRecord(
    {
      ...baseFacts(),
      body: escapedBody,
      response: { ...baseFacts().response!, body: unicodeBody },
    },
    masker([s, "s3c_hunter2"])
  );

  expect(record.requestBody?.includes(JSON.stringify(s).slice(1, -1)), "no-escaped-secret").toBe(
    false
  );
  expect(record.responseBody?.includes("\\u0073\\u0033c_hunter2"), "no-unicode-escaped").toBe(
    false
  );
  expect(record.responseBody, "json-body-still-json").toBe(`{"k":"${MASK}"}`);
});

test("a Send Log response stays JSON when a byte list spells a known secret", () => {
  const secret = "planet42";
  const bytes = [...Buffer.from(secret)];
  const body = JSON.stringify({ offset: 23, bytes, access_token: "opaque-credential" });
  const facts = baseFacts();

  const record = sendRecord(
    { ...facts, response: { ...facts.response!, body, bytes: Buffer.byteLength(body) } },
    masker([secret])
  );

  const decode = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        offset: Schema.Number,
        bytes: Schema.Array(Schema.Literals(["[secret]", "[redacted]"])),
        access_token: Schema.String,
      })
    )
  );

  const parsed = decode(record.responseBody);

  expect(parsed.offset).toBe(23);
  expect(parsed.bytes).toHaveLength(bytes.length);
  expect(parsed.access_token).toBe("[redacted]");
});

test("record-masks-nothing-ordinary", () => {
  const facts = baseFacts();
  const record = sendRecord(facts, masker(["s3c_hunter2"]));

  expect(record.url).toBe(facts.url);
  expect(record.requestBody).toBe(facts.body);
  expect(record.responseBody).toBe(facts.response!.body);
  expect(record.statusText).toBe("OK");
  expect(record.requestHeaders).toEqual(facts.headers);
});

test("record-reencoded-and-escaped-echoes-masked (V-228)", () => {
  const s = "pa'ss!w*rd(1)é/x y";
  const mask = masker([s]);

  const strict = encodeURIComponent(s).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );

  const asciiJson = JSON.stringify(s).replace(
    /[\u0080-\uffff]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`
  );

  const echoes = {
    "RFC 3986 strict": `q=${strict}`,
    "WHATWG URL query": new URL(`https://h/?q=${s}`).search,
    "double-encoded": encodeURIComponent(encodeURIComponent(s)),
    "html entities": `<p>pa&#39;ss!w*rd(1)&#xe9;/x y</p>`,
    "json ensure_ascii (truncated)": `{"echo":${asciiJson},"more":"aaaa`,
    "json in NDJSON": `{"a":${asciiJson}}\n{"b":1}`,
  };

  for (const [name, echo] of Object.entries(echoes)) {
    expect(mask.body(echo).includes(MASK), name).toBe(true);
    expect(mask.body(echo), name).not.toContain("w*rd");
    expect(mask.body(echo), name).not.toContain("w%2A");
  }

  const [location] = mask.headers([{ name: "Location", value: `/cb?t=${strict}` }]);
  expect(location!.value).toBe(`/cb?t=${MASK}`);
});

test("record-overlapping-secrets-mask-the-longest-whole", () => {
  expect(masker(["xab-1", "ab-1cdef9"]).text("xab-1cdef9")).toBe(`x${MASK}`);
});

test("record-masking-stays-fast-for-a-secret-full-of-escape-characters", () => {
  const s = `${"\\".repeat(24)}y`;
  const out = masker([s]).body(`${"\\".repeat(20_000)}${s}`);

  expect(out.endsWith(MASK)).toBe(true);
});

test("record-escape-heavy-secret-still-masked-in-whole-value-forms", () => {
  const s = "a%b\\c&d'e%f";
  const mask = masker([s]);

  const echoes = [
    encodeURIComponent(encodeURIComponent(s)),
    s.replaceAll("&", "&amp;").replaceAll("'", "&#39;"),
    JSON.stringify(s).slice(1, -1),
    encodeURIComponent(s).replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
  ];

  for (const echo of echoes) expect(mask.body(`<${echo}>`), echo).toBe(`<${MASK}>`);
});

test("record-undeclared-credentials-redacted-by-shape (V-207, V-236)", () => {
  const ghp = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const live = "sk_live_51Habcdefghijklmnop";
  const google = "AIzaSyA1234567890abcdefghijklmnopqrstu";
  const pat = "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz";

  const record = sendRecord(
    {
      ...baseFacts(),
      url: `https://api.test/v1/${ghp}/repos?page=2`,
      headers: [{ name: "X-Debug", value: `key ${live}` }],
      body: JSON.stringify({ access_token: "at-0123456789abcdef", note: `use ${google}` }),
      response: {
        ...baseFacts().response!,
        headers: [{ name: "X-Echo", value: pat }],
        body: `{"refresh_token":"rt-0123456789abcdef","n":1}\n{"k":"${live}"}`,
      },
    },
    masker([])
  );

  const stored = JSON.stringify(record);

  for (const leak of [ghp, live, google, pat, "at-0123456789abcdef", "rt-0123456789abcdef"])
    expect(stored, leak).not.toContain(leak);

  expect(record.url).toBe("https://api.test/v1/[redacted]/repos?page=2");
  expect(JSON.parse(record.requestBody!)).toEqual({
    access_token: "[redacted]",
    note: "use [redacted]",
  });
  expect(stored).toContain("page=2");
});

test("record-mixed-percent-and-enclosing-base64-masked (V-232)", () => {
  const s = "s3c/a+b!1";
  const heavy = "a%b\\c&d'e%f";
  const mask = masker([s, heavy, "hunter2"]);

  const echoes = [
    "s3c%2fa%2Bb!1",
    "h%75nter2",
    Buffer.from(`prefix:${s}:suffix`).toString("base64"),
    Buffer.from(`xx${s}yy`).toString("base64url"),
    encodeURIComponent(heavy).replace("%25", "%25".toLowerCase()).replace("%5C", "%5c"),
    `a%25b%5Cc%26d'e%f`,
  ];

  for (const echo of echoes) {
    const out = mask.body(`echo ${echo} end`);
    expect(out, echo).toBe(`echo ${MASK} end`);
  }

  expect(mask.body("plain cHJlZml4OnN1ZmZpeA== a%20b")).toBe("plain cHJlZml4OnN1ZmZpeA== a%20b");
});

test("record-decoded-masking-stays-linear-on-long-lines", () => {
  const line = `${"a%".repeat(200_000)}${"Q".repeat(200_000)}`;

  expect(masker(["hunter2"]).body(line)).toBe(line);
});

test("record-shape-redaction-has-no-parser-gaps", () => {
  const ghp = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const mask = masker([]);

  expect(mask.body(`{"access_token":"at-0123456789abcdef","access_token":""}`)).not.toContain(
    "at-0123456789abcdef"
  );
  expect(mask.url(`https://api.test\\v1\\${ghp}\\repos`)).not.toContain(ghp);
  expect(mask.url(`https://api.test/v1%2F${ghp}`)).not.toContain(ghp);
  // A partial match keeps the rest of the segment, so an approval still shows the action.
  expect(mask.path("/v1/delete;token=abcdef0123456789")).toBe("/v1/delete;token=[redacted]");
  expect(mask.path(`/v1#${ghp}`)).toBe("/v1#[redacted]");
  expect(mask.path("/v1?page=2#top")).toBe("/v1?page=2#top");
  expect(mask.url(`https://api.test/v1#${ghp}`)).toBe("https://api.test/v1#[redacted]");
  expect(mask.url("https://sk-abc1234567890abcdef.api.test/v1")).toBe(
    "https://[redacted].api.test/v1"
  );
  // A partial match in the raw segment doesn't stop the decoded form from being checked.
  expect(mask.path(`/v1/token=abcdef0123456789;k=${ghp.replace("_", "%5F")}`)).not.toContain(
    "abcdefghijklmnop"
  );
});

test("record-decoding-reads-unaligned-base64-and-literal-unicode", () => {
  const s = "héllo-s3cr3t";
  const mask = masker([s]);
  const unaligned = `xyz${Buffer.from(`ab${s}cd`).toString("base64")}`;

  expect(mask.body(`v ${unaligned} w`)).toBe(`v ${MASK} w`);
  // An escape-heavy secret skips the per-character pattern, so only the decode pass sees this.
  const heavy = "é%b\\c&d%e";
  expect(masker([heavy]).body("v é%25b%5Cc%26d%25e w")).toBe(`v ${MASK} w`);
});

test("record-response-cut-inside-a-secret-keeps-none-of-it (V-274)", () => {
  const s = "p@ss'w/rd+1 Zq";
  const echoed = `{"echo":"${s}"}`;

  for (const cut of [echoed.indexOf("p@") + 4, echoed.indexOf("p@") + s.length - 3]) {
    const facts = baseFacts();
    const body = echoed.slice(0, cut);
    const response = { ...facts.response!, body, bytes: 1_000_000, truncated: true };
    const record = sendRecord({ ...facts, response }, masker([s]));

    expect(record.responseBody, body).not.toContain("p@ss");
    expect(record.responseBody, body).toStartWith('{"echo":"');
  }

  const whole = { ...baseFacts().response!, body: '{"echo":"plain"}', truncated: true };

  expect(sendRecord({ ...baseFacts(), response: whole }, masker([s])).responseBody).toBe(
    '{"echo":"plain"}'
  );
});

// V-258 (ENG-1643): `code` is an error's or a country's name anywhere but in a token request.
test("record-oauth-token-request-hides-its-code", () => {
  const mask = masker([]);

  expect(
    JSON.parse(
      mask.body('{"grant_type":"authorization_code","code":"hunter2","code_verifier":"hunter3"}')
    )
  ).toEqual({
    grant_type: "authorization_code",
    code: "[redacted]",
    code_verifier: "[redacted]",
  });
  expect(mask.body('{"code":"ENOENT","message":"x"}')).toBe('{"code":"ENOENT","message":"x"}');
});

// V-263 (ENG-1643): the value of a named pair was hidden as text, which left the body no JSON.
test("record-named-secret-pairs-stay-json", () => {
  const mask = masker([]);

  expect(
    JSON.parse(
      mask.body(
        '[{"name":"password","value":"x"},{"value":"y","name":"page"},{"token":true},["password","x"]]'
      )
    )
  ).toEqual([
    { name: "password", value: "[redacted]" },
    { value: "y", name: "page" },
    { token: true },
    ["password", "[redacted]"],
  ]);
  expect(JSON.parse(mask.body('{"value":{"a":"hunter2"},"type":"env","key":"api_token"}'))).toEqual(
    {
      value: "[redacted]",
      type: "env",
      key: "api_token",
    }
  );
});

test("record-undeclared-query-credentials-redacted-in-a-path (V-314)", () => {
  const mask = masker([]);

  expect(mask.path("/v1?api_key=sk_live_undeclared_999&token=tok_plain_123&page=2")).toBe(
    "/v1?api_key=[redacted]&token=[redacted]&page=2"
  );
  // A quote in the path doesn't end the URL before its query.
  expect(mask.path("/it's/v1?token=tok_plain_123")).toBe("/it's/v1?token=[redacted]");
  expect(mask.path("/v1/items?page=2&sort=name#top")).toBe("/v1/items?page=2&sort=name#top");
});

test("record-wrapped-hex-and-base32-secrets-masked (V-307, V-264)", () => {
  const s = "s3cr3t-Tok/en+9Zq";
  const mask = masker([s]);
  const enclosed = Buffer.from(`pre-${s}-suf`).toString("base64");

  for (const width of [4, 12, 16, 76]) {
    const wrapped = enclosed.match(new RegExp(`.{1,${width}}`, "g"))!.join("\n");
    const out = mask.body(`<pem>\n${wrapped}\n</pem>`);

    expect(out, `width ${width}`).toContain(MASK);
    expect(Buffer.from(out.replace(/\s|<.*?>/g, ""), "base64").toString()).not.toContain("Tok");
  }

  expect(mask.body(`hex ${Buffer.from(s).toString("hex")} end`)).toBe(`hex ${MASK} end`);
  // Python's b32encode of the secret, and of `user:` before it.
  expect(masker(["knownSecret/+1"]).text("k NNXG653OKNSWG4TFOQXSWMI= e")).toBe(`k ${MASK}= e`);
  expect(masker(["knownSecret/+1"]).text("OVZWK4R2NNXG653OKNSWG4TFOQXSWMI=")).toContain(MASK);

  // A short secret's encodings are in ordinary text, so they are left as before.
  expect(masker(["12"]).text("id 3132 GEZA")).toBe("id 3132 GEZA");
});

test("record-response-cut-inside-an-encoded-secret-keeps-none-of-it (V-307)", () => {
  const cuts = [
    ["s3cr3t-Tok/en+9Zq", "q=s3cr3t%2dTok%2Fen%2"],
    ["sk_live_9fQ2xLmT7vB4cZ81", "key=sk%5Flive_9fQ2xLm"],
    ["sk_live_9fQ2xLmT7vB4cZ81", "data=dXNlcjpza19saXZlXz"],
    // The cut falls in a base64 run too long to hold whole.
    ["sk_live_9fQ2xLmT7vB4cZ81", `${"QUJD".repeat(10_000)}c2tfbGl2ZV85ZlE`],
  ] as const;

  for (const [s, body] of cuts) {
    const out = masker([s]).truncatedBody(body);

    expect(out.endsWith(MASK), body.slice(-30)).toBe(true);
    expect(out).not.toMatch(/s3cr3t|9fQ2|c2tfbGl2|za19saXZl/);
  }

  expect(masker(["s3cr3t-Tok"]).truncatedBody('{"n":[1,2],')).toBe('{"n":[1,2],');
});

test("sendRecord judges a header by its name and value together, as text does", () => {
  const headers = [
    { name: "Pin", value: "4821" },
    { name: "bearer", value: "Ghi123Jkl456" },
    { name: "Seed", value: "42" },
    { name: "Accept", value: "text/html" },
  ];

  const record = sendRecord({ ...baseFacts(), headers }, masker([]));

  expect(record.requestHeaders.map(({ value }) => value)).toEqual([MASK, MASK, "42", "text/html"]);
});
