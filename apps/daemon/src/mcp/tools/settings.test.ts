import { expect, test } from "bun:test";
import { NotFound, NotGranted, SessionId, SettingsError, SettingValue } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { unavailableSessions, type SessionTools } from "../sessions/index.ts";
import { settingsTool } from "./settings.ts";
import { SETTINGS_TEXT_LIMIT } from "./settingsFormat.ts";

const caller = SessionId.make("settings-agent");

const decodeSetting = Schema.decodeUnknownSync(SettingValue);

const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "string",
  enum: ["off", "simple", "rich"],
  description: "x".repeat(400),
};

const setting = (key: string, value: Schema.Json, overrides: Partial<SettingValue> = {}) =>
  decodeSetting({
    key,
    scope: "host",
    userOnly: false,
    description: `What ${key} controls.`,
    type: schema,
    default: "rich",
    value,
    overridden: value !== "rich",
    ...overrides,
  });

const many = Array.from({ length: 200 }, (_, n) =>
  setting(`group${n}.key`, { nested: "y".repeat(300) })
);

type Access = NonNullable<SessionTools["settings"]>;

const access = (stored: Map<string, SettingValue>, list?: ReadonlyArray<SettingValue>): Access => ({
  list: () =>
    Effect.succeed(
      (list ?? [...stored.values()]).map((entry) => ({ ...entry, scope: "host" as const }))
    ),
  get: (key) => {
    const found = stored.get(key);

    if (key === "client.missing")
      return Effect.fail(new SettingsError({ key: "client", message: "no Client connected" }));

    return found === undefined
      ? Effect.fail(new NotFound({ what: "setting", id: key }))
      : Effect.succeed(found);
  },
  set: (input) => {
    if (input.key === "traces.workspaces")
      return Effect.fail(
        new NotGranted({ what: "settings.set", needed: null, reason: "Only the user can." })
      );

    if (input.key === "sessions.startLimit")
      return Effect.fail(new NotGranted({ what: "settings.set", needed: "settings" }));

    if (input.value === 7)
      return Effect.fail(new SettingsError({ key: input.key, message: "Expected a string" }));
    const next = setting(input.key, input.value);
    stored.set(input.key, next);

    return Effect.succeed(next);
  },
});

const fixture = (initial = "rich") => {
  const stored = new Map([["visuals.level", setting("visuals.level", initial)]]);

  return async (
    input: { readonly [key: string]: Schema.Json },
    list?: ReadonlyArray<SettingValue>
  ) => {
    const tool = settingsTool(caller, { ...unavailableSessions, settings: access(stored, list) });
    const result = await tool.call(input);

    return { isError: result.isError === true, text: result.content.map((c) => c.text).join("\n") };
  };
};

test("settings list answers one line per setting without schemas, capped", async () => {
  const call = fixture();
  const short = await call({ verb: "list" });
  expect(short.text).toBe(
    [
      "1 settings.",
      'visuals.level (host) = "rich" — What visuals.level controls.',
      'Next: Describe one with settings {verb: "describe", key}.',
    ].join("\n")
  );

  const long = await call({ verb: "list" }, many);
  expect(long.text.length).toBeLessThanOrEqual(SETTINGS_TEXT_LIMIT);
  expect(long.text).not.toContain("json-schema.org");
  expect(long.text).toMatch(/\n\d+ settings not shown; pass scope to list fewer\.\n/);
});

test("settings describe gives the type and default without the value; get gives the value", async () => {
  const call = fixture("off");
  const described = await call({ verb: "describe", key: "visuals.level" });
  expect(described.text).toContain('Default: "rich"');
  expect(described.text).toContain('"enum":["off","simple","rich"]');
  expect(described.text).not.toContain('"off" (');
  expect(described.text).not.toMatch(/= "off"/);

  const read = await call({ verb: "get", key: "visuals.level" });
  expect(read.text.split("\n")[0]).toBe('visuals.level (host) = "off"');
});

test("settings set answers the new value and the one it replaced", async () => {
  const call = fixture();
  const changed = await call({ verb: "set", key: "visuals.level", value: "simple" });
  expect(changed).toEqual({ isError: false, text: 'visuals.level is now "simple" (was "rich").' });
  const read = await call({ verb: "get", key: "visuals.level" });
  expect(read.text).toStartWith('visuals.level (host) = "simple"');
});

test("settings refusals carry a code and the call that fixes them", async () => {
  const call = fixture();

  const cases = [
    [
      { verb: "set", key: "sessions.startLimit", value: 9 },
      "E-NOT-GRANTED",
      "Fix: Ask the user to approve the change-settings Grant, then call again.",
    ],
    [
      { verb: "set", key: "traces.workspaces", value: {} },
      "E-NOT-GRANTED",
      "Fix: Ask the user to change it in the Desktop App's Settings.",
    ],
    [
      { verb: "set", key: "visuals.level", value: 7 },
      "E-SETTINGS",
      'Fix: Call settings {verb: "describe", key: "visuals.level"} for its type and values.',
    ],
    [
      { verb: "get", key: "nope" },
      "E-NOT-FOUND",
      'Fix: Call settings {verb: "list"} for the keys.',
    ],
    [
      { verb: "get", key: "client.missing", scope: "client" },
      "E-SETTINGS",
      "Fix: Open the Desktop App, or pass scope host.",
    ],
  ] as const;

  for (const [input, code, fix] of cases) {
    const refused = await call(input);
    expect(refused.isError).toBe(true);
    expect(refused.text).toStartWith(`${code}: `);
    expect(refused.text).toContain(fix);
  }
});
