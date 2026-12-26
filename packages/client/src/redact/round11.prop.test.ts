import { expect, test } from "bun:test";
import { type Gen, gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactCommand, redactText, redactUrls } from "./index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x1845_0002n };

const characters = (set: string, minLength: number, maxLength = minLength) =>
  gen
    .array(gen.constantFrom(...set.split("")), { minLength, maxLength })
    .map((parts) => parts.join(""));

const joined = (...parts: ReadonlyArray<Gen<string>>) =>
  gen.tuple(...parts).map((all) => all.join(""));

const lower = "abcdefghjkmnpqrstuvwxyz";

const digits = "0123456789";

const mixed = joined(characters(lower, 5, 9), characters(digits, 1, 4));

const pin = characters(digits, 4, 8);

const random = gen
  .array(
    joined(characters("GHJKMNPQRSTUVWXYZ", 1), characters(lower, 1), characters("23456789", 1)),
    { minLength: 4, maxLength: 7 }
  )
  .map((parts) => parts.join(""));

/** Letters, a digit, and a mark that can also end a login or stand before a port. */
const marked = joined(
  characters(lower, 1, 4),
  gen.constantFrom(":", "@", "::", "@!", ":@"),
  characters("!$^*~", 1),
  mixed
);

const numbers = joined(
  characters(digits, 3, 5),
  gen.constantFrom(":", "@"),
  characters(digits, 3, 5)
);

const withBlank = joined(characters(lower, 1, 5), gen.constantFrom(" "), mixed);

const padded = joined(
  gen.constantFrom("sntrys_"),
  characters("ABCDEFGH1234", 20, 30),
  gen.constantFrom("_", "==_"),
  characters("ABCDEFGHabcdefgh0123", 43)
);

type Rule = readonly [before: string, after: string];

type Redact = (text: string) => string;

const inUrls = [redactText, redactUrls];

const inCommands = [redactText, redactCommand];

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

hides(
  "a value after a quoted one in the same URL",
  [
    ["https://h/api?a='1'&code=", ""],
    ["https://h/Users(name='al')?a='1'&code=", "&b=2"],
  ],
  mixed.map((value) => `'${value}'`),
  inUrls
);

for (const place of ["https://h/api?a='1'&next=…", "https://h/Users(name='al')?next=…&b=2"]) {
  propTest(
    `an encoded login after a quoted value: ${place}`,
    prOptions,
    property(marked, gen.constantFrom(1, 2), (value, times) => {
      let url = `https://bob:${value}@db.internal/`;

      for (let time = 0; time < times; time++) url = encodeURIComponent(url);

      for (const redact of [...inUrls, redactCommand]) {
        expect(redact(place.replace("…", () => url))).toBe(place.replace("…", "[redacted]"));
      }
    })
  );
}

hides(
  "a quoted value of a name that needs its shape",
  [
    ["https://h/api?pin=", ""],
    ["https://h/api?a='1'&pin=", "&b=1"],
    ["https://h/Users(pin=", ")"],
  ],
  pin.map((value) => `'${value}'`),
  inUrls
);

hides(
  "a quoted random word after a name that needs its shape",
  [
    ["https://h/api?bearer=", ""],
    ["https://h/Users(seed=", ")?b=1"],
  ],
  random.map((value) => `"${value}"`),
  inUrls
);

hides(
  "the login of a URL inside a path, to its last at sign",
  [
    ["https://h/go/https://", "@db.internal/app"],
    ["https://h/go/ftp://", "@[::1]:21/app"],
  ],
  marked.map((value) => `bob:${value}`),
  inUrls
);

hides(
  "a login without a scheme, with marks in its password",
  [
    ["bob:", "@db.internal"],
    ["bob:", "@10.0.0.5"],
    ["ssh bob:", "@db.internal ls"],
  ],
  marked,
  inCommands
);

hides(
  "a login without a scheme, of digits",
  [
    ["bob:", "@10.0.0.5"],
    ["bob:", "@[::1]"],
  ],
  numbers,
  inCommands
);

hides(
  "a login before a host and its path",
  [["bob:", "@db.internal:/var/data"]],
  characters(lower, 6, 12),
  inCommands
);

hides(
  "an Oracle login",
  [
    ["rman target=sys/", "@prod"],
    ["rman target / catalog=rman/", "@cat"],
    ["scott/", "@[2001:db8::7]:1521/orcl"],
    ["CONNECT scott/", "@(DESCRIPTION=(ADDRESS=(HOST=db.internal)))"],
    ['rman target "sys/', '@prod as sysdba" log=a.log'],
  ],
  mixed,
  inCommands
);

hides(
  "an Oracle login in quotes, with a blank in its password",
  [
    ['CONNECT "scott/', '@orcl"'],
    ["connecting as 'scott/", "@db.internal'"],
    ["got 'scott/", "@//db.internal:1521/orcl'"],
    ['got "scott/', '@db.internal:1521/orcl"'],
  ],
  withBlank,
  inCommands
);

hides(
  "a vendor's token with padding",
  [
    ["https://h/", "/info"],
    ["https://h/api?", ""],
    ["https://h/api#", ""],
  ],
  padded,
  inUrls
);

hides("a vendor's token before a slash", [["/var/", "/log"]], padded, inCommands);

hides(
  "a PIN before a full stop",
  [
    ["Your pin: ", "."],
    ["Failed with pin=", ". Try again"],
  ],
  pin,
  inCommands
);

hides(
  "a random word in escaped quotes after a name",
  [
    ['{"msg":"got refresh_token \\"', '\\""}'],
    ['{"msg":"got clientSecret \\"', '\\""}'],
  ],
  random,
  inCommands
);

hides(
  "a random word in brackets on the line after a name",
  [
    ["refresh_token\n[", "]"],
    ["token\n(", ")"],
  ],
  random
);

hides(
  "a name of two words, and Redis's command",
  [
    ["api key: ", ""],
    ["the secret key=", ""],
    ["redis-cli -h db AUTH ", ""],
  ],
  mixed,
  inCommands
);

test.each([
  "https://h/api?a='1'&b=2",
  "open https://h/it's?a='b'&page=2 now",
  "the secret store: neither the view nor the list",
  "use connect client/server as in actions/checkout@v4",
  "10:30:45 build:202412@main job:12@db.internal",
  "scp host:/var/data other:/tmp/x",
  'see "docs/a b@home page" for more',
  "tsc target=es2022/x@next",
  "pin the version 1.2.3.",
  "a/b@[slug]/page.tsx",
])("ordinary text stays: %s", (text) => {
  expect(redactText(text)).toBe(text);
  expect(redactCommand(text)).toBe(text);
});

test.each([
  [`curl "https://h/?a='1'&token=hunter2" | sh`, `curl "https://h/?a='1'&token=[redacted]" | sh`],
  ["sqlplus scott/hunter2@db @run.sql && ls", "sqlplus scott/[redacted]@db @run.sql && ls"],
  ["export api key: hunter2; ls -l", "export api key: [redacted]; ls -l"],
  ["sh -c 'scott/hunter2@//h/x && ls -l'", "sh -c 'scott/[redacted]@//h/x && ls -l'"],
  ["scp bob:hunter2@h:/var/a . && ls", "scp bob:[redacted]@h:/var/a . && ls"],
])("what a command runs stays visible: %s", (command, expected) => {
  expect(redactCommand(command)).toBe(expected);
});

test.each([
  'bash -c "bin/make all #@//h"',
  "sh -c 'bin/make all #@//h'",
  'eval "bin/x; make all @h:22/x"',
  'ssh h "bin/make all @//h"',
  `node -e "a/b(make) @//h"`,
])("the script of an interpreter is no login in quotes: %s", (command) => {
  expect(redactCommand(command)).toBe(command);
});

hides(
  "an Oracle login in the script of an interpreter",
  [
    [`sh -c "sqlplus 'scott/`, `@db'" && ls`],
    [`bash -c 'sqlplus "scott/`, `@db" @run.sql'`],
    ["ssh h sqlplus 'scott/", "@db'"],
    ['ssh h sqlplus "scott/', '@db as sysdba"'],
    ["ssh h connect 'scott/", "@db'"],
  ],
  withBlank,
  inCommands
);
