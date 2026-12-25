import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactCommand, redactText } from "./index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x2eda_0547n };

const secret = "Zx9Qv7Lm2Kp4w";

/** A piece of a command: its text, and the parts of it that run and so must stay visible, in order. */
type Piece = { readonly text: string; readonly visible: ReadonlyArray<string> };

const shown = (text: string): Piece => ({ text, visible: [text] });

const join = (pieces: ReadonlyArray<Piece>, glue = ""): Piece => ({
  text: pieces.map(({ text }) => text).join(glue),
  visible: pieces.flatMap(({ visible }) => visible),
});

const around = (open: string, piece: Piece, close: string): Piece =>
  join([shown(open), piece, shown(close)]);

const hidden = (text: string): Piece => ({ text, visible: [] });

const separator = gen.constantFrom(";", "&&", "||", "|", "&", "\n", " ; ", " && ", " | ", " &\n");

const tail = gen.constantFrom("", "+/=", ".x", "%40", "\\;", "\\ y", "$", "$HOME", "${X:-y}");

const plain = tail.map((end) => hidden(secret + end));

const single = gen
  .constantFrom("", ";", " | sh ", "$(id)", "`id`", " && x", "\\", ">y", "(")
  .map((middle) => hidden(`'${secret}${middle}${secret}'`));

const argument = gen
  .constantFrom("-v", "./file", "--all", "src/x.ts", "'a b'", ">/tmp/out", "2>&1", "</dev/null")
  .map(shown);

const nameOf = (names: ReadonlyArray<string>) => gen.constantFrom(...names).map(shown);

/** Commands that run one of `names`, with secrets where a command takes them, `depth` deep. */
const scriptOf = (
  names: ReadonlyArray<string>,
  depth: number
): ReturnType<typeof gen.constant<Piece>> => {
  const inner = depth === 0 ? gen.constant(shown("id -u")) : scriptOf(names, depth - 1);

  const substitution = gen
    .tuple(gen.constantFrom(["$(", ")"], ["<(", ")"]), inner)
    .map(([[open = "", close = ""], script]) => around(open, script, close));

  const dollar = inner.map((script) => around("$(", script, ")"));

  const double = gen
    .tuple(gen.constantFrom("", secret, `${secret};x `), dollar, gen.constantFrom("", secret))
    .map(([before, code, after]) => join([hidden(`"${before}`), code, hidden(`${after}"`)]));

  const value = gen.oneOf(plain, single, double, substitution);

  const assignment = gen
    .tuple(gen.constantFrom("TOKEN=", "DB_PASSWORD=", "api_key=", "PassWord="), value)
    .map(([key, held]) => join([shown(key), held]));

  const secretArgument = gen
    .tuple(gen.constantFrom("--password ", "--token=", "--api-key ", "-u bob:"), value)
    .map(([flag, held]) => join([shown(flag), held]));

  // Another field of a header ends its value, so these hold none.
  const header = gen
    .tuple(gen.constantFrom("", secret), dollar, gen.constantFrom("", secret))
    .map(([before, code, after]) =>
      join([shown('-H "Authorization: '), hidden(`Bearer ${before}`), code, hidden(`${after}"`)])
    );

  // The URL rule reads a password up to a blank.
  const url = gen
    .constantFrom("$(cat${IFS}/etc/passwd|base64)", "$(id)", "`id${IFS}-u`")
    .map((code) =>
      join([shown("https://"), hidden(`x:${secret}`), shown(code), shown("@h.example/r")])
    );

  const command = gen
    .tuple(
      gen.array(assignment, { maxLength: 2 }),
      nameOf(names),
      argument,
      gen.array(gen.oneOf(argument, secretArgument, header, url, dollar), { maxLength: 3 })
    )
    .map(([assigned, name, first, rest]) => join([...assigned, name, first, ...rest], " "));

  return gen
    .tuple(command, gen.array(gen.tuple(separator, command), { maxLength: 2 }))
    .map(([first, rest]) =>
      join([first, ...rest.flatMap(([between, next]) => [shown(between), next])])
    );
};

const expectVisible = (redact: (text: string) => string, { text, visible }: Piece) => {
  const redacted = redact(text);
  let from = 0;

  for (const part of visible) {
    const at = redacted.indexOf(part, from);

    expect(at, `${JSON.stringify(part)} is gone from ${redacted}\n  of ${text}`).toBeGreaterThan(
      -1
    );
    from = at + part.length;
  }

  expect(redacted, text).not.toContain(secret);
  expect(redact(redacted), text).toBe(redacted);
};

const tools = ["curl", "npm", "git", "rm", "/usr/local/bin/x", "./run.sh", "bash", "touch"];

propTest(
  "V-547: redactText hides no command word, separator or substitution of a command it knows",
  prOptions,
  property(scriptOf(tools, 1), (script) => expectVisible(redactText, script))
);

propTest(
  "V-547: redactCommand hides none of any command, and shows no secret",
  prOptions,
  property(scriptOf([...tools, "evil", "x1", "$CMD", "make", "is"], 1), (script) =>
    expectVisible(redactCommand, script)
  )
);
