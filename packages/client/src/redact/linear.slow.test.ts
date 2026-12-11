import { test } from "bun:test";
import { redactText } from "./index.ts";
import { expectLinear } from "./linear.testing.ts";

const repeated =
  (unit: string) =>
  (size: number): string =>
    unit.repeat(Math.ceil(size / unit.length));

// V-241: each shape rescanned the rest of the text per match, so 1 MiB took minutes. A ratio, not a
// budget: CI runners ran linear shapes past 1 s (ENG-1443).

/** Six timed runs per shape; a 2-core CI runner needs far more than bun's 5 s default. */
const LINEAR_TIMEOUT_MS = 120_000;

test.each([
  ["attached -u words without a colon", repeated(",-ua")],
  ["escaped quotes after a sensitive key", (n: number) => `password=\\"${repeated('\\\\"')(n)}`],
  ["marker-prefixed values", repeated("password=[redacted].")],
  ["marker-prefixed values on separate lines", repeated("password=[redacted].\n")],
  ["unclosed objects under sensitive keys", repeated('"secret":{\n')],
  ["unclosed arrays under sensitive keys", repeated("password: [")],
  ["name/value pairs without a value", repeated('{"name":"password",')],
  ["sensitive call forms", repeated('setPassword("')],
  ["percent-encoded pairs", repeated("token%3D")],
  ["tuple heads", repeated('["password",')],
  ["-p after -u", (n: number) => `mysql -u root ${repeated("-p ")(n)}`],
  ["URLs glued by escaped newlines", repeated("https://h/\\n")],
  ["URL path segments", (n: number) => `https://h/${repeated("eyJ.a/")(n)}`],
  ["capitalised key words", repeated("Secret Access ")],
  // Each shape below restarted a scan to the end of the line per match before ENG-1443.
  ["a long non-key", (n: number) => `token${"a".repeat(n)}: `],
  ["an unterminated quoted value", (n: number) => `password='${"a".repeat(n)}`],
  ["a run of question marks in a URL", (n: number) => `https://x/?${"?".repeat(n)}`],
  ["repeated partial JWTs", (n: number) => "eyJ-".repeat(n / 4)],
  ["quoted Authorization headers", repeated('"Authorization: x ')],
  ["unclosed sensitive XML tags", repeated("<password>")],
  ["escaped JSON keys", repeated('\\"password\\":\\"a\\" ')],
  ["empty YAML values", repeated("password:\n")],
  ["unterminated PEM blocks", repeated("-----BEGIN PRIVATE KEY-----\n")],
  ["scheme-relative userinfo", repeated("//a:")],
  ["URL matrix parameters", (n: number) => `https://x/${repeated(";a")(n)}`],
])(
  "redactText stays linear on %s",
  (_label, make) => {
    expectLinear(make, redactText);
  },
  LINEAR_TIMEOUT_MS
);

// Past ~128 KiB of these, tokenPattern drops out of the regex JIT: linear, but 10× slower per char.
test(
  "redactText stays linear on a run of unicode escapes",
  () => {
    expectLinear(repeated("\\u0070"), redactText, 128 * 1024);
  },
  LINEAR_TIMEOUT_MS
);
