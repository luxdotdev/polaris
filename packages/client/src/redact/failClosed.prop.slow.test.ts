import { expect, test } from "bun:test";
import { gen, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText } from "./index.ts";

// ENG-1516: past ~180 KiB of one repeated unit, JSC's regex engine gave up, `exec` answered "no
// match", and everything after that point came back as written.
const TIMEOUT_MS = 600_000;

// No limit per case or in all: a busy CI runner takes seconds over 2 MiB. linearGuard.slow.test.ts
// guards speed.
registerProfile("unhurried", { slowCaseMs: null, totalGenerationTimeoutMs: null });

const prOptions =
  process.env.PBT_PROFILE === "nightly"
    ? { timeout: TIMEOUT_MS }
    : { profile: "unhurried", seed: 0x2eda_0516n, maxRuns: 60, timeout: TIMEOUT_MS };

const SECRET = "hunter2secret";

const MAX_SIZE = 2 * 1024 * 1024;

/** Units whose repeats are scanned quickly: a run reaches 2 MiB. */
const quickUnits = [
  ..."a. -_0A\\/?#@%&;,=:$'\"`([{<>\t\n".split(""),
  "a.",
  "a-",
  "eyJ.",
  "a(",
  "a.b(",
  '\\"',
  "\\n",
  "\\u",
  "\\u0070",
  "\\u0026",
  "é",
  "a\n",
  "-u",
  "<a ",
  "<a b",
  "://",
  "&quot;",
  "&#",
  "sk-",
  "net use ",
  "config set ",
  "machine a ",
  "Bearer ",
  "password ",
  "Secret Access ",
] as const;

/** Units that are linear but heavy per character (V-255 lists them): a run stays under 256 KiB. */
const heavyUnits = ["a:", "x=1 ", "name=", "<pw></a", "%3D", "--a ", "a://b", "//a:"] as const;

const tails = [
  ` password=${SECRET}`,
  `\npassword: ${SECRET}`,
  ` {"token":"${SECRET}"}`,
  `\nAuthorization: Bearer ${SECRET}9`,
  ` https://h.example/?token=${SECRET}`,
  `\n<password>${SECRET}</password>`,
  ` --password ${SECRET}`,
] as const;

const run = gen.oneOf(
  gen.tuple(gen.constantFrom(...quickUnits), gen.int(0, MAX_SIZE, MAX_SIZE)),
  gen.tuple(gen.constantFrom(...heavyUnits), gen.int(0, MAX_SIZE / 8, MAX_SIZE / 8))
);

const fill = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length));

const expectMasked = (unit: string, size: number, tail: string) => {
  const redacted = redactText(`${fill(unit, size)}${tail}`);

  expect(redacted.includes(SECRET), `${size} chars of ${JSON.stringify(unit)}`).toBe(false);
};

propTest(
  "no length of repeated text lets a secret after it through",
  prOptions,
  property(run, gen.constantFrom(...tails), ([unit, size], tail) => expectMasked(unit, size, tail))
    .example([["a", 1536 * 1024], tails[0]])
    .example([["a.", 1536 * 1024], tails[0]])
    .example([["a-", 1536 * 1024], tails[1]])
    .example([["eyJ.", 1536 * 1024], tails[2]])
    .example([["\\u0070", 1536 * 1024], tails[0]])
    .example([["a", 184_319], tails[3]])
);

// A long query is one URL: its pairs used to be split by a repeated group that overflowed.
propTest(
  "no length of a URL query lets a credential pair after it through",
  prOptions,
  property(
    gen.constantFrom("b", "b.", "b%20", "?", "b=", "b,"),
    gen.int(0, MAX_SIZE, MAX_SIZE),
    gen.constantFrom("&", ";", "\\u0026"),
    (unit, size, separator) => {
      const url = `https://h.example/p?a=${fill(unit, size)}${separator}password=${SECRET}`;

      expect(redactText(url).includes(SECRET), `${size} chars of ${unit}`).toBe(false);
    }
  ).example(["b", 1536 * 1024, "&"])
);

test("a long run before a credential stays as written", () => {
  const run = "a".repeat(MAX_SIZE);

  expect(redactText(`${run} password=${SECRET}`)).toBe(`${run} password=[redacted]`);
});
