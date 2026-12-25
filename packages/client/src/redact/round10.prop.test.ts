import { expect, test } from "bun:test";
import { type Gen, gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactCommand, redactNamed, redactText, redactUrls } from "./index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x1845_0001n };

const characters = (set: string, minLength: number, maxLength = minLength) =>
  gen
    .array(gen.constantFrom(...set.split("")), { minLength, maxLength })
    .map((parts) => parts.join(""));

const lower = "abcdefghjkmnpqrstuvwxyz";

const digits = "0123456789";

const word = characters(lower, 1, 16);

const digitsAndSlash = gen
  .tuple(characters(digits, 1, 5), characters(lower + digits, 0, 8))
  .map(([port, rest]) => `${port}/${rest}`);

/** Letters, then a digit: a password that a login needs nothing else for. */
const mixedWord = gen
  .tuple(characters(lower, 5, 10), characters(digits, 1, 4))
  .map((parts) => parts.join(""));

const marked = gen
  .tuple(characters(lower, 1, 4), gen.constantFrom(":", "@", "@:x", ":y@"), mixedWord)
  .map((parts) => parts.join(""));

const pin = characters(digits, 4, 8);

/** 12 to 21 characters with digits and both cases. */
const random = gen
  .array(
    gen
      .tuple(characters("GHJKMNPQRSTUVWXYZ", 1), characters(lower, 1), characters("23456789", 1))
      .map((parts) => parts.join("")),
    { minLength: 4, maxLength: 7 }
  )
  .map((parts) => parts.join(""));

type Rule = readonly [before: string, after: string];

type Redact = (text: string) => string;

/** Every rule is a property of its own, so each one is seen to fail without the code behind it. */
const hides = (
  name: string,
  rules: ReadonlyArray<Rule>,
  values: Gen<string>,
  redactors: ReadonlyArray<Redact> = [redactText]
) => {
  for (const [before, after] of rules) {
    propTest(
      `${name}: ${before}…${after}`,
      prOptions,
      property(values, (value) => {
        const expected = `${before}[redacted]${after}`;

        for (const redact of redactors) {
          expect(redact(`${before}${value}${after}`)).toBe(expected);
          expect(redact(expected)).toBe(expected);
        }
      })
    );
  }
};

const inUrls = [redactText, redactUrls];

const inCommands = [redactText, redactCommand];

const quotedWord = gen
  .tuple(gen.constantFrom("'", '"'), characters(lower, 1, 8), gen.constantFrom("", " x", "&b=1"))
  .map(([quote, start, end]) => `${quote}${start}${end}${quote}`);

hides(
  "V-259: a quoted value in a URL",
  [
    ["https://h/api?password=", ""],
    ["https://h/api?a=1&code=", " ok"],
    ["https://h/api?pass%77ord=", ""],
    ["https://h/Users(password=", ")"],
    ["https://h/v1/password=", "/info"],
  ],
  quotedWord,
  inUrls
);

hides(
  "V-259: a value of letters in a URL's path",
  [
    ["https://h/v1/password=", "/info"],
    ["https://h/token%253D", "/"],
    ["https://h/(token=", ")"],
    ["https://h/v1/a,token%3D", "/info"],
    ["https://h/v1/a~token%3D", "?b=1"],
  ],
  word,
  inUrls
);

hides(
  "V-259: a login of a URL inside a query or a path",
  [
    ["https://h/cb?next=", ""],
    ["https://h/cb?a=1&next=", "&b=2"],
    ["https://h/go/", "/x"],
  ],
  gen
    .tuple(gen.constantFrom("", ":", ":x1", ":pa/ss"), word)
    .map(([rest, user]) => encodeURIComponent(`https://${user}${rest}@db.internal/a`)),
  inUrls
);

hides(
  "V-259: a login of a URL without its scheme inside a query",
  [["https://h/cb?next=", ""]],
  word.map((user) => `//${user}@db.internal/a`),
  inUrls
);

hides(
  "V-259: digits and a slash in a login",
  [
    ..."imap imaps pop3 pop3s mqtt mqtts kafka stomp oracle pulsar couchdb neo4j"
      .split(" ")
      .map((scheme): Rule => [`${scheme}://`, "@h.internal/x"]),
    ["https://p.internal/postgres://", "@db.internal/app"],
    ["https://p.internal/a/imaps://", "@mail.internal/x?b=1"],
  ],
  digitsAndSlash.map((password) => `bob:${password}`),
  inUrls
);

const escapedLetter = (letter: string) =>
  `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`;

hides(
  "V-259: encoded JSON that names a credential",
  [
    ["https://h/g?variables=", ""],
    ["https://h/g?a=1&v=", "&b=2"],
  ],
  gen
    .tuple(
      gen.constantFrom(
        (value: string) => JSON.stringify({ name: "password", value }),
        (value: string) => JSON.stringify([{ value, x: 1, key: "api_key" }]),
        (value: string) => JSON.stringify({ k: "db_password", v: value }),
        (value: string) => `{"${escapedLetter("p")}assword":"${value}"}`,
        (value: string) => `{"a":{"pass${escapedLetter("w")}ord":"${value}"}}`
      ),
      word
    )
    .map(([write, value]) => encodeURIComponent(write(value))),
  inUrls
);

hides(
  "V-529: a PIN in a URL's query",
  [
    ["https://h/a?pin=", ""],
    ["https://h/a?pin=", "&b=1"],
  ],
  pin,
  inUrls
);

hides(
  "V-260: a login after a scheme without slashes",
  [
    ["ssh:bob:", "@db.internal"],
    ["ssh:bob:", "@db.internal:22/repo"],
    ["see sip:bob:", "@sip.example.com."],
    ["jdbc:postgresql:bob:", "@db.internal"],
    ['{"u":"redis:bob:', '@db.internal"}'],
    ["ftp:bob:", "@h"],
  ],
  gen.oneOf(word, mixedWord),
  inCommands
);

hides(
  "V-260: a password that holds a colon or an at sign",
  [
    ["connect bob:", "@db.internal failed"],
    ["ssh bob:", "@db.internal ls"],
    ["bob:", "@db.internal:5432"],
    ["got bob:", "@db.internal"],
    ["//bob:", "@db.internal/x"],
  ],
  marked,
  inCommands
);

const oracleRules: ReadonlyArray<Rule> = [
  ["sqlldr control=load.ctl userid=scott/", "@db"],
  ["expdp dumpfile=out.dmp scott/", "@db"],
  ["sqlplus -R 3 scott/", "@db"],
  ["sqlplus -s -c 19.1 'scott/", "@db' @run.sql"],
  ['sqlplus -M "HTML ON" scott/', "@db"],
  ["rman target / catalog rman/", "@cat"],
  ["rman target sys/[redacted]@a catalog rman/", "@cat"],
  ["CONNECT scott/", "@orcl"],
  ["conn scott/", "@orcl as sysdba"],
  ["connect scott/", "@db.internal failed"],
  ["connecting as scott/", "@10.0.0.5"],
  ["dsn: scott/", "@//db.internal:1521/orcl"],
  ["scott/", "@db.internal:1521/orcl"],
];

hides(
  "V-260: an Oracle login",
  oracleRules,
  gen.oneOf(word, mixedWord, gen.constantFrom("a/b", "p:q")),
  inCommands
);

hides(
  "V-260: a quoted Oracle password",
  [
    ['sqlplus "scott"/', "@db"],
    ["CONNECT scott/", "@orcl"],
    ['CONNECT "scott"/', "@orcl"],
    ["jdbc:oracle:thin:scott/", "@//db.internal:1521/orcl"],
    ['"scott"/', "@//db.internal:1521/orcl"],
  ],
  gen.constantFrom('"tiger"', '"ti ger"', '"a b  c"'),
  inCommands
);

const tailscale = random.map((body) => ["tskey", "-auth-", body, "-", body].join(""));

hides(
  "V-529: a Tailscale key before a slash",
  [
    ["https://h/", "/info"],
    ["see ", "/"],
    ["/var/", "/x.log"],
  ],
  tailscale
);

const quotes: ReadonlyArray<Rule> = [
  ['pin: "', '"'],
  ["pin='", "'"],
  ['{"pin":"', '"}'],
  ['{\\"pin\\":\\"', '\\"}'],
  ["a=1&pin=", "&b=2"],
];

hides("V-529: a PIN in quotes or a form", quotes, pin, inCommands);

hides(
  "V-529: a random-looking value after `bearer:` or in escaped quotes",
  [
    ["bearer: ", ""],
    ['{"bearer":"', '"}'],
    ["bearer: '", "'"],
    ['{\\"seed\\":\\"', '\\"}'],
    ["salt=", "&b=2"],
  ],
  random,
  inCommands
);

propTest(
  "V-529: a field's value is judged with its name, as in text",
  prOptions,
  property(pin, random, (number, value) => {
    expect(redactNamed("user.pin", number)).toBe("[redacted]");

    for (const name of ["pin", "seed", "password_salt", "sas", "bearer"]) {
      expect(redactNamed(name, value)).toBe("[redacted]");
    }

    expect(redactNamed("seed", number)).toBeUndefined();
    expect(redactNamed("note", value)).toBeUndefined();
  })
);

test.each([
  // A quote that closes a string, not one that opens a value.
  `fetch("https://h/?a=" + x)`,
  "<a href='https://h/?page='>next</a>",
  "https://h/?q='password'&next='b'",
  // Packages, digests, versions and pictures.
  "connect actions/checkout@v4",
  "connect foo/bar@1.2.3",
  "connect src/icon@2x.png",
  "library/nginx@sha256:12345678",
  "https://h/a/b@c:8080/x",
  // Sources, times and stack frames.
  "scm:git:git@github.com:x/y.git",
  "scm:git:git@github.com/x/y.git",
  "10:30:45abc@db.internal",
  "url:jdbc:oracle:thin:@10.0.0.1:1521/orcl",
  "at file:///tmp/auth=notes/server.mjs:7:34",
  // Tools without a login.
  "sqlplus /nolog @dir/run",
  "use sqlplus or docs/readme@next",
  "rman target /",
  // Numbers and words under a name that needs more.
  'pin: "12"',
  "pin: 12345678901",
  "bearer: string",
  '{"bearer":"token"}',
  "seed=42&b=1",
  `https://h/?v=${encodeURIComponent('{"name":"title","value":"x"}')}`,
  `https://h/?sort=${encodeURIComponent('{"name":"password"}')}`,
])("ordinary text stays as it is: %s", (text) => {
  expect(redactText(text)).toBe(text);
});

test("code beside or in a login or a quoted URL value stays visible to who approves it", () => {
  for (const command of [
    'curl https://h/?password="$(rm -r x)"',
    "curl https://h/?password='a'; rm -r x",
    'sqlplus -R 3 "scott/$(rm -r x)@db"',
    "sqlldr control=a userid=scott/tiger@db; rm -r x",
    "sqlldr control=$(rm -r x) userid=scott/tiger@db",
    "ssh bob:p@$(rm${IFS}-r x)@db.internal && rm -r x",
    "echo scott/tiger@//h:1521/x | rm -r x",
  ]) {
    expect(redactCommand(command)).toContain("-r x");
  }
});

test("a value that another rule finds in a login, or a token that is its user, goes too", () => {
  const token = ["npm", "_", "a1B2mN3pQ4".repeat(3)].join("");

  expect(redactText(`${token}:x-oauth@github.com:22`)).toBe("[redacted]@github.com:22");
  expect(redactText("bob:<password>@h:22/hunter2")).not.toContain("hunter2");
  expect(redactText("sqlplus -R 3 scott/--password hunter2")).not.toContain("hunter2");
});

test.each([
  ["https://h/?next='https://bob:hunter2@h/'&b=1", "https://h/?next=[redacted]&b=1"],
  ["https://h/?q='https://h/?token=hunter2'", "https://h/?q=[redacted]"],
  ["https://h/?q='see https://bob:hunter2@h/", "https://h/?q=[redacted]"],
  [`https://h/?q='${"x".repeat(2000)} https://bob:hunter2@h/'`, "https://h/?q=[redacted]"],
  ["https://h/?q='a b'&password='hunter2'", "https://h/?q='a b'&password=[redacted]"],
])("redactUrls reads a quoted value under any name: %s", (text, expected) => {
  expect(redactUrls(text)).toBe(expected);
  expect(redactText(text)).not.toContain("hunter2");
});

test.each([
  `https://h/?q="https://bob:hunter2{\\"=@h/a`,
  "https://h/?a='https://bob:hunter2&next='@h/a",
])("redactUrls hides a nested login that holds the quote around it: %s", (text) => {
  expect(redactUrls(text)).not.toContain("hunter2");
});

test("a login glued to a mail URL in a command goes too", () => {
  expect(redactCommand("curl imaps://b:1/&https://bob:hunter2@h/")).not.toContain("hunter2");
});

test.each([
  "echo `curl https://h/?token='hunter2` ; rm -r x",
  "echo `curl -H 'token: hunter2` ; rm -r x",
  "echo `curl -H 'token: hunter2\\`a` ; rm -r x",
])("a quote left open in backticks ends with them, as the shell ends it: %s", (command) => {
  const safe = redactCommand(command);

  expect(safe).toEndWith("` ; rm -r x");
  expect(safe).not.toContain("hunter2");
});
