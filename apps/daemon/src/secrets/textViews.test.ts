import { expect, test } from "bun:test";
import { SECRET_MAX_BYTES } from "@polaris/protocol";
import { redactDeep, streamRedactor, type TextRedaction } from "./redaction.ts";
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

/** Real output of dumps that list bytes as numbers, group four of them, or are quoted. */
const LISTED = {
  "xxd -i":
    "  0x73, 0x6b, 0x5f, 0x6c, 0x69, 0x76, 0x65, 0x5f, 0x39, 0x66, 0x51, 0x32,\n  0x78, 0x4c, 0x6d, 0x54, 0x37, 0x76, 0x42, 0x34, 0x63, 0x5a, 0x38, 0x31",
  "od -b":
    "0000000   163 153 137 154 151 166 145 137 071 146 121 062 170 114 155 124\n0000020   067 166 102 064 143 132 070 061                                \n0000030",
  "od -An -tu1":
    "          115 107  95 108 105 118 101  95  57 102  81  50 120  76 109  84\n           55 118  66  52  99  90  56  49                                ",
  "od -t x4":
    "0000000          6c5f6b73        5f657669        32516639        546d4c78\n0000020          34427637        31385a63                                \n0000030",
  "xxd, quoted":
    "> 00000000: 736b 5f6c 6976 655f 3966 5132 784c 6d54  sk_live_9fQ2xLmT\n> 00000010: 3776 4234 635a 3831                      7vB4cZ81",
  "python list(bytes)":
    "[115, 107, 95, 108, 105, 118, 101, 95, 57, 102, 81, 50, 120, 76, 109, 84, 55, 118, 66, 52, 99, 90, 56, 49]",
  base32: "ONVV63DJOZSV6OLGKEZHQTDNKQ3XMQRUMNNDQMI=",
  "od -t u2":
    "0000000     27507   27743   30313   24421   26169   12881   19576   21613\n0000020     30263   13378   23139   12600                                \n0000030",
  "hexdump -d":
    "0000000   27507   27743   30313   24421   26169   12881   19576   21613\n0000010   30263   13378   23139   12600                                \n0000018",
  "od -t d4":
    "0000000        1818192755      1600484969       844195385      1416449144\n0000020         876770871       825776739                                \n0000030",
  od: "0000000    065563  066137  073151  057545  063071  031121  046170  052155\n0000020    073067  032102  055143  030470                                \n0000030",
  "od -t u8":
    "0000000                                 6874030601412766579                               6083602750771390009\n0000020                                 3546684088679298615                                \n0000030",
  "od -An -t x2":
    "             6b73    6c5f    7669    5f65    6639    3251    4c78    546d\n             7637    3442    5a63    3138                                ",
  'python bytes.hex(":")':
    "73:6b:5f:6c:69:76:65:5f:39:66:51:32:78:4c:6d:54:37:76:42:34:63:5a:38:31",
  'bytes.hex("-"), upper case':
    "73-6B-5F-6C-69-76-65-5F-39-66-51-32-78-4C-6D-54-37-76-42-34-63-5A-38-31",
  "bytes.hex(',')": "73,6b,5f,6c,69,76,65,5f,39,66,51,32,78,4c,6d,54,37,76,42,34,63,5a,38,31",
  "python [hex(b) for b in …]":
    "['0x73', '0x6b', '0x5f', '0x6c', '0x69', '0x76', '0x65', '0x5f', '0x39', '0x66', '0x51', '0x32', '0x78', '0x4c', '0x6d', '0x54', '0x37', '0x76', '0x42', '0x34', '0x63', '0x5a', '0x38', '0x31']",
  "base32, lower case": "onvv63djozsv6olgkezhqtdnkq3xmqrumnndqmi=",
  "Buffer.toJSON()":
    '{"type":"Buffer","data":[115,107,95,108,105,118,101,95,57,102,81,50,120,76,109,84,55,118,66,52,99,90,56,49]}',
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

test("a secret printed as a list of its bytes is redacted to its last byte (V-311)", () => {
  // Every number, offsets aside, that stood for a byte of the secret.
  const left =
    /0x[0-9a-f]{2}|\b(?:061|49|31385a63|3831|7vB4cZ81|27507|12600|030470|3546684088679298615)\b/;

  for (const [command, output] of Object.entries(LISTED)) {
    const redacted = redaction.text(`$ x\n${output}\ndone\n`);

    expect(redacted, command).toContain("[secret]");
    expect(redacted, command).not.toMatch(left);
    expect(redacted, command).toStartWith("$ x\n");
    expect(redacted, command).toEndWith("\ndone\n");
  }
});

test("a secret in hex between separators or in lower-case base32 is masked in a Send (V-264)", () => {
  const send = masker(["knownSecret/+1"]);

  for (const printed of [
    "6b:6e:6f:77:6e:53:65:63:72:65:74:2f:2b:31",
    "6B-6E-6F-77-6E-53-65-63-72-65-74-2F-2B-31",
    "6b,6e,6f,77,6e,53,65,63,72,65,74,2f,2b,31",
    "nnxg653oknswg4tfoqxswmi",
  ]) {
    expect(send.text(`x ${printed} y`)).toBe("x •••••••• y");
    expect(send.body(`x ${printed} y`)).toBe("x •••••••• y");
  }
});

test("a byte list is read whatever stands between its numbers (V-311)", () => {
  const bytes = [...Buffer.from(SECRET)];

  for (const list of [
    bytes.join(":"),
    bytes.join("; "),
    bytes.join(" | "),
    bytes.map((byte) => `+ ${byte},`).join("\n"),
    bytes.map((byte) => `(${byte})`).join(""),
  ]) {
    expect(redaction.text(list), list).toContain("[secret]");
    expect(redaction.text(list), list).not.toMatch(/\d/);
  }
});

test("a secret given as a JSON list or map of its bytes is redacted (V-311)", () => {
  const bytes = [...Buffer.from(SECRET)];

  const redacted = redactDeep(
    { data: bytes, map: Object.fromEntries(bytes.entries()), exit: 0 },
    redaction.text
  );

  expect(JSON.stringify(redacted)).not.toMatch(/\b(?:115|107|49)\b/);
  expect(redacted).toMatchObject({ exit: 0 });

  for (const spread of [[bytes.slice(0, 9), bytes.slice(9)], bytes.map((b) => ({ b }))])
    expect(JSON.stringify(redactDeep(spread, redaction.text))).not.toMatch(/\d/);

  // Offsets, or the characters themselves, as text between the byte numbers, and the other way round.
  const mixed = [
    bytes.map((byte, at) => ({ at: at.toString(16).padStart(2, "0"), byte })),
    bytes.flatMap((byte, at) => [String(at), byte]),
    bytes.flatMap((byte, at) => [at, byte.toString(16)]),
    bytes.map((byte, at) => (at % 2 === 0 ? byte : String(byte))),
    bytes.map((byte) => ({ byte, text: String(byte) })),
  ];

  for (const listed of mixed) {
    const shown = JSON.stringify(redactDeep(listed, redaction.text));
    expect(shown, JSON.stringify(listed)).not.toMatch(/\b(?:115|107|6b|73)\b/);
    expect(shown).toContain("[secret]");
  }

  const plain = { data: [115, 107, 95, 108, 105, 118, 101], sizes: { a: 1, b: 2 } };
  expect(redactDeep(plain, redaction.text)).toEqual(plain);
});

test("numbers that don't spell the secret are left alone", () => {
  const table = "cpu 12 14 9 100 98 77 3\nmem 115 107 95 108 105 118 101 96\n[1, 2, 3, 4, 5, 6]\n";

  expect(redaction.text(table)).toBe(table);
  const stream = streamRedactor(() => redaction);
  const sent = table.split("").map((chunk) => stream.push(["s"], chunk));
  expect([...sent, stream.push(["s"], "done\n")].join("")).toBe(`${table}done\n`);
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
  "V-311 byte lists and other dumps": Object.values(LISTED).map(
    (printed) => [SECRET, printed] as const
  ),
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
}, 60_000);

test("beside byte numbers that spell a secret, strings that look like hex stay (ENG-1806)", () => {
  const bytes = [...Buffer.from(SECRET)];
  const around = { id: "a1b2c3d4", name: "add", ref: "deadbeef" };

  for (const spread of [bytes.map((b) => ({ b })), [bytes.slice(0, 9), bytes.slice(9)]]) {
    const shown = redactDeep({ ...around, spread }, redaction.text);

    expect(shown).toMatchObject(around);
    expect(JSON.stringify(shown)).not.toMatch(/\b(?:115|107|49)\b/);
  }

  // The bytes and the words in one list.
  expect(redactDeep([...bytes, "a1b2c3d4", "add"], redaction.text)).toEqual([
    ...bytes.map(() => "[secret]"),
    "a1b2c3d4",
    "add",
  ]);
});

test("signed bytes written as quoted strings are redacted, whole and at any cut (ENG-1806)", () => {
  const value = "clé-privée-été";
  const signed = [...Buffer.from(value)].map((byte) => String(byte > 127 ? byte - 256 : byte));
  const live = sessionRedaction([value])!;

  const lists = [
    JSON.stringify(signed),
    `['${signed.join("', '")}']`,
    JSON.stringify(JSON.stringify(signed)),
  ];

  for (const list of lists) {
    const text = `out: ${list}\ndone\n`;
    expect(live.text(text), list).toContain("[secret]");
    expect(live.text(text), list).not.toMatch(/\d/);

    for (let cut = 1; cut < text.length; cut++) {
      const stream = streamRedactor(() => live);
      const sent = [text.slice(0, cut), text.slice(cut)].map((part) => stream.push(["s"], part));

      expect(sent.join(""), `cut at ${cut}`).not.toMatch(/\d/);
    }
  }
});

test("a quoted negative number is left alone when it spells nothing", () => {
  const text = '["-61", "-87", "12"] and \'-3\'\n';

  expect(redaction.text(text)).toBe(text);
});

test("a secret's bytes as numbers don't keep a mixed copy beside them from being read (ENG-1806)", () => {
  const bytes = [...Buffer.from(SECRET)];
  const mixed = bytes.map((byte, at) => (at % 2 === 0 ? byte : String(byte)));
  const row = (b: number | string) => ({ b });
  const around = { id: "a1b2c3d4", count: 115, size: "73" };

  for (const [first, second] of [
    [bytes, mixed],
    [mixed, bytes],
    [mixed, bytes.map((byte) => byte.toString(16))],
  ] as const)
    for (const copies of [
      [...first, ...second],
      [...first, ...second].map(row),
      [...first.map(row), { ...around }, ...second.map(row)],
      // Labels as text between the bytes, which only the numbers' own reading passes over.
      { a: bytes.map((b, at) => ({ at: `0${at}`, b })), b: mixed.map(row) },
    ]) {
      const shown = JSON.stringify(redactDeep({ rows: copies, after: around }, redaction.text));

      expect(shown).toEndWith(`"after":${JSON.stringify(around)}}`);
      expect(shown.match(/"?\[secret\]"?/g)!.length).toBeGreaterThanOrEqual(2 * bytes.length);
      expect(shown).not.toMatch(/\b(?:107|95|108|105|118|6b|5f|6c)\b/);
    }
});
