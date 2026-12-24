/** What a command Approval says beyond its command: each field of the request that changes what runs (V-561). */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { CommandNote } from "@polaris/protocol";
import { Predicate, Schema } from "effect";

/** A request's fields, or one of their values, as the Harness sent them. */
const CommandInput = Schema.Unknown;

export type CommandInput = typeof CommandInput.Type;

/** One field's note; null when its value changes nothing about what runs. */
type NoteOf = (value: CommandInput) => string | null;

/** The fields a Harness's request may hold. Any other one is noted as not shown. */
export type CommandFields = ReadonlyMap<string, NoteOf>;

export const harmless: NoteOf = () => null;

/** A switch that is off unless true. */
export const flag =
  (note: string): NoteOf =>
  (value) => {
    if (value === false) return null;

    return value === true ? note : CommandNote.notShown;
  };

/** A field whose one value is the ordinary case. */
export const only =
  (expected: string): NoteOf =>
  (value) =>
    value === expected ? null : CommandNote.notShown;

/** Control and format characters, which could end the note or reorder it. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFFFD]/u;

/** `note` when what it quotes can be read as it is. */
export const quoted = (text: string, note: (text: string) => string) =>
  UNSEEN.test(text) ? CommandNote.notShown : note(text);

/** The session's directory, as given and with its links resolved: a Harness may report either. */
export const sessionDirectories = (cwd: string): ReadonlyArray<string> => {
  try {
    return [cwd, realpathSync(cwd)];
  } catch {
    return [cwd];
  }
};

/** Where the command runs, noted when that isn't the session's own directory. */
export const directory =
  (own: ReadonlyArray<string>): NoteOf =>
  (value) => {
    if (!Predicate.isString(value)) return CommandNote.notShown;
    const [base = ""] = own;

    // Past a link, `..` leaves the link's target, so its text alone doesn't say where it ends.
    const climbs = value.split(/[\\/]/).includes("..");
    const isOwn = !climbs && own.some((dir) => resolve(base, value) === resolve(dir));

    if (value === "" || isOwn) return null;

    return quoted(value, CommandNote.runsIn);
  };

/** The notes for a request's fields, in the order `fields` lists them. */
export const commandNotes = (input: CommandInput, fields: CommandFields): ReadonlyArray<string> => {
  if (!Predicate.isObject(input)) return [CommandNote.notShown];

  const given = new Map(Object.entries(input).filter(([, value]) => value != null));

  const known = [...fields].map(([key, noteOf]) =>
    given.has(key) ? noteOf(given.get(key)) : null
  );

  const unknown = [...given.keys()].some((key) => !fields.has(key)) ? CommandNote.notShown : null;

  return [...new Set([...known, unknown].filter(Predicate.isNotNull))];
};

/**
 * An Approval's detail with its notes first, a blank line before the rest (`commandDetail` reads
 * them back). With a note, `textWhole` is false: a notification shows only the command.
 */
export const notedDetail = (notes: ReadonlyArray<string>, detail: string | null) => ({
  detail:
    notes.length === 0
      ? detail
      : [notes.join("\n"), ...(detail === null ? [] : [detail])].join("\n\n"),
  textWhole: notes.length === 0,
});
