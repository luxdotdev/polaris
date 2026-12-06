/** The `settings` tool's text: one line per setting, a describe without the value, a set's change. */
import type { SettingDescription, SettingValue } from "@polaris/protocol";
import type { Schema } from "effect";

/** The Polaris MCP's text cap (mcp-design: budget the context). */
export const SETTINGS_TEXT_LIMIT = 16_000;

const VALUE_LIMIT = 80;

const DESCRIPTION_LIMIT = 160;

const TYPE_LIMIT = 4_000;

const clip = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

const json = (value: Schema.Json) => JSON.stringify(value) ?? "null";

const scopeOf = (setting: { readonly scope?: "host" | "client" }) => setting.scope ?? "host";

const DESCRIBE_NEXT = 'Next: Describe one with settings {verb: "describe", key}.';

/** `key (scope) = value — description`, without schemas, capped with what was cut. */
export const settingsList = (values: ReadonlyArray<SettingValue>) => {
  const lines: Array<string> = [];
  let used = 0;

  for (const setting of values) {
    const line = `${setting.key} (${scopeOf(setting)}${setting.userOnly === true ? ", user only" : ""}) = ${clip(
      json(setting.value),
      VALUE_LIMIT
    )} — ${clip(setting.description, DESCRIPTION_LIMIT)}`;

    if (used + line.length + 1 > SETTINGS_TEXT_LIMIT - 200) break;
    lines.push(line);
    used += line.length + 1;
  }

  const cut = values.length - lines.length;

  return [
    `${values.length} settings.`,
    ...lines,
    ...(cut > 0 ? [`${cut} settings not shown; pass scope to list fewer.`] : []),
    DESCRIBE_NEXT,
  ];
};

/** A setting's description, type and default, without its value. */
export const settingDescription = (setting: SettingDescription) => [
  `${setting.key} (${scopeOf(setting)})${setting.userOnly === true ? ": only the user can change it" : ""}`,
  setting.description,
  `Type (JSON Schema): ${clip(json(setting.type), TYPE_LIMIT)}`,
  `Default: ${json(setting.default)}`,
  `Next: Read its value with settings {verb: "get", key: "${setting.key}"}.`,
];

export const settingRead = (setting: SettingValue) => [
  `${setting.key} (${scopeOf(setting)}) = ${clip(json(setting.value), TYPE_LIMIT)}${
    setting.overridden ? "" : " (the default)"
  }`,
  setting.description,
  `Next: Change it with settings {verb: "set", key: "${setting.key}", value}.`,
];

export const settingChanged = (setting: SettingValue, before: SettingValue | undefined) => [
  `${setting.key} is now ${clip(json(setting.value), TYPE_LIMIT)}${
    before === undefined ? "" : ` (was ${clip(json(before.value), VALUE_LIMIT)})`
  }.`,
];
