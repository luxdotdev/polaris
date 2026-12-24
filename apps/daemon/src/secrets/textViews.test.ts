import { expect, test } from "bun:test";
import { SECRET_MAX_BYTES } from "@polaris/protocol";
import { streamRedactor, type TextRedaction } from "./redaction.ts";
import { masker } from "../requests/record.ts";
import { sessionRedaction } from "./sessionRedaction.ts";

const SECRET = "sk_live_9fQ2xLmT7vB4cZ81";

const redaction = sessionRedaction([SECRET])!;

/** Real output of each command on a file holding SECRET (macOS and GNU tools). */
const PRINTED = {
  xxd: "00000000: 736b 5f6c 6976 655f 3966 5132 784c 6d54  sk_live_9fQ2xLmT\n00000010: 3776 4234 635a 3831                      7vB4cZ81\n",
  "xxd -p": "736b5f6c6976655f39665132784c6d5437764234635a3831\n",
  "hexdump -C":
    "00000000  73 6b 5f 6c 69 76 65 5f  39 66 51 32 78 4c 6d 54  |sk_live_9fQ2xLmT|\n00000010  37 76 42 34 63 5a 38 31                           |7vB4cZ81|\n00000018\n",
  hexdump:
    "0000000 6b73 6c5f 7669 5f65 6639 3251 4c78 546d\n0000010 7637 3442 5a63 3138\n0000018\n",
  "od -c (BSD)":
    "0000000    s   k   _   l   i   v   e   _   9   f   Q   2   x   L   m   T\n0000020    7   v   B   4   c   Z   8   1\n0000030\n",
  "od -c (GNU)":
    "0000000   s   k   _   l   i   v   e   _   9   f   Q   2   x   L   m   T\n0000020   7   v   B   4   c   Z   8   1\n0000030\n",
  "fold -w 10": "sk_live_9f\nQ2xLmT7vB4\ncZ81",
  "grep --color=always live": "sk_\u001b[01;31m\u001b[Klive\u001b[m\u001b[K_9fQ2xLmT7vB4cZ81\n",
};

test("a secret a command prints split, coloured or as a hex dump is redacted (V-270)", () => {
  for (const [command, output] of Object.entries(PRINTED)) {
    const redacted = redaction.text(`$ ${command} key.txt\n${output}done\n`);

    expect(redacted, command).toContain("[secret]");
    expect(redacted, command).not.toContain("9fQ2");
    expect(redacted, command).not.toContain("39665132");
    expect(redacted, command).toStartWith(`$ ${command} key.txt\n`);
    expect(redacted, command).toEndWith("done\n");
  }
});

test("base64 of text holding a secret, wrapped at 16 or 76 columns, is redacted (V-270)", () => {
  const secret = "s3cr3t-Tok/en+9Zq";
  const encoded = Buffer.from(`prefix-padding-${secret}-suffix-padding`).toString("base64");

  for (const width of [16, 76]) {
    const wrapped = encoded.match(new RegExp(`.{1,${width}}`, "g"))!.join("\n");
    const redacted = sessionRedaction([secret])!.text(`out:\n${wrapped}\nend`);

    expect(Buffer.from(redacted.replace(/\s/g, ""), "base64").toString()).not.toContain(secret);
    expect(redacted).toContain("[secret]");
  }
});

test("a dump or folded text without the secret is left alone", () => {
  const other = "00000000: 6865 6c6c 6f0a                           hello.\n";

  expect(redaction.text(other)).toBe(other);
  expect(redaction.text("sk_live_\nother")).toBe("sk_live_\nother");
});

test("a short secret after a colour code, an escape or an underscore is redacted (V-230)", () => {
  const short = sessionRedaction(["4821"])!;

  const cases = [
    "\u001b[31m4821\u001b[0m",
    '{"out":"pin\\n4821\\n"}',
    "pin\\t4821",
    "x%0A4821",
    "Basic dXNlcjo0ODIx",
    "PIN_4821",
  ];

  for (const input of cases) expect(short.text(input), input).not.toContain("4821");

  for (const input of ["a48211", "order 14821", "x4821y"]) expect(short.text(input)).toBe(input);
});

test("a secret split across deltas in a mixed or enclosing encoded form never reaches a Client (V-227, V-272)", () => {
  const secret = "s3cr3t-Tok/en+9Zq";

  const cases: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["abcdef", ["a%", "62cdef\n"]],
    ["abcdef", ["ab\\u", "0063def\n"]],
    ["abcdef", ["e", "GFiY2RlZnk=\n"]],
    [secret, ["Authorization: Basic dXNlcjpzM2NyM3", "QtVG9rL2VuKzlacQ==\n"]],
  ];

  for (const [value, chunks] of cases) {
    const live = sessionRedaction([value]);
    const stream = streamRedactor(() => live);
    const sent = chunks.map((chunk) => stream.push(["s", "item"], chunk)).join("");

    expect(sent, chunks.join("|")).toContain("[secret]");
    expect(sent, chunks.join("|")).toEndWith("\n");
  }
});

test("a held tail stays redacted when the live secrets change before the next delta (V-275)", () => {
  let live: TextRedaction | null = sessionRedaction(["abcdef1"]);
  const stream = streamRedactor(() => live);
  const first = stream.push(["s"], "out: abc");
  live = null;

  expect(first + stream.push(["s"], "def1 done\n")).toBe("out: [secret] done\n");
});

test("a secret with a backslash, quoted or escaped by a shell or repr, is redacted (V-302)", () => {
  // Real bash 5 and python3 output for each secret, as the commands named print it.
  const printed: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    [
      "P@ss\\w0rd'$x!9",
      [
        "P@ss\\\\w0rd\\'\\$x\\!9",
        `declare -x S="P@ss\\\\w0rd'\\$x!9"`,
        "+ : 'P@ss\\w0rd'\\''$x!9'",
        `'P@ss\\w0rd'"'"'$x!9'`,
        `"P@ss\\\\w0rd'$x!9"`,
      ],
    ],
    ["a\tb'c$d!99", ["$'a\\tb\\'c$d!99'", "+ : $'a\\tb\\'c$d!99'"]],
  ];

  for (const [secret, outputs] of printed) {
    const live = sessionRedaction([secret])!;
    const send = masker([secret]);

    for (const output of outputs) {
      expect(live.text(output), output).toContain("[secret]");
      expect(live.text(output), output).not.toContain("w0rd");
      expect(live.text(output), output).not.toContain("d!99");
      expect(send.text(output), output).not.toContain("w0rd");
      expect(send.text(output), output).not.toContain("d!99");
    }
  }
});

test("a secret printed folded, coloured, dumped or in wrapped base64, one line or code per delta, never reaches a Client (V-305, V-297)", () => {
  const wrapped = Buffer.from(`prefix-padding-${SECRET}-suffix-padding`)
    .toString("base64")
    .match(/.{1,16}/g)!
    .map((line) => `${line}\n`);

  const streams: ReadonlyArray<ReadonlyArray<string>> = [
    ["sk_live_9f\n", "Q2xLmT7vB4\n", "cZ81\n"],
    ["sk_\u001b[01;31mli", "ve\u001b[m_9fQ2xLmT7vB4cZ81\n"],
    ["sk_\u001b[", "31mlive\u001b[m_9fQ2xLmT7vB4cZ81\n"],
    PRINTED.xxd.split(/(?<=\n)/),
    PRINTED["hexdump -C"].split(/(?<=\n)/),
    PRINTED["od -c (GNU)"].split(/(?<=\n)/),
    wrapped,
    // Wide gaps: the held window counts characters other than whitespace.
    ["sk_live_9f".split("").join(" ".repeat(400)), `${" ".repeat(400)}Q2xLmT7vB4cZ81\n`],
  ];

  for (const chunks of streams) {
    const stream = streamRedactor(() => redaction);
    const sent = [...chunks, "done\n"].map((chunk) => stream.push(["s", "item"], chunk)).join("");

    expect(sent, chunks.join("|")).toContain("[secret]");
    expect(sent, chunks.join("|")).not.toContain("9fQ2");
    expect(sent, chunks.join("|")).not.toContain("39665132");
    expect(Buffer.from(sent.replace(/\s/g, ""), "base64").toString()).not.toContain("9fQ2");
    expect(sent, chunks.join("|")).toEndWith("done\n");
  }
});

test("prose streams on while a secret is live: only a word that may begin one waits", () => {
  const stream = streamRedactor(() => redaction);

  expect(stream.push(["s"], "The build passed on the first try.\nNext we s")).toBe(
    "The build passed on the first try.\nNext we "
  );
  expect(stream.push(["s"], "hip it.\n")).toBe("ship it.\n");
});

/** What each command prints for a secret, whole in one piece redacted; `$ x` and `done` surround it. */
const SPLIT = {
  "V-227 escapes after punctuation": [
    ["p@ss'word!9", "p@ss&#x27;word!9"],
    ["p@ss'word!9", "x p@ss\\u0027word!9"],
    ["p@ss'word!9", "p%40ss%2527word!9"],
    ["p@ss'word!9", "'p@ss'\"'\"'word!9'"],
    [`P@$$w0rd'x"y z!`, JSON.stringify(JSON.stringify(JSON.stringify(`P@$$w0rd'x"y z!`)))],
    [`P@$$w0rd'x"y z!`, JSON.stringify(`'P@$$w0rd'\\''x"y z!'`)],
    ["héllo:s3cr3t", "h%C3%A9llo:s3cr3t"],
  ],
  "V-315 colons, coloured dumps, narrow base64": [
    ["user:my_secret_pw", "\\u0075ser:my_secret_pw"],
    [
      "my-super-secret",
      "\u001b[32m00000000:\u001b[0m 6d79 2d73 7570 6572  my-super\n\u001b[32m00000010:\u001b[0m 2d73 6563 7265 740a  -secret.",
    ],
    ["my-super-secret", "dXNlcjpteS1z\ndXBlci1zZWNyZXQ="],
    ["my-super-secret", "dXNl\ncjpt\neS1z\ndXBl\nci1z\nZWNy\nZXQ="],
  ],
  "V-305 colour codes": [
    [SECRET, "sk_\u001b[01;31m\u001b[Klive\u001b[m\u001b[K_9fQ2xLmT7vB4cZ81"],
    [SECRET, "sk_live_9fQ2xLmT7vB4cZ8\u001b[31m1\u001b[m"],
  ],
  "V-297 dumps cut inside a line": [
    [SECRET, PRINTED.xxd.trimEnd()],
    [SECRET, PRINTED["hexdump -C"].trimEnd()],
  ],
};

for (const [name, cases] of Object.entries(SPLIT))
  test(`a secret cut at any character across deltas never reaches a Client (${name})`, () => {
    for (const [secret, printed] of cases) {
      const live = sessionRedaction([secret])!;
      const text = `$ x\n${printed}\ndone.\n`;
      expect(live.text(text), printed).toContain("[secret]");

      const cuts = Array.from({ length: text.length - 1 }, (_, i) => [
        text.slice(0, i + 1),
        text.slice(i + 1),
      ]);

      for (const chunks of [...cuts, text.split("")]) {
        const stream = streamRedactor(() => live);
        const sent = chunks.map((chunk) => stream.push(["s", "item"], chunk)).join("");

        expect(sent, JSON.stringify(chunks)).toContain("[secret]");
        // Nothing the whole-text redaction would still replace has been sent.
        expect(live.text(sent), JSON.stringify(chunks)).toBe(sent);
        expect(sent, JSON.stringify(chunks)).not.toContain("vB4cZ81");
        expect(sent).toEndWith("\ndone.\n");
      }
    }
  });

test("secrets of the largest size the user may give are redacted, two at once", () => {
  const large = ["a", "b"].map((seed) =>
    Array.from({ length: 1300 }, (_, i) => Bun.hash(`${seed}${i}`).toString(36))
      .join("")
      .slice(0, SECRET_MAX_BYTES)
  );

  const text = large.join(" and ");
  expect(large[0]).toHaveLength(SECRET_MAX_BYTES);
  expect(sessionRedaction(large)!.text(text)).toBe("[secret] and [secret]");
  expect(masker(large).text(text)).toBe("•••••••• and ••••••••");
});
