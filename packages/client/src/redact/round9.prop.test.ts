import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactCommand, redactText, redactUrls } from "./index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x1835_0001n };

const characters = (set: string, minLength: number, maxLength = minLength) =>
  gen
    .array(gen.constantFrom(...set.split("")), { minLength, maxLength })
    .map((parts) => parts.join(""));

const triple = gen
  .tuple(
    characters("GHJKMNPQRSTUVWXYZ", 1),
    characters("abcdefghjkmnpqrstuvwxyz", 1),
    characters("23456789", 1)
  )
  .map((parts) => parts.join(""));

/** 21 characters with digits and both cases. */
const random = gen.array(triple, { minLength: 7, maxLength: 7 }).map((parts) => parts.join(""));

type Rule = readonly [before: string, after: string];

/** `rule` around a value is hidden, only the value goes, and a second pass changes nothing. */
const expectHidden = ([before, after]: Rule, value: string) => {
  const expected = `${before}[redacted]${after}`;

  expect(redactText(`${before}${value}${after}`)).toBe(expected);
  expect(redactText(expected)).toBe(expected);
};

const pathPairs = gen.constantFrom<Rule>(
  ["https://h/reset/token%3D", "/x"],
  ["https://h/reset/token%253D", "/x"],
  ["https://h/reset/token%25253d", "?a=1"],
  ["https://h/%74oken%3D", "/x"],
  ["https://h/r%2Ftoken%3D", "/x"],
  ["https://h/a:password%3D", ""],
  ["https://h/v%3D1%26token=", "/x"],
  ["https://h/reset/token\\u003d", "/x"],
  ["https://h/reset/token=", "/x"]
);

propTest(
  "V-259: a value in a URL's path is hidden after an `=` in any encoding",
  prOptions,
  property(pathPairs, random, (rule, value) => {
    expectHidden(rule, value);
    expect(redactUrls(`${rule[0]}${value}${rule[1]}`)).toBe(`${rule[0]}[redacted]${rule[1]}`);
  })
);

const hosts = ["@10.0.0.1", "@db.internal", "@192.168.1.20, retrying", "@[::1]", "@10.0.0.1."];

const logins = gen
  .tuple(gen.constantFrom("bob:", "dial tcp app:", 'host: "app:'), gen.constantFrom(...hosts))
  .map(([before, after]): Rule => [before, after]);

propTest(
  "V-260: a login's password is hidden before an address, and when it is digits only",
  prOptions,
  property(
    logins,
    gen.oneOf(gen.constantFrom("hunter2", "p4ss-w0rd", "$123456"), characters("0123456789", 6, 16)),
    expectHidden
  )
);

const ipv6 = gen.constantFrom("[::1]", "[2001:db8::7]", "[::ffff:10.0.0.1]", "[fe80::1%en0]");

const ipv6Logins = gen
  .tuple(
    gen.constantFrom<Rule>(
      ["bob:", ":5432"],
      ["bob:", ":22, retrying"],
      ["bob:", "/app"],
      ['host: "to:', ':5432/app"'],
      ["ssh bob:", ""],
      ["ssh -p 22 user:", " ls"],
      ["scp 'bob:", ":/f' ."],
      ["connecting to app:", ""],
      ["mailto:bob:", ""]
    ),
    ipv6
  )
  .map(([[before, after], host]): Rule => [before, `@${host}${after}`]);

propTest(
  "a login's password is hidden before a bracketed IPv6 host with a port, a path or a connecting command",
  prOptions,
  property(
    ipv6Logins,
    gen.oneOf(
      gen.constantFrom("hunter", "abc", "p4ss-w0rd", "$1"),
      characters("0123456789", 2, 16)
    ),
    (rule, password) => {
      expectHidden(rule, password);
      expect(redactCommand(`${rule[0]}${password}${rule[1]}`)).toBe(rule.join("[redacted]"));
    }
  )
);

const oracles = gen.constantFrom<Rule>(
  ["sqlplus 'scott/", "@db'"],
  ['sqlplus -s "scott/', '@db" @run.sql'],
  ["sqlplus 'scott/", "@db as sysdba'"],
  ["sqlplus 'scott/", "' x"],
  ["sqlplus 'scott/", ""],
  ["expdp userid='scott/", "@db' x"],
  ["expdp 'userid=scott/", "@db' x"],
  ['{"cmd":"sqlplus \\"scott/', '@db\\" -s"}'],
  ["sqlplus 'scott/", "@db' && ls 'x'"]
);

propTest(
  "V-260: an Oracle password in quotes is hidden whole, blanks and all",
  prOptions,
  property(
    oracles,
    gen.constantFrom("ti ger", "tiger", "a b  c", "ti@g er", "ti/g er"),
    (rule, password) => {
      expectHidden(rule, password);
      expect(redactCommand(`${rule[0]}${password}${rule[1]}`)).toBe(rule.join("[redacted]"));
    }
  )
);

const names = gen.constantFrom(
  ..."access_token refresh_token db_password client_secret clientSecret GITHUB_TOKEN TOKEN_2".split(
    " "
  ),
  ..."x-api-key session_cookie hmac_signature config.db_password credentials cookie jwt".split(" ")
);

const gaps = gen.constantFrom<Rule>(
  [" ", ""],
  ["\t", " ok"],
  [" is ", ". Then"],
  [" -> ", ""],
  [" (", ")"],
  [" '", "'"],
  ["\n", "\nok"]
);

propTest(
  "V-529: a random-looking word is hidden after any credential's name",
  prOptions,
  property(
    gen.constantFrom("", "ENV ", "setenv ", "got "),
    names,
    gaps,
    random,
    (command, name, [gap, after], value) => {
      expectHidden([`${command}${name}${gap}`, after], value);
    }
  )
);

propTest(
  "V-529: a bare Shopify token is hidden whole",
  prOptions,
  property(
    gen.constantFrom("at", "ca", "pa", "ss"),
    characters("0123456789abcdef", 32),
    (kind, body) => {
      expectHidden(["got (", ")"], `shp${kind}_${body}`);
    }
  )
);

const value = "Zx9Qk7Lm2Vp4Rt8WsY3nB";

test.each([
  // V-259: a page's name, and a key that is no credential's.
  "https://h/reset/token%3Ddocs",
  "https://h/page%3D2/tokenizer%3Dfoo1",
  // V-260: times, ports, versions, numbers and addresses.
  "10:30@",
  "at 10:30@db.internal",
  "bob:123@",
  "bob:123@db.internal",
  "host:8080@2x",
  "host:8080@db.internal",
  "job:202412@main",
  "ts:1734567890@node.local",
  "id:123456@mail.example.com",
  "2026-12-25T10:30:123456@db.internal",
  "app:stable1@120.0.0.1.2",
  "ping:admin@10.0.0.1",
  "ping:admin@[::1]",
  "to:bob@[::1]",
  "ssh to:bob@[::1",
  "a:b@[::1]/e",
  "see note:word@[12]/x",
  "see note:word@[abc]:1",
  "connect note:word@[later]",
  "note:word@[a:b]c/d",
  // V-529: prose, types, files, records and paths.
  "refresh_token rotated",
  "access_token expired",
  "db_password must be changed before 2027",
  "clientSecret OAuth2ClientProvider",
  "access_token 2f31b89c90b76548fe3dc2f93ace21689f5aac20",
  `server.key ${value}`,
  `session ${value}`,
  `agent_session ${value}`,
  `session_id ${value}`,
  `pageToken ${value}`,
  `password_policy ${value}`,
  `docs/access_token ${value}`,
  `$GITHUB_TOKEN ${value}`,
  `access_token ${value}.json`,
  `shpss_${"rewrite_".repeat(4)}`,
])("ordinary text stays as it is: %s", (text) => {
  expect(redactText(text)).toBe(text);
});

test("the code in a quoted Oracle login stays visible to who approves it", () => {
  expect(redactCommand('sqlplus "scott/$(rm -r x)@db"')).toContain("rm -r x");
  expect(redactCommand("sqlplus 'scott/ti ger@db'; rm -r x")).toBe(
    "sqlplus 'scott/[redacted]@db'; rm -r x"
  );
});

test("a name that is no credential's hides no rule that starts in it", () => {
  expect(redactText("server.token a1b2c3d4e5f6g7 password=hunter2")).toBe(
    "server.token a1b2c3d4e5f6g7 password=[redacted]"
  );
});
