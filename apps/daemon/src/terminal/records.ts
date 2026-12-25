import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ShellIntegrationNonce, TerminalId } from "@polaris/protocol";
import { Option, Schema } from "effect";

/** A terminal as recorded on disk (`terminals.json`), so the next Daemon knows it ended. */
const TerminalRecord = Schema.Struct({
  id: TerminalId,
  cwd: Schema.String,
  argv: Schema.Array(Schema.String),
  pid: Schema.Int,
});

/** A terminal handed across an execve upgrade (`terminals-handoff.json`). */
const HandedTerminal = Schema.Struct({
  ...TerminalRecord.fields,
  shellIntegrationNonce: Schema.optionalKey(ShellIntegrationNonce),
  /** Any shell's nonce file; an earlier Daemon, where only fish had one, wrote this key. */
  fishNonceFile: Schema.optionalKey(Schema.String),
  environment: Schema.optionalKey(Schema.Literals(["user", "repository"])),
  cols: Schema.Int,
  rows: Schema.Int,
  slave: Schema.NullOr(Schema.String),
  exit: Schema.NullOr(Schema.Struct({ code: Schema.NullOr(Schema.Int) })),
  endedBy: Schema.NullOr(Schema.Literals(["exit", "daemon-restart"])),
  /** Base64 of the scrollback. */
  scrollback: Schema.String,
});

export const decodeRecords = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(TerminalRecord))
);

export const decodeHanded = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(HandedTerminal))
);

export type TerminalRecord = typeof TerminalRecord.Type;

export type HandedTerminal = typeof HandedTerminal.Type;

export const readJson = <A>(path: string, decode: (raw: string) => Option.Option<A>): A | null => {
  try {
    return Option.getOrNull(decode(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
};

/** Handed terminals are records too, so both files go through here. */
export const writeJsonAtomic = (path: string, value: ReadonlyArray<TerminalRecord>) => {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  renameSync(temporary, path);
};
