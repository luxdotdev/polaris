import { expect, test } from "bun:test";
import { masker } from "../requests/record.ts";
import { sessionRedaction } from "./sessionRedaction.ts";

const both = (secret: string) => [
  (text: string) => sessionRedaction([secret])!.text(text),
  (text: string) => masker([secret]).text(text),
];

const SHELLY = `P@$$w0rd'x"y z!`;

/** What bash, Python and sed print for SHELLY (run under bash 5 and Python 3). */
const QUOTED = {
  "printf %q": String.raw`P@\$\$w0rd\'x\"y\ z\!`,
  "declare -p": String.raw`declare -x S="P@\$\$w0rd'x\"y z!"`,
  "set -x": String.raw`+ : 'P@$$w0rd'\''x"y z!'`,
  "python repr": String.raw`'P@$$w0rd\'x"y z!'`,
  "shlex.quote": `'P@$$w0rd'"'"'x"y z!'`,
  "sed s/'/''/g": `P@$$w0rd''x"y z!`,
};

test("a secret quoted or backslash-escaped by a shell or repr is redacted (V-277)", () => {
  for (const redact of both(SHELLY))
    for (const [command, output] of Object.entries(QUOTED)) {
      const redacted = redact(`$ ${command}\n${output}\ndone`);

      expect(redacted, command).not.toContain("w0rd");
      expect(redacted, command).toEndWith("\ndone");
    }
});

test("base64 enclosing a secret, percent-encoded or slash-escaped, is redacted (V-283)", () => {
  const secret = "s3cr3t?v>9!x";
  const encoded = Buffer.from(`u:${secret}`).toString("base64");

  const forms = [
    `d=${encodeURIComponent(encoded)}`,
    `{"d":"${encoded.replaceAll("/", "\\/")}"}`,
    `<a data-d="${encoded.replaceAll("/", "&#47;")}">`,
  ];

  for (const redact of both(secret))
    for (const form of forms) expect(redact(form), form).not.toContain(encoded.slice(0, 10));
});

test("a secret in Go's \\u0026 escapes or double-escaped JSON is redacted (V-290)", () => {
  const ambiguous = "a=1&b=2&c=3&d=4&tok=9f8e";
  const go = String.raw`{"u":"a=1&b=2&c=3&d=4&tok=9f8e"}`;
  const nested = String.raw`{"r":"{\"k\":\"sk_live_a\\u0026b\"}"}`;

  for (const redact of both(ambiguous)) expect(redact(go)).not.toContain("tok=9f8e");

  for (const redact of both("sk_live_a&b")) expect(redact(nested)).not.toContain("sk_live_a");
});

test("escapes without a secret in them are left as they are", () => {
  const text = String.raw`echo "it's \"fine\"" 'a'\''b' & &amp; &#47; d=dTpz%2F`;

  for (const redact of both(SHELLY)) expect(redact(text)).toBe(text);
});

test("a shell-quoted secret inside a JSON string, one or two deep, is redacted (V-316)", () => {
  // What `printf %s "$S" | jq -Rs @sh` prints for SHELLY.
  const jq = String.raw`"'P@$$w0rd'\\''x\"y z!'"`;

  for (const redact of both(SHELLY))
    for (const output of [
      jq,
      JSON.stringify(jq),
      JSON.stringify(QUOTED["shlex.quote"]),
      // PHP's and .NET's JSON, and HTML, escape the quotes too.
      jq.replaceAll("'", String.raw`\u0027`),
      QUOTED["set -x"].replaceAll("'", "&#39;"),
      QUOTED["set -x"].replaceAll("'", "&amp;#39;"),
    ]) {
      expect(redact(`ran ${output}\ndone`), output).not.toContain("w0rd");
      expect(redact(`ran ${output}\ndone`), output).toEndWith("done");
    }
});

test("a secret under up to ten layers of percent-encoding is redacted (V-232)", () => {
  for (const redact of both("top secret")) {
    let encoded = "top secret";

    for (let layer = 1; layer <= 10; layer++) {
      encoded = encodeURIComponent(encoded);
      expect(redact(`q ${encoded} end`), `${layer} layers`).not.toContain("secret end");
      expect(redact(`q ${encoded} end`), `${layer} layers`).toEndWith(" end");
    }

    expect(redact("q top%2525252520story end")).toBe("q top%2525252520story end");
  }
});
