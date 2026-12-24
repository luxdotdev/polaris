import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { joinArgv, redactArgv } from "./redact.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x2eda_0548n };

const marks = ["Qq7", "Ww8", "Kk5", "Vv6"];

// Whatever a shell, a URL or a field list would end a value at, between parts that must all be gone.
const secret = gen
  .tuple(
    ...[0, 1, 2].map(() =>
      gen.constantFrom(
        ..."; & | < > ( ) $ ` ' \" # * ? ~ ! { } [ ] \\ , = : é a".split(" "),
        " ",
        "\n",
        "\t",
        "",
        ",x=",
        "&k=",
        "$(id)",
        "`id`",
        " -p ",
        "'\\''",
        '{"a":"b"}',
        "//u:p@h"
      )
    )
  )
  .map((between) => marks.map((mark, at) => mark + (between[at] ?? "")).join(""));

const flagged = gen
  .tuple(
    gen.constantFrom(
      ["--password"],
      ["--token="],
      ["--api-key"],
      ["-u", "bob:"],
      ["DB_PASSWORD="],
      ["password="],
      ["--env=apiToken="],
      ["Authorization: "]
    ),
    secret
  )
  .map(([[flag = "", before = ""], value]) =>
    /[= ]$/.test(flag) ? [flag + value] : [flag, before + value]
  );

const other = gen.constantFrom(
  "",
  "-v",
  "a b",
  "x;y",
  "it's",
  "src/x.ts",
  "--port=80",
  "*",
  "\n",
  "é"
);

const argvOf = gen
  .tuple(
    gen.constantFrom("node", "psql", "/usr/bin/node", "evil", "my app"),
    gen.array(other, { maxLength: 2 }),
    flagged,
    gen.array(other, { maxLength: 2 })
  )
  .map(([program, before, secrets, after]) => [program, ...before, ...secrets, ...after]);

/** The words of a line that quotes only as `joinArgv` does; undefined when a quote is left open. */
const wordsOf = (line: string): ReadonlyArray<string> | undefined => {
  const words = line.match(/(?:'[^']*'|"(?:[^"\\]|\\[^])*"|[^\s'"\\])+/g) ?? [];

  if (words.join(" ") !== line) return;

  return words.map((word) =>
    word.replace(
      /'([^']*)'|"((?:[^"\\]|\\[^])*)"/g,
      (_: string, single: string | undefined, double: string | undefined) =>
        single ?? (double ?? "").replace(/\\([^])/g, "$1")
    )
  );
};

propTest(
  "a joined argv reads back as its arguments",
  prOptions,
  property(argvOf, (argv) => expect(wordsOf(joinArgv(argv))).toEqual(argv))
);

propTest(
  "V-547: a redacted argv shows no part of a flag's secret and keeps every argument",
  prOptions,
  property(argvOf, (argv) => {
    const redacted = redactArgv(argv);

    for (const mark of marks) expect(redacted, JSON.stringify(argv)).not.toContain(mark);
    expect(wordsOf(redacted)?.length, redacted).toBe(argv.length);
  })
);
