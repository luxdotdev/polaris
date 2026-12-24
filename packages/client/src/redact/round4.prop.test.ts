import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText, redactUrls } from "./index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x2eda_0004n };

const filler = gen.constantFrom("", "ok ", "\n", "(", "{", " x=1 ", "see https://example.com/a ");

// ENG-1769 proofs, from sweeps S-308 and S-309: input, expected output.
const proofs: ReadonlyArray<readonly [string, string, string]> = [
  [
    "V-494",
    '<param name="user" key="password">hunter2</param>',
    '<param name="user" key="password">[redacted]</param>',
  ],
  [
    "V-494",
    '<param key="1" name="user" name="api_key">hunter2</param>',
    '<param key="1" name="user" name="api_key">[redacted]</param>',
  ],
  [
    "V-494",
    '<add name="user" key="password" value="hunter2"/>',
    '<add name="user" key="password" value=[redacted]/>',
  ],
  ["V-495", '<login note="a>b" password="hun\nter2"/>', '<login note="a>b" password=[redacted]/>'],
  [
    "V-495",
    `<login note='a>b' password='hun\nter2'>x</login>`,
    `<login note='a>b' password=[redacted]>x</login>`,
  ],
  [
    "V-495",
    '<password hint="a>b">hunter2</password>',
    '<password hint="a>b">[redacted]</password>',
  ],
  ["V-497", '<input value="hunter2" name="password">', '<input value=[redacted] name="password">'],
  ["V-497", '<add value="hunter2" key="Password"/>', '<add value=[redacted] key="Password"/>'],
  ["V-497", '<input type="password" value="hunter2">', '<input type="password" value=[redacted]>'],
  ["V-497", '<input id="password" value="hunter2">', '<input id="password" value=[redacted]>'],
  [
    "V-497",
    '<input type="password"\n value="hunter2">',
    '<input type="password"\n value=[redacted]>',
  ],
  ["V-497", "<input value=hunter2 type=password>", "<input value=[redacted] type=password>"],
  [
    "V-497",
    '<input\\n  value=\\"hunter2\\"\\n  type=\\"password\\"\\n/>',
    '<input\\n  value=[redacted]\\n  type=\\"password\\"\\n/>',
  ],
  ["V-498", '<div title="a>b" password="hun\nter2">', '<div title="a>b" password=[redacted]>'],
  [
    "V-498",
    '<a b="c"\n password="hun>te\nr2"\n token="zzz\nyyy">',
    '<a b="c"\n password=[redacted]\n token=[redacted]>',
  ],
  ["V-498", '<a b="c"\n password=\\"hun\nter2\\">', '<a b="c"\n password=[redacted]>'],
  [
    "V-499",
    "aws configure set --profile p aws_secret_access_key abc123",
    "aws configure set --profile p aws_secret_access_key [redacted]",
  ],
  ["V-499", "npm config set -- _authToken abc123", "npm config set -- _authToken [redacted]"],
  [
    "V-499",
    "npm config set --global --location=user _authToken abc123",
    "npm config set --global --location=user _authToken [redacted]",
  ],
  [
    "V-499",
    'aws configure set --profile "my prod" aws_secret_access_key abc123',
    'aws configure set --profile "my prod" aws_secret_access_key [redacted]',
  ],
  [
    "V-499",
    "aws configure set aws_secret_access_key --profile p 'a;b' abc123",
    "aws configure set aws_secret_access_key [redacted]",
  ],
  [
    "V-499",
    "aws configure set --profile token aws_secret_access_key abc123",
    "aws configure set --profile token [redacted]",
  ],
  [
    "V-499",
    "pulumi config set --secret dbPassword hunter2",
    "pulumi config set --secret [redacted]",
  ],
  [
    "V-499",
    'x config set --f api_key --p q "-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----"',
    "x config set --f api_key [redacted]",
  ],
  [
    "V-499",
    'x config set --f api_key --p "-----BEGIN CERTIFICATE-----\nzzz\n-----END CERTIFICATE-----" "-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----"',
    "x config set --f api_key [redacted]",
  ],
  ["V-500", "password&#x003D;hunter2", "password&#x003D;[redacted]"],
  ["V-500", "password&#0061;hunter2", "password&#0061;[redacted]"],
  ["V-500", "password&equals;hunter2", "password&equals;[redacted]"],
  ["V-500", "password&colon; hunter2", "password&colon; [redacted]"],
  ["V-500", "pass&#119;ord=hunter2", "pass&#119;ord=[redacted]"],
  ["V-500", "pass&#x77;ord=hunter2", "pass&#x77;ord=[redacted]"],
  ["V-500", "a &#34;pass&#119;ord&#34;: hunter2", "a &#34;pass&#119;ord&#34;: [redacted]"],
  ["V-500", "a&#10;password=hunter2", "a&#10;password=[redacted]"],
  ["V-500", "pass\\x77ord=hunter2", "pass\\x77ord=[redacted]"],
  ["V-500", "password%253Dhunter2", "password%253D[redacted]"],
  ["V-500", "password%25253Dhunter2%252526page=2", "password%25253D[redacted]%252526page=2"],
  [
    "V-500",
    "https://x.test/?pass%25252577ord=hunter2",
    "https://x.test/?pass%25252577ord=[redacted]",
  ],
  [
    "V-500",
    "https://x.test/?q=%7B%22password%22%3A%22hunter2%22%7D&b=2",
    "https://x.test/?q=[redacted]&b=2",
  ],
  ["V-500", "Bearer abc=defghijklmnopqrstuvwxyz0123456789", "[redacted]"],
];

test.each(proofs)("%s: %j keeps only the text around its credential", (_id, input, expected) => {
  expect(redactText(input)).toBe(expected);
});

const secretParts = ["hun", "ter2", "te\nr2", "abc123", "zzz", "yyy", "0123456789"];

propTest(
  "redactText removes every ENG-1769 proof in any surrounding text",
  prOptions,
  property(gen.constantFrom(...proofs), filler, filler, ([id, input], pre, post) => {
    const once = redactText(`${pre}${input}${post}`);

    for (const part of secretParts) expect(once.includes(part), `${id} leaked ${part}`).toBe(false);
    expect(redactText(once), `${id} idempotent`).toBe(once);
  })
);

// A tag with harmless attributes around a secret one, in any order, quoting and line breaks.
const secret = gen.constantFrom(
  "S3cr3tA",
  "S3cr3tA\nS3cr3tB",
  "S3cr3tA>S3cr3tB",
  "S3cr3tA > \n S3cr3tB"
);

const harmless = gen.constantFrom(
  'note="a>b"',
  "title='x > y'",
  'alt="it\'s"',
  "alt='say \"hi\"'",
  "checked",
  "size=3",
  'name="user"',
  'href="/a/b"',
  "note='<b>'"
);

const quoted = gen.constantFrom('"', "'", '\\"');

const gap = gen.constantFrom(" ", "\n", "\n  ", "\t");

const equals = gen.constantFrom("=", " = ", "\n=\n", "=\n");

const holders = gen.constantFrom<ReadonlyArray<string>>(
  ["password"],
  ["wsse:api-key"],
  ["value", 'type="password"'],
  ["value", 'name="password"'],
  ["value", "key='Api-Key'"],
  ["value", "id=password"]
);

propTest(
  "a secret attribute is hidden whole wherever it stands in its tag",
  prOptions,
  property(
    gen.array(harmless, { minLength: 0, maxLength: 4 }),
    gen.array(harmless, { minLength: 0, maxLength: 4 }),
    gen.tuple(holders, gen.bool()),
    gen.tuple(secret, quoted, equals),
    gen.tuple(gap, gen.constantFrom(">", "/>", " />", ">text</field>")),
    (before, after, [[name = "", ...names], namedFirst], [value, quote, is], [space, close]) => {
      const attribute = `${name}${is}${quote}${value}${quote}`;
      const holder = namedFirst ? [...names, attribute] : [attribute, ...names];
      const attributes = [...before, ...holder, ...after].join(space);
      const once = redactText(`<field${space}${attributes}${close} tail`);

      expect(once).not.toContain("S3cr3t");
      expect(once).toBe(
        `<field${space}${attributes.replace(`${quote}${value}${quote}`, "[redacted]")}${close} tail`
      );
      expect(redactText(once)).toBe(once);
    }
  )
);

propTest(
  "an element named by any of its attributes has its content hidden",
  prOptions,
  property(
    gen.array(harmless, { minLength: 0, maxLength: 4 }),
    gen.array(harmless, { minLength: 0, maxLength: 4 }),
    gen.constantFrom('name="password"', "key='api_key'", 'name=\\"token\\"'),
    gap,
    (before, after, name, space) => {
      const tag = `<param${space}${[...before, name, ...after].join(space)}>`;

      expect(redactText(`${tag}S3cr3tA</param> tail`)).toBe(`${tag}[redacted]</param> tail`);
    }
  )
);

test.each<readonly [string, ReadonlyArray<string>]>([
  // A quote that never closes, or closes past the element, must not carry the content out.
  ['<password type="x>hunter2</password> ok "later"', ["hunter2"]],
  ['<password type="x>hunter2</password><user type="y">bob</user>', ["hunter2"]],
  ['<login password="hun\nter2>x</login>', ["hun", "ter2"]],
  ['<login note="a>b" password="hun\nter2"', ["hun", "ter2"]],
  ["<div title=\"<input type='password' value='hunter2'>\">", ["hunter2"]],
  ['<input type="password" value="hun\\"ter2">', ["hun", "ter2"]],
  ['<input type="password" value="{hunter2">', ["hunter2"]],
  ['<login password="[hun\nter2">', ["hun", "ter2"]],
  ['<login password="C:\\" token="hun\nter2">', ["ter2"]],
])("redactText hides the credential of a malformed or nested tag: %j", (input, secrets) => {
  const once = redactText(input);

  for (const part of secrets) expect(once).not.toContain(part);
  expect(redactText(once)).toBe(once);
});

test("a tag with a long quoted value is still read to its end", () => {
  const icon = `data:image/png;base64,${"A".repeat(64 * 1024)}`;

  expect(redactText(`<input src="${icon}" value="hunter2" type="password">`)).toBe(
    `<input src="${icon}" value=[redacted] type="password">`
  );
});

test.each(["&#119;", "\\x70", "a&#x77;"])("a key glued to a long run of %s is read", (unit) => {
  const run = unit.repeat(5000);

  expect(redactText(`${run}password=hunter2`)).toBe(`${run}password=[redacted]`);
});

test("a long key written only in entities is read from its start", () => {
  const name = "password_for_the_production_database_of_the_shop";

  const key = name
    .split("")
    .map((char) => `&#${char.charCodeAt(0)};`)
    .join("");

  expect(redactText(`${key}=hunter2`)).toBe(`${key}=[redacted]`);
});

propTest(
  "redactText leaves harmless markup, commands and encodings unchanged",
  prOptions,
  property(
    gen.constantFrom(
      '<input value="bob" name="user" type="text">',
      '<input type="password" name="pw_field" placeholder="8 characters">',
      '<input type="password" value="">',
      '<label id="password">Password</label>',
      '<option id="token-count" value="5">',
      "<Row key={item.token}>text</Row>",
      "<Row key={session.key} name={field.password}>\n  text\n</Row>",
      '<a title="a>b" href="/x">more</a>',
      "if a <b and c = 5 then d> e",
      "aws configure set --profile prod region us-east-1",
      "npm config set --global registry https://registry.example/",
      "git config set --global user.name bob",
      "https://x.test/?q=%7B%22page%22%3A2%7D",
      "https://x.test/?q=100%25252525&lang=en",
      "a &equals; b &colon; c",
      "caf&#233; &#119;ord=1",
      "Bearer of news = good",
      "50%253D half"
    ),
    filler,
    (input, pre) => expect(redactText(`${pre}${input}`)).toBe(`${pre}${input}`)
  )
);

test("redactUrls reads a JSON object in a query value under any number of layers", () => {
  let value = '{"user":"bob","password":"hunter2"}';

  for (let layer = 1; layer <= 6; layer++) {
    value = encodeURIComponent(value);
    expect(redactUrls(`https://x.test/?q=${value}`), `${layer}`).toBe(
      "https://x.test/?q=[redacted]"
    );
  }
});
