/**
 * A command row's line (11-7): how the command stands, from its item alone, so the mark, the
 * label, the fold and Run in background all read one answer. An exit code means it ended.
 */
import { Data } from "effect";
import type { ItemView } from "../model/items.ts";

type CommandView = Extract<ItemView, { kind: "command" }>;

export type CommandLineInput = Pick<CommandView, "live" | "status" | "exitCode" | "inBackground">;

export type CommandLine = Data.TaggedEnum<{
  Running: Record<never, never>;
  /** It moved to the background and keeps running there. */
  InBackground: Record<never, never>;
  Succeeded: { readonly exitCode: number | null };
  Failed: { readonly exitCode: number | null };
  /** The user or a rule declined it: neutral, since nothing went wrong. */
  Declined: Record<never, never>;
}>;

export const CommandLine = Data.taggedEnum<CommandLine>();

export const commandLineOf = ({
  live,
  status,
  exitCode,
  inBackground,
}: CommandLineInput): CommandLine => {
  if (status === "declined") return CommandLine.Declined();

  if (status === "failed" || (exitCode !== null && exitCode !== 0))
    return CommandLine.Failed({ exitCode });

  if (exitCode === null && (live || status === "running")) return CommandLine.Running();

  if (inBackground === true && exitCode === null) return CommandLine.InBackground();

  return CommandLine.Succeeded({ exitCode });
};

const exited = (exitCode: number | null, otherwise: string) =>
  exitCode === null ? otherwise : `exit ${exitCode}`;

/** The label beside the mark, and in the hover card. */
export const commandLabel = (line: CommandLine): string =>
  CommandLine.$match(line, {
    Running: () => "running",
    InBackground: () => "in the background",
    Succeeded: ({ exitCode }) => exited(exitCode, "completed"),
    Failed: ({ exitCode }) => exited(exitCode, "failed"),
    Declined: () => "declined",
  });
