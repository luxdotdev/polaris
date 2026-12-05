/**
 * The composer's way into a Constellation (ENG-1138): `/constellation` in the `/` menu, which
 * the Turn sends expanded into a request to plan the work as one.
 */
import type { CommandOption } from "./commands.ts";

export const CONSTELLATION_COMMAND = "constellation";

/** What the agent reads: plan it with the Polaris `plan` tool, after the user's words. */
export const PLAN_TEMPLATE =
  "Plan this as a Polaris constellation: map the work into tasks with their dependencies, " +
  "then start it with the plan tool so workers can take the tasks in parallel.\n\n$ARGUMENTS";

export const constellationOption: CommandOption = {
  name: CONSTELLATION_COMMAND,
  sigil: "/",
  description: "Plan this work as a constellation",
  argumentHint: "<what to build>",
  kind: "command",
  source: "built-in",
  plugin: null,
  run: "text",
  action: null,
  template: PLAN_TEMPLATE,
};

/**
 * The menu with `/constellation` added where the Host runs Constellations, unless the
 * Harness already lists a command of that name.
 */
export const withConstellationEntry = (
  options: ReadonlyArray<CommandOption>,
  available: boolean
): ReadonlyArray<CommandOption> =>
  !available || options.some((o) => o.sigil === "/" && o.name === CONSTELLATION_COMMAND)
    ? options
    : [...options, constellationOption];

/** A draft that starts the plan: the command's chip, then what was already typed. */
export const planDraft = (draft: string): string => {
  const rest = draft.trim();

  return rest === "" ? `/${CONSTELLATION_COMMAND} ` : `/${CONSTELLATION_COMMAND} ${rest}`;
};
