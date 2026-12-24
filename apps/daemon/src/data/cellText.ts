/** Credential shapes in a cell's or parameter's text, hidden the same way on the read and write paths. */
import { scrubCredentials } from "@polaris/protocol";
import { redactText } from "@polaris/client/redact";
import type { Redacted } from "effect";
import { credentialName } from "../secrets/credentialNames.ts";

const MASK = "[redacted]";

const QUOTED_OR_BARE = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^\s,;)}\]]+`;

/** `key => value` with spaces around the arrow: PHP `var_export`, Ruby hashes, Elixir maps. */
const ARROW = new RegExp(String.raw`(["':]?)([\w.-]{1,128})\1(\s*=>\s*)(${QUOTED_OR_BARE})`, "g");

/** An arrow whose `>` an earlier scrub took for the value: `"api_key" =[redacted] "…"`. */
const SCRUBBED_ARROW = new RegExp(String.raw`(\s=\[redacted\])\s+(?:${QUOTED_OR_BARE})`, "g");

/** A PHP-serialized pair: `s:8:"password";s:14:"…";`. */
const SERIALIZED = /(s:\d{1,6}:"([^"\n]{1,128})";s:)\d{1,9}:"[^"\n]*";/g;

/**
 * A netrc `password` token, after `machine` or at the start of a line. The start of a line takes
 * blanks but no line break: two runs over the same blanks took quadratic time (V-524).
 */
const NETRC =
  /((?:\bmachine\s+\S+(?:\s+(?:login|account)\s+\S+)*\s*|^[^\S\n\r\u2028\u2029]*)(?:password|passwd)[ \t]+)\S+/gm;

/** A Dockerfile `ENV NAME value` line. */
const DOCKER_ENV = /^([ \t]*ENV[ \t]+([A-Za-z_]\w{0,127})[ \t]+)(?!=)\S.*$/gm;

/** Credential shapes the shared scrub doesn't read: spaced `=>`, PHP-serialized, netrc, `ENV`. */
const scrubAssignedCredentials = (text: string) =>
  text
    .replace(ARROW, (whole, quote: string, key: string, arrow: string) =>
      credentialName(key) ? `${quote}${key}${quote}${arrow}${MASK}` : whole
    )
    .replace(SCRUBBED_ARROW, "$1")
    .replace(SERIALIZED, (whole, head: string, key: string) =>
      credentialName(key) ? `${head}${MASK.length}:"${MASK}";` : whole
    )
    .replace(NETRC, `$1${MASK}`)
    .replace(DOCKER_ENV, (whole, head: string, key: string) =>
      credentialName(key) ? `${head}${MASK}` : whole
    );

/**
 * `text` without known credentials and the shared shapes: `DB_PASSWORD=`, `"apiKey":`, Authorization
 * and Cookie lines, PEM keys, `--password x`, `IDENTIFIED BY`.
 */
export const scrubCellText = (
  text: string,
  known: ReadonlyArray<Redacted.Redacted<string>>
): string => redactText(scrubCredentials(scrubAssignedCredentials(text), known));
