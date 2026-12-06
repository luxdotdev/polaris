/** Compact Settings commands use the same catalogue and payload schemas as the CLI. */
import {
  commands,
  SettingsListInput,
  SettingsQueryInput,
  SettingsChangeInput,
  type SessionId,
  type NotFound,
  type SettingsError,
  type NotGranted,
} from "@polaris/protocol";
import { Effect, Match, Option, Schema } from "effect";
import type { settingsAccessAt } from "../../settings/rpc.ts";
import type { SessionTools } from "../sessions/index.ts";
import { rejection } from "./shared.ts";
import { text } from "./session.ts";
import { commandTool } from "./commands.ts";
import { settingChanged, settingDescription, settingRead, settingsList } from "./settingsFormat.ts";

export type SettingsTools = Effect.Success<ReturnType<typeof settingsAccessAt>>;

const catalog = commands.filter((command) => command.name.startsWith("settings."));

const description =
  "List, describe, read or change Host and Client settings. list answers one line per setting (key, scope, value, description); describe gives one's type and default. Changes require a change settings Grant Approval. Only the user can change userOnly settings. Client changes need a connected Desktop App and offer Undo.";

type Failure = NotFound | SettingsError | NotGranted;

/** A refused settings call as a coded finding whose fix is the next call to make. */
const refusal = (error: Failure) =>
  Match.value(error).pipe(
    Match.tag("NotGranted", (refused) =>
      rejection(
        "E-NOT-GRANTED",
        refused.message,
        refused.reason === undefined
          ? "Ask the user to approve the change-settings Grant, then call again."
          : "Ask the user to change it in the Desktop App's Settings."
      )
    ),
    Match.tag("NotFound", ({ what, id }) =>
      rejection("E-NOT-FOUND", `No ${what} "${id}"`, 'Call settings {verb: "list"} for the keys.')
    ),
    Match.tag("SettingsError", ({ key, message }) =>
      key === "client"
        ? rejection(
            "E-SETTINGS",
            `Client settings are unavailable: ${message}`,
            "Open the Desktop App, or pass scope host."
          )
        : rejection(
            "E-SETTINGS",
            `${key}: ${message}`,
            `Call settings {verb: "describe", key: "${key}"} for its type and values.`
          )
    ),
    Match.exhaustive
  );

export const settingsTool = (caller: SessionId, sessions: SessionTools) =>
  commandTool("settings", description, catalog, (command, payload) =>
    Effect.gen(function* () {
      const access = sessions.settings;

      if (access === undefined)
        return yield* rejection(
          "E-UNAVAILABLE",
          "Settings are unavailable",
          "Use the Desktop App."
        );
      const refuse = Effect.mapError(refusal);

      if (command.name === "settings.list") {
        const input = Schema.decodeUnknownSync(SettingsListInput)(payload);

        return text(settingsList(yield* refuse(access.list(input.scope, caller))));
      }

      if (command.name === "settings.set") {
        const input = Schema.decodeUnknownSync(SettingsChangeInput)(payload);
        const before = yield* Effect.option(access.get(input.key, input.scope, caller));

        const after = yield* refuse(
          access.set(input, { kind: "agentSession", sessionId: caller }, false)
        );

        return text(settingChanged(after, Option.getOrUndefined(before)));
      }

      const input = Schema.decodeUnknownSync(SettingsQueryInput)(payload);
      const value = yield* refuse(access.get(input.key, input.scope, caller));

      if (command.name === "settings.get") return text(settingRead(value));
      const { value: _value, overridden: _overridden, ...described } = value;

      return text(settingDescription(described));
    })
  );
