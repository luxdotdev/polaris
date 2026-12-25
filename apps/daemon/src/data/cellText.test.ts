import { expect, test } from "bun:test";
import { maskJsonCredentials } from "./jsonCredentials.ts";
import { scrubCellText } from "./cellText.ts";

const SECRET = "hunter2-S3CRET";

test("a netrc password is hidden after any blanks and line breaks (V-524)", () => {
  for (const before of [
    "",
    "  \t",
    "\n\n",
    "text\r\n  ",
    "\u00a0",
    "machine h ",
    "machine h\n  login u\n  ",
    "machine h login u account a \n\t",
  ])
    for (const word of ["password", "passwd"]) {
      const shown = scrubCellText(`${before}${word} \t${SECRET} tail`, []);

      expect(shown, JSON.stringify(before)).toBe(`${before}${word} \t[redacted] tail`);
    }
});

test("a credential key is found in JSON that is cut or invalid, whichever quote opens it", () => {
  const isKey = (key: string) => key.endsWith("password");

  for (const text of [
    `{"password" : "${SECRET}`,
    `{"a\\"password": "${SECRET}"`,
    `"open \\"password": "${SECRET}"`,
    `x\\"y\\" "password"\n:"${SECRET}"`,
    `{"\\u0070assword":"${SECRET}"`,
  ])
    expect(maskJsonCredentials(text, isKey), text).toBe('"[redacted]"');

  const plain = '{"a\\"b": "password", "c"';
  expect(maskJsonCredentials(plain, isKey)).toBe(plain);
});

test("a credential key after a long run of escaped quotes is found (V-524)", () => {
  // The regular expression this replaced took quadratic time here, gave up, and found no key.
  const text = `${'\\"'.repeat(100_000)}x", "password":"${SECRET}" z`;

  expect(maskJsonCredentials(text, (key) => key === "password")).toBe('"[redacted]"');
});
