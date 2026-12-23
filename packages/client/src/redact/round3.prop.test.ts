import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText, redactUrls } from "./index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x2eda_0003n };

const filler = gen.constantFrom("", "ok ", "\n", "(", "{", " x=1 ", "see https://example.com/a ");

const awsSecret = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");

// S1 round 3 proofs (ENG-1495), from sweeps S-203, S-204 and S-215: input, fragments that must go.
const proofs: ReadonlyArray<readonly [string, string, ReadonlyArray<string>]> = [
  ["V-248", "Bearer password=hunter2", ["hunter2"]],
  ["V-249", '<password type="text">hunter2</password>', ["hunter2"]],
  ["V-249", '<api-key enabled="true">abc123def</api-key>', ["abc123def"]],
  ["V-249", '<password value="hunter2"/>', ["hunter2"]],
  ["V-249", "<password value='hunter2' />", ["hunter2"]],
  ["V-249", '<password value="hunter2">hunter3</password>', ["hunter2", "hunter3"]],
  ["V-249", '<password value="hunter2"></password>', ["hunter2"]],
  ["V-249", '<password\n  encrypted="false">hunter2</password>', ["hunter2"]],
  ["V-249", '<credentials password="hunter2">hunter3</credentials>', ["hunter2", "hunter3"]],
  ["V-249", '<secret api-key="abc123def">hunter3</secret>', ["abc123def", "hunter3"]],
  ["V-249", '<param name="password" token="abc123def">hunter3</param>', ["abc123def", "hunter3"]],
  ["V-248", "Basic dXNlcjpwYXNz=</auth>", ["dXNlcjpwYXNz"]],
  ["V-248", "Basic dXNlcjpwYXNz=.", ["dXNlcjpwYXNz"]],
  ["V-248", "Bearer dXNlcjpwYXNz=&x", ["dXNlcjpwYXNz"]],
  ["V-248", "Bearer dXNlcjpwYXNz==|x", ["dXNlcjpwYXNz"]],
  ["V-248", "Bearer abcdefgh1=hunter2", ["abcdefgh1"]],
  ["V-248", "Bearer password==hunter2", ["hunter2"]],
  ["V-248", "Basic dXNlcjpwYXNzPw==<br>", ["dXNlcjpwYXNzPw"]],
  ["V-248", "Basic dXNlcjpwYXNzPw=.next", ["dXNlcjpwYXNzPw"]],
  ["V-248", "Bearer password={a: hunter2, b: hunter3}", ["hunter2", "hunter3"]],
  ["V-248", "Bearer password=[hunter2, hunter3]", ["hunter2", "hunter3"]],
  ["V-248", "Bearer authorization=Digest hunter2", ["hunter2"]],
  [
    "V-249",
    '<credentials password=\n"a>hunter2" type="x">hunter3</credentials>',
    ["a>hunter2", "hunter3"],
  ],
  ["V-249", '<login user="bob" password\n=\n"hunter2"/>', ["hunter2"]],
  ["V-249", '<login user="bob" password\n=\n"hunter2">x</login>', ["hunter2"]],
  ["V-249", '<login password=\n"a>hunter2"/>', ["hunter2"]],
  ["V-249", '<login password=\n"a>hunter2">x</login>', ["hunter2"]],
  ["V-249", '<param name="password" value\n=\n"hunter2"/>', ["hunter2"]],
  [
    "V-249",
    '<credentials password\n="hunter2" type="x">hunter3</credentials>',
    ["hunter2", "hunter3"],
  ],
  [
    "V-249",
    '<credentials password=\n"hunter2" type="x">hunter3</credentials>',
    ["hunter2", "hunter3"],
  ],
  [
    "V-249",
    '<credentials password="hun\nter2" type="x">hunter3</credentials>',
    ["hun", "ter2", "hunter3"],
  ],
  [
    "V-249",
    '<password url="https://bob:hunter2@h.example/">hunter3</password>',
    ["hunter2", "hunter3"],
  ],
  [
    "V-249",
    '<password data="Authorization: Bearer abc123def">hunter3</password>',
    ["abc123def", "hunter3"],
  ],
  [
    "V-249",
    '<param name="password" src="https://h.example/?sig=abc123def">hunter3</param>',
    ["abc123def", "hunter3"],
  ],
  ["V-250", "https://x.test/?pass%2577ord=hunter2", ["hunter2"]],
  ["V-250", "https://x.test/?pass%252577ord=hunter2", ["hunter2"]],
  ["V-250", "https://x.test/?pass%2577ord%=hunter2", ["hunter2"]],
  ["V-250", "https://x.test/?redirect=https%253A%252F%252Fy%252F%253Ftoken%253Dabc123", ["abc123"]],
  ["V-250", "https://x.test/?next=%252Fcb%253Fcode%253Dabc123%2526x%253D1", ["abc123"]],
  ["V-251", `aws configure set aws_secret_access_key ${awsSecret}`, [awsSecret, "K7MDENG"]],
  ["V-251", "aws configure set aws_session_token 'abc 123def'", ["abc", "123def"]],
  ["V-251", "npm config set //registry.example/:_authToken abc123def", ["abc123def"]],
  ["V-251", "machine api.example login bob password hunter2", ["hunter2"]],
  ["V-251", "machine api.example\n  login bob\n  password hunter2", ["hunter2"]],
  ["V-251", "default login bob password hunter2", ["hunter2"]],
  ["V-251", "machine api.example password hunter2 login bob", ["hunter2"]],
  ["V-253", '{"url":"https://x.blob.example/c?sv=2020\\u0026sig=ActualSecret"}', ["ActualSecret"]],
  ["V-253", '"https://x/cb?state=1\\u0026code=ActualSecret"', ["ActualSecret"]],
  ["V-253", '"https://x/cb?a=1\\u0026key=ActualSecret"', ["ActualSecret"]],
  ["V-253", '"https://x/cb?a=1\\u0026token\\u003dActualSecret"', ["ActualSecret"]],
  ["V-253", '{"cmd":"export PASSWORD\\u003dhunter2"}', ["hunter2"]],
  ["V-253", '{"q":"a=1\\u0026password=hunter2"}', ["hunter2"]],
  ["V-253", '{"q":"a\\u003d1\\u0026password\\u003dhunter2"}', ["hunter2"]],
  ["V-253", "password\\u003a hunter2", ["hunter2"]],
  ["V-253", '{"s":"{\\u0027password\\u0027: \\u0027hunter2\\u0027}"}', ["hunter2"]],
  ["V-253", "{&quot;password&quot;:&quot;hunter2&quot;}", ["hunter2"]],
  ["V-253", "{&#34;password&#34;:&#34;hunter2&#34;}", ["hunter2"]],
  ["V-253", "{&#x22;password&#x22;: &#x22;hunter2&#x22;}", ["hunter2"]],
  ["V-253", "password&#61;hunter2", ["hunter2"]],
  ["V-253", "password&#x3D;hunter2", ["hunter2"]],
  ["V-254", '<wsse:Password Type="PasswordText">hunter2</wsse:Password>', ["hunter2"]],
  ["V-254", "<ns:password>hunter2</ns:password>", ["hunter2"]],
  ["V-254", "<n1:token>ActualSecret</n1:token>", ["ActualSecret"]],
  ["V-254", '<password type="x">hunter2</password>', ["hunter2"]],
  ["V-254", "<password >hunter2</password>", ["hunter2"]],
  ["V-254", '<param name="password">hunter2</param>', ["hunter2"]],
  ["V-254", '<wsse:Password wsu:Id="p1" Type="t">hunter2</wsse:Password>', ["hunter2"]],
  [
    "V-254",
    '<soap:Envelope><wsse:Password Type="t">requestSecret</wsse:Password></soap:Envelope>',
    ["requestSecret"],
  ],
];

propTest(
  "redactText removes every S1 round-3 proof in any surrounding text",
  prOptions,
  property(gen.constantFrom(...proofs), filler, filler, ([id, input, secrets], pre, post) => {
    const once = redactText(`${pre}${input}${post}`);

    for (const part of secrets) expect(once.includes(part), `${id} leaked ${part}`).toBe(false);
    expect(redactText(once), `${id} idempotent`).toBe(once);
  })
);

// V-248: a scheme in any case with a letters-only token, wherever it is a whole value.
const schemes = gen.constantFrom("bearer", "basic", "BEARER", "BASIC", "Bearer", "Basic", "bEaReR");

const wholeValues = gen.constantFrom<readonly [string, string]>(
  ["", ""],
  ["status: ", "\nnext line"],
  ['{"status":"', '","n":1}'],
  ['{\\"status\\":\\"', '\\"}'],
  ["span.name=", ""],
  ["(", ")"],
  ["auth = '", "'"]
);

propTest(
  "redactText removes a standalone authentication scheme and token in any case",
  prOptions,
  property(
    schemes,
    gen.constantFrom("abcdefghi", "abcdefgh", "abc123", "QWERTYUIOP"),
    wholeValues,
    (scheme, token, [pre, post]) => {
      const once = redactText(`${pre}${scheme} ${token}${post}`);

      expect(once.includes(token), `${scheme} ${token} in ${pre}…${post}`).toBe(false);
      expect(redactText(once)).toBe(once);
    }
  )
);

test.each<readonly [string, string]>([
  ["bearer abcdefghi", "[redacted]"],
  ['{"status":"BASIC abcdefghi","n":1}', '{"status":"[redacted]","n":1}'],
  ["Bearer password=hunter2 ok", "Bearer [redacted]"],
  ['<password type="text">hunter2</password>', '<password type="text">[redacted]</password>'],
  ['<password value="hunter2"/>', "<password [redacted]/>"],
  [
    '<wsse:Password Type="PasswordText">hunter2</wsse:Password><wsse:Nonce>n</wsse:Nonce>',
    '<wsse:Password Type="PasswordText">[redacted]</wsse:Password><wsse:Nonce>n</wsse:Nonce>',
  ],
  ['<param name="password">hunter2</param>', '<param name="password">[redacted]</param>'],
  [
    '<credentials password="hunter2" type="x">hunter3</credentials> ok',
    '<credentials password=[redacted] type="x">[redacted]</credentials> ok',
  ],
  [
    "https://x.test/?a=1&pass%2577ord=hunter2&b=2",
    "https://x.test/?a=1&pass%2577ord=[redacted]&b=2",
  ],
  [
    "https://x.test/?redirect=https%253A%252F%252Fy%252F%253Ftoken%253Dabc123&b=2",
    "https://x.test/?redirect=[redacted]&b=2",
  ],
  [
    "aws configure set aws_secret_access_key abc123 --profile dev",
    "aws configure set aws_secret_access_key [redacted] --profile dev",
  ],
  [
    "machine api.example login bob password hunter2 machine b.example",
    "machine api.example login bob password [redacted] machine b.example",
  ],
  [
    '"https://x/cb?state=1\\u0026code=ActualSecret\\u0026ok=1"',
    '"https://x/cb?state=1\\u0026code=[redacted]\\u0026ok=1"',
  ],
  ["PASSWORD\\u003dhunter2 USER\\u003dbob", "PASSWORD\\u003d[redacted] USER\\u003dbob"],
  [
    "{&quot;password&quot;:&quot;hunter2&quot;,&quot;n&quot;:1}",
    "{&quot;password&quot;:[redacted],&quot;n&quot;:1}",
  ],
  ["password&#61;hunter2 user&#61;bob", "password&#61;[redacted] user&#61;bob"],
  ["<password required>hunter2</password> ok", "<password required>[redacted]</password> ok"],
  ["<password required>hunter2", "<password required>[redacted]"],
  ["<password required>hunter2</user> ok", "<password required>[redacted]</user> ok"],
  ["<password required> hunter2 </password> ok", "<password required>[redacted]</password> ok"],
])("redactText keeps the text around a round-3 credential (%#)", (input, expected) => {
  expect(redactText(input)).toBe(expected);
});

test.each<readonly [string, string]>([
  ["https://x.test/?pass%2577ord=hunter2", "https://x.test/?pass%2577ord=[redacted]"],
  ["https://x/cb?state=1\\u0026sig=ActualSecret", "https://x/cb?state=1\\u0026sig=[redacted]"],
  ["https://x/?token=abc?def&b=1", "https://x/?token=[redacted]&b=1"],
])("redactUrls reads encoded keys and separators (%#)", (input, expected) => {
  expect(redactUrls(input)).toBe(expected);
});

// The new forms must not take prose, markup or harmless settings with them.
propTest(
  "redactText leaves round-3 harmless text unchanged",
  prOptions,
  property(
    gen.constantFrom(
      "a basic example of the bearer pattern",
      "A basic example failed",
      "The bearer plant grows",
      "basic authentication is not enabled for this route",
      "token_type=bearer",
      '<user type="admin">bob</user>',
      '<input name="email" type="text">',
      '<param name="timeout">30</param>',
      "<Key>photos/2026/a.jpg</Key>",
      '<s3:Key xmlns:s3="urn:x">photos/a.jpg</s3:Key>',
      "if a <b and c> d then stop",
      "https://x.test/?page%2532=7&q=caf%25C3%25A9",
      "https://x.test/?q=100%&lang=en",
      "aws configure set region us-east-1",
      "git config set user.name bob",
      "the default password is not shown here",
      "enter your login and password to continue",
      "machine learning needs data; a password does not",
      "tom &amp; jerry: &quot;cat&quot; and mouse",
      '{"a":"x\\u003dy","b":"p\\u0026q"}',
      "C:\\temp\\\\build\\\\out"
    ),
    filler,
    (input, pre) => expect(redactText(`${pre}${input}`)).toBe(`${pre}${input}`)
  )
);

test.each([
  "copilot --resume=<session id> exited with ENOENT",
  "Stream<LiveSession | null>): host refused, exit 7",
  "resume <session id>, 40 rows returned",
  "Map<Session | null, () => void> is not assignable",
])("redactText leaves a placeholder or a generic type alone: %s", (text) => {
  expect(redactText(text)).toBe(text);
});
