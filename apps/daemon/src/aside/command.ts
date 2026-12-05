/** `/btw` in a session's Slash Commands (ADR 0125): listed only where an Aside can be answered. */
import { ASIDE_SLASH_COMMAND, SlashCommand } from "@polaris/protocol";

export const ASIDE_COMMAND = new SlashCommand({
  name: ASIDE_SLASH_COMMAND,
  sigil: "/",
  description: "Ask an aside without interrupting",
  argumentHint: "<question>",
  kind: "command",
  source: "built-in",
  plugin: null,
  run: "polaris",
  action: "aside",
  template: null,
});

/**
 * `commands` with Polaris's `/btw` when `available`, in place of any the Harness lists under
 * that name: skills stay first, and it sits among the commands by name.
 */
export const withAsideCommand = (
  commands: ReadonlyArray<SlashCommand>,
  available: boolean
): ReadonlyArray<SlashCommand> => {
  const rest = commands.filter(
    (command) => command.sigil !== "/" || command.name !== ASIDE_SLASH_COMMAND
  );

  if (!available) return rest;

  const at = rest.findIndex(
    (command) => command.kind !== "skill" && command.name.localeCompare(ASIDE_SLASH_COMMAND) > 0
  );

  return at === -1
    ? [...rest, ASIDE_COMMAND]
    : [...rest.slice(0, at), ASIDE_COMMAND, ...rest.slice(at)];
};
