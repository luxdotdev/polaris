import { expect, test } from "bun:test";
import { AttemptId, ConstellationId, SessionId, WorkspaceId } from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import { DESKTOP_TOOLS } from "../../harness/desktop/catalog.ts";
import { requestInputSchema } from "../../harness/desktop/request.ts";
import { simulatorTools } from "../../harness/simulator/tools.ts";
import { McpBinding } from "../binding.ts";
import { attachInspectionTools } from "../inspection/catalog.ts";
import { fakeCommands, leadBinding, workerBinding } from "../testing.ts";
import { availableConstellationTools } from "./index.ts";
import { jsonSchema } from "./shared.ts";

type Json = typeof Schema.Json.Type;

const NON_FINITE = ["Infinity", "-Infinity", "NaN"];

const decodeEnum = Schema.decodeUnknownOption(Schema.Struct({ enum: Schema.Array(Schema.Json) }));

const decodeAnyOf = Schema.decodeUnknownOption(Schema.Struct({ anyOf: Schema.Array(Schema.Json) }));

const decodeChildren = Schema.decodeUnknownOption(
  Schema.Union([Schema.Array(Schema.Json), Schema.Record(Schema.String, Schema.Json)])
);

const isNonFiniteEnum = (node: Json) =>
  Option.match(decodeEnum(node), {
    onNone: () => false,
    onSome: (found) => NON_FINITE.every((value) => found.enum.includes(value)),
  });

/** JSON pointers to each anyOf that offers a number or the strings Infinity, -Infinity and NaN. */
const nonFiniteUnions = (node: Json, path = ""): ReadonlyArray<string> => {
  const own = Option.exists(decodeAnyOf(node), ({ anyOf }) => anyOf.some(isNonFiniteEnum))
    ? [path]
    : [];

  const children = Option.match(decodeChildren(node), {
    onNone: () => [],
    onSome: (found) => Object.entries(found),
  });

  return [...own, ...children.flatMap(([key, child]) => nonFiniteUnions(child, `${path}/${key}`))];
};

const bindings = [
  leadBinding,
  workerBinding,
  McpBinding.cases.Plain.make({
    sessionId: SessionId.make("plain-1"),
    constellationId: ConstellationId.make("c2"),
    workspaceId: WorkspaceId.make("w1"),
  }),
  McpBinding.cases.Inspector.make({
    sessionId: SessionId.make("inspector-1"),
    constellationId: ConstellationId.make("c1"),
    attemptId: AttemptId.make("attempt-1"),
    inspectionId: "c1:1:inspection",
  }),
];

const polarisSchemas = async () => {
  const { commands } = fakeCommands();
  attachInspectionTools(commands, {
    enabled: Effect.succeed(true),
    logs: () => Effect.succeed(""),
    snapshot: () => Effect.die("unused"),
    held: () => Effect.succeed(null),
  });

  const catalogs = await Promise.all(
    bindings.map((binding) => availableConstellationTools(binding, commands))
  );

  return catalogs
    .flat()
    .flatMap((tool) => [
      [`polaris/${tool.name}`, tool.inputSchema] as const,
      ...(tool.sdkInputSchema === undefined
        ? []
        : [[`polaris/${tool.name} (sdk)`, tool.sdkInputSchema] as const]),
    ]);
};

test("no MCP tool input schema offers Infinity or NaN as strings", async () => {
  const schemas = [
    ...(await polarisSchemas()),
    ...DESKTOP_TOOLS.map(
      (tool) => [`polaris_desktop/${tool.name}`, jsonSchema(tool.input)] as const
    ),
    ["polaris_desktop/request_computer_use", requestInputSchema] as const,
    ...simulatorTools.map((tool) => [`polaris_simulator/${tool.name}`, tool.inputSchema] as const),
  ];

  const names = new Set(schemas.map(([name]) => name.slice(0, name.indexOf("/"))));
  expect([...names].toSorted((a, b) => a.localeCompare(b))).toEqual([
    "polaris",
    "polaris_desktop",
    "polaris_simulator",
  ]);

  const offenders = schemas.flatMap(([name, schema]) =>
    nonFiniteUnions(Schema.decodeUnknownSync(Schema.Json)(schema)).map((path) => `${name}${path}`)
  );

  expect([...new Set(offenders)]).toEqual([]);
});
