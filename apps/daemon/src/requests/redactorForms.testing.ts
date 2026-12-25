/** ADR 0157's first list as a grammar: a credential in a form, the text around it, and who reads that. */
import { gen, type Gen } from "@anomaly/tear/pbt";
import { redactCommand, redactText, redactUrls } from "@polaris/client/redact";
import { attributes } from "../traces/redact.ts";
import { masker } from "./record.ts";
import { scrubBody, scrubPath, scrubPathAndQuery } from "./scrub.ts";

const characters = (set: string, minLength: number, maxLength = minLength) =>
  gen
    .array(gen.constantFrom(...set.split("")), { minLength, maxLength })
    .map((parts) => parts.join(""));

const joined = (...parts: ReadonlyArray<Gen<string>>) =>
  gen.tuple(...parts).map((all) => all.join(""));

// No word of the texts around a value is made of these alone, so any four of them are the value's.
const lower = "jkqvwxz";

const upper = "JKQVWXZ";

const digits = "23456789";

const word = characters(lower, 4, 12);

const mixed = joined(characters(lower, 5, 8), characters(digits, 1, 4));

const symbolic = joined(characters(lower, 4, 8), characters("!$^*~", 1), characters(lower, 1, 4));

const pin = characters(digits, 4, 8);

const random = gen
  .array(joined(characters(upper, 1), characters(lower, 1), characters(digits, 1)), {
    minLength: 4,
    maxLength: 7,
  })
  .map((parts) => parts.join(""));

const spaced = joined(characters(lower, 4, 8), gen.constant(" "), characters(lower, 4, 8));

/** Holds a `:` or an `@`, and still a letter with a digit or a symbol. */
const marked = joined(
  characters(lower, 4, 6),
  gen.constantFrom(":", "@", "@@", ":@"),
  characters(lower, 4, 6),
  characters(`${digits}!$^*~`, 1, 3)
);

const numeric = characters(digits, 6, 10);

const markedNumeric = joined(
  characters(digits, 4, 6),
  gen.constantFrom(":", "@"),
  characters(digits, 4, 6)
);

const digitsAndSlash = joined(
  characters(digits, 4, 5),
  gen.constant("/"),
  characters(lower, 4, 8),
  gen.constantFrom("", "@jkqv", "/zz")
);

const body = (length: number, more = "") =>
  joined(gen.constant("jQ2"), characters(lower + upper + digits + more, length - 3));

const hex = (length: number) => characters("0123456789abcdef", length);

const capitals = (length: number) => characters("0123456789ABCDEF", length);

const vendor = (prefix: string, ...rest: ReadonlyArray<Gen<string>>) =>
  joined(gen.constant(prefix), ...rest);

/** Each vendor's documented shape, put together here so that no scanner takes one for a real token. */
export const vendorTokens = {
  openai: vendor("sk-proj-", body(40, "_-"), gen.constant("q")),
  stripe: vendor("sk_live_", body(24)),
  github: vendor("ghp_", body(36)),
  githubFine: vendor("github_pat_", body(60, "_"), gen.constant("q")),
  gitlab: vendor("glpat-", body(20)),
  slack: vendor("xoxb-", characters(digits, 12), gen.constant("-"), body(24)),
  google: vendor("AIza", body(35)),
  npm: vendor("npm_", body(36)),
  huggingface: vendor("hf_", body(34)),
  sendgrid: vendor("SG.", body(22), gen.constant("."), body(43)),
  digitalocean: vendor("dop_v1_", hex(64)),
  linear: vendor("lin_api_", body(40)),
  sentry: vendor(
    "sntrys_",
    body(40, "+/"),
    gen.constantFrom("", "=", "=="),
    gen.constant("_"),
    body(43)
  ),
  atlassian: vendor("ATATT3", body(60, "_"), gen.constant("="), capitals(8)),
  tailscale: vendor("tskey-auth-", body(16), gen.constant("-"), body(32)),
  tailscaleWrapped: vendor(
    "tskey-auth-",
    body(17),
    gen.constant("-"),
    body(20),
    gen.constant("--TL"),
    body(20, "+/"),
    gen.constant("-"),
    body(43)
  ),
  fly: vendor("FlyV1 fm2_", body(60, "+/"), gen.constantFrom("", "=", "==")),
  planetscale: vendor("pscale_tkn_", body(43)),
  docker: vendor("dckr_pat_", body(27)),
  shopify: vendor("shpat_", hex(32)),
  square: vendor("sq0csp-", body(43)),
  notion: vendor("ntn_", body(46)),
  replicate: vendor("r8_", body(37)),
  vault: vendor("hvs.", body(90)),
  aws: vendor("AKIA", characters(upper + digits, 16)),
  groq: vendor("gsk_", body(52)),
  resend: vendor("re_", body(33)),
  azure: joined(body(3), characters(digits, 1), gen.constant("Q~"), body(34)),
} satisfies Readonly<Record<string, Gen<string>>>;

const strongNames = [
  "password",
  "token",
  "api_key",
  "refresh_token",
  "db_password",
  "clientSecret",
  "X-Auth-Token",
  "GITHUB_TOKEN",
] as const;

const pinNames = ["pin", "user.pin"] as const;

const looseNames = ["seed", "salt", "sas", "bearer", "auth.bearer", "password_salt"] as const;

/** One text and its secret. `runs` marks a text whose value a shell would run, and an Approval shows. */
export type Sample = {
  readonly form: string;
  readonly text: string;
  readonly secret: string;
  readonly runs?: boolean;
};

type Read = (text: string) => string;

const mask = masker([]);

const attribute =
  (key: string): Read =>
  (text) =>
    JSON.stringify(attributes([{ key, value: { stringValue: text } }]));

const header =
  (name: string): Read =>
  (text) =>
    JSON.stringify(mask.headers([{ name, value: text }]));

/** Who reads each kind of text. */
export const readers = {
  text: {
    redactText,
    redactCommand,
    attributes: attribute("log.message"),
    body: scrubBody,
    jsonBody: (text) => scrubBody(JSON.stringify({ message: text })),
    headers: header("X-Note"),
  },
  url: {
    redactText,
    redactUrls,
    redactCommand: (text) => redactCommand(`curl ${text}`),
    attributes: attribute("url.full"),
    scrubPath,
    scrubPathAndQuery,
    "mask.url": mask.url,
    body: scrubBody,
    headers: header("Referer"),
    sentence: (text) => redactText(`GET ${text} failed`),
    quoted: (text) => redactText(`fetch(${JSON.stringify(text)})`),
  },
  target: {
    attributes: attribute("http.target"),
    scrubPathAndQuery,
    "mask.path": mask.path,
  },
  query: { attributes: attribute("url.query") },
  fragment: { attributes: attribute("url.fragment") },
  path: { attributes: attribute("url.path"), "mask.path": mask.path, scrubPath },
  form: { body: scrubBody, "mask.body": mask.body, redactText },
} satisfies Readonly<Record<string, Readonly<Record<string, Read>>>>;

export type Place = keyof typeof readers;

export type Case = Sample & { readonly place: Place };

const encoded = (text: string, times: number): string =>
  times === 0 ? text : encoded(encodeURIComponent(text), times - 1);

const HOST = "https://example.com";

type Wrap = readonly [name: string, wrap: (inner: string) => string];

// What stands before a part of a URL: nothing, a plain pair, or one in quotes.
const queryLeads = ["", "a=1&", "a='1'&", "name='a b'&"];

const pathLeads = ["/api/", "/odata/Users(name='a')/"];

/** `rest` as a query, as a fragment and behind a path that holds quotes, in a whole URL and alone. */
const inQuery = (form: string, secret: string, rest: string): ReadonlyArray<Case> =>
  queryLeads.flatMap((lead) => [
    { form: `${form} ?${lead}`, secret, place: "url" as const, text: `${HOST}/api?${lead}${rest}` },
    {
      form: `${form} ()?${lead}`,
      secret,
      place: "url" as const,
      text: `${HOST}/Users(name='a')?${lead}${rest}&z=1`,
    },
    { form: `${form} ?${lead}`, secret, place: "target" as const, text: `/api?${lead}${rest}` },
    {
      form: `${form} ()?${lead}`,
      secret,
      place: "target" as const,
      text: `/Users(name='a')?${lead}${rest}`,
    },
    { form: `${form} ?${lead}`, secret, place: "query" as const, text: `${lead}${rest}` },
    { form: `${form} #${lead}`, secret, place: "url" as const, text: `${HOST}/#${lead}${rest}` },
    { form: `${form} #${lead}`, secret, place: "fragment" as const, text: `${lead}${rest}` },
  ]);

const inPath = (form: string, secret: string, rest: string): ReadonlyArray<Case> =>
  pathLeads.flatMap((lead) =>
    ["", "/info", "?b=1"].flatMap((after) => [
      {
        form: `${form} ${lead}…${after}`,
        secret,
        place: "url" as const,
        text: `${HOST}${lead}${rest}${after}`,
      },
      {
        form: `${form} ${lead}…${after}`,
        secret,
        place: after.startsWith("?") ? ("target" as const) : ("path" as const),
        text: `${lead}${rest}${after}`,
      },
    ])
  );

const quotes: ReadonlyArray<Wrap> = [
  ["plain", (value) => value],
  ["single", (value) => `'${value}'`],
  ["double", (value) => `"${value}"`],
];

const jsonWraps = (name: string, value: string): ReadonlyArray<readonly [string, string]> => [
  ["json", JSON.stringify({ [name]: value })],
  ["json pair", JSON.stringify({ name, value })],
  ["json deep", JSON.stringify({ a: [{ b: 1, [name]: value }] })],
  [
    "json escaped",
    `{"\\u00${name.charCodeAt(0).toString(16)}${name.slice(1)}":${JSON.stringify(value)}}`,
  ],
];

/** A name and its value, in every place that ADR 0157 lets it stand. */
export const pairCases = (name: string, value: string, weak: boolean): ReadonlyArray<Case> => {
  const at = (form: string, place: Place, text: string): Case => ({
    form: `${name} ${form}`,
    place,
    text,
    secret: value,
  });

  const inText = ["=", ": ", ":"].flatMap((separator) =>
    quotes.flatMap(([quote, wrap]) => [
      at(`${separator}${quote}`, "text", `${name}${separator}${wrap(value)}`),
      at(`${separator}${quote}.`, "text", `Failed with ${name}${separator}${wrap(value)}.`),
      at(`${separator}${quote} next`, "text", `${name}${separator}${wrap(value)}, a=1`),
    ])
  );

  const inUrls = quotes.flatMap(([quote, wrap]) => [
    ...inQuery(`${name}=${quote}`, value, `${name}=${wrap(value)}`),
    ...inPath(`${name}=${quote}`, value, `${name}=${wrap(value)}`),
    ...inPath(`(${name}=${quote})`, value, `Item(${name}=${wrap(value)})`),
  ]);

  const nested = [0, 1, 2].flatMap((times) => [
    ...inPath(`${name} = ${times}`, value, `${name}${encoded("=", times)}${value}`),
    ...inQuery(
      `next ${name} ${times}`,
      value,
      `next=${encoded(`${HOST}/?a=1&${name}=${value}`, times + 1)}`
    ),
  ]);

  const json = jsonWraps(name, value)
    // A pair of `name` and `value` holds nothing to judge a weak name by.
    .filter(([form]) => !(weak && form === "json pair"))
    .flatMap(([form, text]) => [
      at(form, "form", text),
      ...[1, 2].flatMap((times) =>
        inQuery(`${name} ${form} ${times}`, value, `q=${encoded(text, times)}`)
      ),
    ]);

  return [
    ...inText,
    ...inUrls,
    ...nested,
    ...json,
    at("form", "form", `a=1&${name}=${value}&b=2`),
    at("form first", "form", `${name}=${encodeURIComponent(value)}&b=2`),
  ];
};

const between = [" ", " is ", " -> ", " => ", "\n", ": "];

const wraps: ReadonlyArray<Wrap> = [
  ...quotes,
  ["escaped", (value) => `\\"${value}\\"`],
  ["round", (value) => `(${value})`],
  ["square", (value) => `[${value}]`],
];

/** A random-looking word after a credential's name. */
const spacedCases = (name: string, value: string): ReadonlyArray<Case> =>
  between.flatMap((gap) =>
    wraps.map(([form, wrap]) => ({
      form: `${name}${JSON.stringify(gap)}${form}`,
      place: "text" as const,
      secret: value,
      text: `${name}${gap}${wrap(value)}`,
      runs: gap === "\n" || form === "round",
    }))
  );

const vendorCases = (name: string, token: string): ReadonlyArray<Case> => [
  ...["", "/log", ".", ", then", ")"].map((after) => ({
    form: `${name} …${after}`,
    place: "text" as const,
    secret: token,
    text: `got ${token}${after}`,
  })),
  { form: `${name} /var`, place: "text", secret: token, text: `/var/${token}/log` },
  ...(token.includes(" ")
    ? []
    : [
        ...inQuery(`${name} bare`, token, token),
        ...inQuery(`${name} a=`, token, `x=${token}`),
        ...inQuery(`${name} encoded`, token, `x=${encodeURIComponent(token)}`),
        ...inPath(name, token, token),
      ]),
];

const urlSchemes = ["https", "ftp", "postgres", "amqp", "imaps"];

const hosts = ["db.internal", "10.0.0.5", "[2001:db8::7]", "main"];

/** A login of a URL: alone, and inside another URL's query or path. */
const urlLoginCases = (
  form: string,
  login: string,
  secret: string,
  schemes: ReadonlyArray<string>
) =>
  schemes.flatMap((scheme) =>
    hosts.flatMap((host): ReadonlyArray<Case> => {
      const url = `${scheme}://${login}@${host}/app`;
      const name = `${scheme} ${form} ${host}`;

      return [
        ...(form.startsWith("user alone") || form.startsWith("empty")
          ? []
          : [{ form: name, place: "url" as const, secret, text: url }]),
        ...[0, 1, 2].flatMap((times) => [
          ...inQuery(`${name} in query ${times}`, secret, `next=${encoded(url, times)}`),
          ...inPath(`${name} in path ${times}`, secret, encoded(url, times)),
        ]),
      ];
    })
  );

const schemelessCases = (form: string, value: string, hostsFor: ReadonlyArray<string>) =>
  hostsFor.map((host) => ({
    form: `bob:${form}@${host}`,
    place: "text" as const,
    secret: value,
    text: `bob:${value}@${host}`,
  }));

const connected = (form: string, value: string): ReadonlyArray<Case> =>
  ["db.internal", "10.0.0.5", "[fe80::1%en0]", "main"]
    .flatMap((host) => [
      ...[":22", "/x", ":/var/data", ":2222/x"].map((after) => `bob:${value}@${host}${after}`),
      ...["ssh ", "scp -r a ", "connect to "].map((before) => `${before}bob:${value}@${host}`),
      ...["ssh:", "jdbc:postgresql:", "smtp:"].map((before) => `${before}bob:${value}@${host}`),
    ])
    .map((text) => ({
      form: `${form} ${text.replace(value, "…")}`,
      place: "text" as const,
      secret: value,
      text,
    }));

const services = [
  "db",
  "db.internal",
  "//db.internal:1521/orcl",
  "db.internal:1521/orcl",
  "10.0.0.5:1521/orcl",
  "[2001:db8::7]:1521/orcl",
  "//[2001:db8::7]:1521/orcl",
  "(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db.internal)(PORT=1521)))",
];

const oracleCases = (form: string, value: string): ReadonlyArray<Case> =>
  services.flatMap((service) => {
    const blank = value.includes(" ");
    const login = `scott/${value}@${service}`;

    const all = [
      `"${login}"`,
      `'${login}'`,
      `scott/"${value}"@${service}`,
      ...(blank ? [] : [login]),
    ];

    return all.flatMap((written) => {
      const alone = /^(?:\/\/|[^(]+:\d)/.test(service);

      return [
        `sqlplus ${written}`,
        `sqlplus -s -L ${written} @run.sql`,
        `sqlldr control=a.ctl userid=${written}`,
        `expdp ${written} dumpfile=a.dmp`,
        `impdp a=1 ${written}`,
        `rman target ${written}`,
        `rman target=${written}`,
        `rman target / catalog ${written}`,
        `rman target / catalog=${written}`,
        `rman target "sys/x@prod as sysdba" catalog ${written}`,
        `CONNECT ${written}`,
        `connecting as ${written}`,
        `jdbc:oracle:thin:${written}`,
        ...(alone ? [written, `got ${written}`] : []),
      ].map((text) => ({
        form: `${form} ${text.replace(value, "…")}`,
        place: "text" as const,
        secret: value,
        text,
      }));
    });
  });

const placeCases = (value: string): ReadonlyArray<Case> =>
  [
    `htpasswd -b users bob ${value}`,
    `rclone config create r s3 pass ${value}`,
    `net use Z: \\\\host\\share ${value} /user:bob`,
    `redis-cli AUTH ${value}`,
    `machine db.internal login bob password ${value}`,
    `curl -u bob:${value} ${HOST}`,
    `mysql --password=${value} db`,
    `cli --password ${value}`,
  ].map((text) => ({
    form: text.replace(value, "…"),
    place: "text" as const,
    secret: value,
    text,
  }));

/** Every family of the list, with a value of the shape it promises. */
export const families = {
  ...Object.fromEntries(
    strongNames.flatMap((name) =>
      Object.entries({ word, mixed, symbolic, pin, random }).map(([kind, values]) => [
        `${name} with a ${kind} value`,
        values.map((value) => pairCases(name, value, false)),
      ])
    )
  ),
  ...Object.fromEntries(
    pinNames.map((name) => [
      `${name} with digits`,
      pin.map((value) => pairCases(name, value, true)),
    ])
  ),
  ...Object.fromEntries(
    looseNames.map((name) => [
      `${name} with a random word`,
      random.map((value) => pairCases(name, value, true)),
    ])
  ),
  ...Object.fromEntries(
    [
      "token",
      "refresh_token",
      "db_password",
      "clientSecret",
      "ENV GITHUB_TOKEN",
      "api key",
      "secret key",
      "Access Key",
    ].map((name) => [
      `a random word after ${name}`,
      random.map((value) => spacedCases(name, value)),
    ])
  ),
  ...Object.fromEntries(
    Object.entries(vendorTokens).map(([name, tokens]) => [
      `a token of ${name}`,
      tokens.map((token) => vendorCases(name, token)),
    ])
  ),
  ...Object.fromEntries(
    Object.entries({ word, mixed, symbolic, marked, numeric }).map(([kind, values]) => [
      `a URL's login with a ${kind} password`,
      values.map((value) => urlLoginCases(kind, `bob:${value}`, value, urlSchemes)),
    ])
  ),
  "a URL's user alone": word.map((value) => urlLoginCases("user alone", value, value, ["https"])),
  "a URL's user with an empty password": word.map((value) =>
    urlLoginCases("empty password", `${value}:`, value, ["https"])
  ),
  "a service's login with digits and a slash": digitsAndSlash.map((value) =>
    urlLoginCases("digits/", `bob:${value}`, value, ["postgres", "amqp", "imaps", "redis"])
  ),
  ...Object.fromEntries(
    Object.entries({ mixed, symbolic, marked }).map(([kind, values]) => [
      `a login before a host with a ${kind} password`,
      values.map((value) => schemelessCases(kind, value, hosts)),
    ])
  ),
  ...Object.fromEntries(
    Object.entries({ numeric, markedNumeric }).map(([kind, values]) => [
      `a login before a dotted host with a ${kind} password`,
      values.map((value) => schemelessCases(kind, value, hosts.slice(0, 3))),
    ])
  ),
  ...Object.fromEntries(
    Object.entries({ word, mixed, symbolic, marked, numeric }).map(([kind, values]) => [
      `a connecting login with a ${kind} password`,
      values.map((value) => connected(kind, value)),
    ])
  ),
  ...Object.fromEntries(
    Object.entries({ word, mixed, symbolic, marked, spaced }).map(([kind, values]) => [
      `an Oracle login with a ${kind} password`,
      values.map((value) => oracleCases(kind, value)),
    ])
  ),
  "a password by its place": mixed.map(placeCases),
} satisfies Readonly<Record<string, Gen<ReadonlyArray<Case>>>>;

const decodings = (text: string): ReadonlyArray<string> => {
  const all = [text];

  for (let layer = 0; layer < 3; layer++) {
    all.push(
      all.at(-1)!.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
        try {
          return decodeURIComponent(run);
        } catch {
          return run;
        }
      })
    );
  }

  return all;
};

/** The parts of a secret that a text still shows, encoded or not. */
export const shown = (output: string, secret: string): ReadonlyArray<string> => {
  const parts = [secret, ...secret.split(/[\s:@/=._~-]+/)].filter((part) => part.length >= 4);
  const texts = decodings(output);

  return parts.filter((part) => texts.some((text) => text.includes(part)));
};

export type Reading = { readonly reader: string; readonly output: string };

/** What each reader of a case's place makes of it. */
export const readings = ({ place, text, runs = false }: Case): ReadonlyArray<Reading> =>
  Object.entries(readers[place])
    .filter(([reader]) => !runs || reader !== "redactCommand")
    .map(([reader, read]) => ({ reader: `${place}/${reader}`, output: read(text) }));

/** A name and its value apart, as a trace's attribute, a header and a JSON field hold them. */
export const keyed = (name: string, value: string): ReadonlyArray<Reading> => [
  { reader: "attributes", output: attribute(name)(value) },
  { reader: "mask.headers", output: header(name)(value) },
  { reader: "scrubBody", output: scrubBody(JSON.stringify({ [name]: value })) },
  { reader: "scrubBody number", output: scrubBody(`{"${name}":${JSON.stringify(value)},"a":1}`) },
];

export const keyedValues = {
  ...Object.fromEntries(strongNames.map((name) => [name, word])),
  ...Object.fromEntries(pinNames.map((name) => [name, pin])),
  ...Object.fromEntries(looseNames.map((name) => [name, random])),
} satisfies Readonly<Record<string, Gen<string>>>;
