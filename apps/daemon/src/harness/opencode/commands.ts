/**
 * OpenCode's commands and Skills in a directory, from `GET /api/command` and `GET /api/skill`.
 * A Turn that starts with a command's name runs through `POST /api/session/{id}/command`,
 * which expands its template the way the TUI does; one that names a Skill is a prompt with
 * that Skill attached. Of the TUI's own commands only `/compact` is offered (`OpenCodeSession.ts`).
 */
import { SlashCommand, type SlashCommandKind } from "@polaris/protocol";
import { Effect } from "effect";
import type { HarnessError } from "../HarnessDriver.ts";
import { inLocation, type OpenCodeClient } from "./Client.ts";
import * as P from "./protocol.ts";

const decodeCommands = P.dataDecoder(P.Commands);

const decodeSkills = P.dataDecoder(P.Skills);

/** What a directory offers: its commands by name, its Skills by id (their names are titles). */
export interface Listed {
  readonly commands: ReadonlyArray<typeof P.Command.Type>;
  readonly skills: ReadonlyArray<typeof P.Skill.Type>;
}

const slash = (name: string, description: string | undefined, kind: SlashCommandKind) =>
  new SlashCommand({
    name,
    sigil: "/",
    description: description ?? "",
    argumentHint: null,
    kind,
    source: "user",
    plugin: null,
    run: "text",
    action: null,
    template: null,
  });

/** What the directory's OpenCode instance lists; nothing for an answer of another shape. */
export const readCommands = (
  client: OpenCodeClient,
  cwd: string
): Effect.Effect<Listed, HarnessError> =>
  Effect.all({
    commands: Effect.map(
      client.get(inLocation("/api/command", cwd)),
      (payload) => decodeCommands(payload) ?? []
    ),
    skills: Effect.map(
      client.get(inLocation("/api/skill", cwd)),
      (payload) => decodeSkills(payload) ?? []
    ),
  });

/** OpenCode's TUI command Polaris runs itself. */
export const COMPACT_COMMAND = new SlashCommand({
  name: "compact",
  sigil: "/",
  description: "Summarize the conversation to free up context",
  argumentHint: null,
  kind: "command",
  source: "built-in",
  plugin: null,
  run: "harness",
  action: null,
  template: null,
});

const byName = (a: SlashCommand, b: SlashCommand) => a.name.localeCompare(b.name);

/** `/compact`, then the Skills, then the commands; a command hides a Skill of its name. */
export const toSlashCommands = (listed: Listed): ReadonlyArray<SlashCommand> => {
  const commands = listed.commands.filter((c) => c.name !== COMPACT_COMMAND.name);
  const taken = new Set([COMPACT_COMMAND.name, ...commands.map((c) => c.name)]);

  return [
    COMPACT_COMMAND,
    ...listed.skills
      .filter((s) => !taken.has(s.id))
      .map((s) => slash(s.id, s.description, "skill"))
      .sort(byName),
    ...commands.map((c) => slash(c.name, c.description, "command")).sort(byName),
  ];
};

export const listOpenCodeCommands = (
  client: OpenCodeClient,
  cwd: string
): Effect.Effect<ReadonlyArray<SlashCommand>, HarnessError> =>
  Effect.map(readCommands(client, cwd), toSlashCommands);

const SLASH = /^\/(\S+)(?:\s+([\s\S]*))?$/;

/** What a prompt that names a command or a Skill runs, with the text after the name. */
export type SlashCall =
  | { readonly type: "command"; readonly name: string; readonly text: string }
  | { readonly type: "skill"; readonly id: string; readonly text: string };

/** A prompt that names one of the directory's commands or Skills (`/name args`); a command wins. */
export const slashCommandOf = (prompt: string, listed: Listed): SlashCall | null => {
  const match = SLASH.exec(prompt.trim());
  const name = match?.[1];

  if (name === undefined) return null;
  const text = match?.[2]?.trim() ?? "";

  if (listed.commands.some((c) => c.name === name)) return { type: "command", name, text };
  const skill = listed.skills.find((s) => s.id === name);

  return skill === undefined ? null : { type: "skill", id: skill.id, text };
};
