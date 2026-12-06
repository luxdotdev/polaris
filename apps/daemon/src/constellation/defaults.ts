import { readGroup, writeGroup } from "../settings/index.ts";
import { join } from "node:path";
import { ConstellationCommand, ConstellationSettings } from "@polaris/protocol";
import { Context, Effect, Predicate, Schema } from "effect";
import { polarisHome } from "../paths.ts";
import { finding, refusal } from "./decision.ts";

/** Hosts persist the user's defaults; the Desktop App broadcasts changes to connected Hosts. */
export class ConstellationDefaultsPath extends Context.Reference<string>(
  "polaris/daemon/constellation/DefaultsPath",
  { defaultValue: () => join(polarisHome(), "constellation-settings.json") }
) {}

export const getDefaults = Effect.gen(function* () {
  const path = yield* ConstellationDefaultsPath;

  return readGroup(path, "constellation");
});

/** Experimental (ADR 0124): whether a constellation starting now gets a navigator; absent is off. */
export const navigatorOnStart = Effect.map(getDefaults, (settings) => settings.navigator === true);

/** A start's settings over the Host's defaults, so `{ navigator: false }` keeps the rest of them. */
export const withStartDefaults = (
  command: ConstellationCommand
): Effect.Effect<ConstellationCommand> => {
  if (!Predicate.isTagged(command, "Plan")) return Effect.succeed(command);
  const { start } = command;

  if (start?.settings === undefined) return Effect.succeed(command);
  const given = start.settings;

  return Effect.map(getDefaults, (defaults) =>
    ConstellationCommand.cases.Plan.make({
      ...command,
      start: {
        ...start,
        settings: Schema.decodeSync(ConstellationSettings)({
          ...Schema.encodeSync(ConstellationSettings)(defaults),
          ...Schema.encodeSync(ConstellationSettings)(given),
        }),
      },
    })
  );
};

export const setDefaults = Effect.fn("Constellations.setDefaults")(function* (
  settings: ConstellationSettings
) {
  const path = yield* ConstellationDefaultsPath;
  yield* Effect.try({
    try: () => writeGroup(path, "constellation", settings),
    catch: () =>
      refusal(undefined, [
        finding(
          "E-DEFAULTS",
          "Could not save Constellation defaults",
          "Retry the settings change."
        ),
      ]),
  });

  return { settings };
});
