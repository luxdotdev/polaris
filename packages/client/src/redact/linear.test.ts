import { expect, test } from "bun:test";
import { redactText } from "./index.ts";

const megabyte = 1024 * 1024;

const repeated = (unit: string): string => unit.repeat(Math.ceil(megabyte / unit.length));

// V-241: each shape rescanned the rest of the text per match, so 1 MiB took minutes.
test.each([
  ["attached -u words without a colon", repeated(",-ua")],
  ["escaped quotes after a sensitive key", `password=\\"${repeated('\\\\"')}`],
  ["marker-prefixed values", repeated("password=[redacted].")],
  ["marker-prefixed values on separate lines", repeated("password=[redacted].\n")],
  ["unclosed objects under sensitive keys", repeated('"secret":{\n')],
  ["unclosed arrays under sensitive keys", repeated("password: [")],
  ["name/value pairs without a value", repeated('{"name":"password",')],
  ["sensitive call forms", repeated('setPassword("')],
  ["percent-encoded pairs", repeated("token%3D")],
  ["tuple heads", repeated('["password",')],
  ["-p after -u", `mysql -u root ${repeated("-p ")}`],
  ["URLs glued by escaped newlines", repeated("https://h/\\n")],
  ["URL path segments", `https://h/${repeated("eyJ.a/")}`],
  ["capitalised key words", repeated("Secret Access ")],
])("redactText stays linear on 1 MiB of %s", (_label, input) => {
  const start = performance.now();
  redactText(input);
  expect(performance.now() - start).toBeLessThan(1000);
});
