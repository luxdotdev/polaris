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

const decodeBranch = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
    enum: Schema.optionalKey(Schema.Array(Schema.Json)),
    const: Schema.optionalKey(Schema.Json),
  })
);

const decodeUnion = Schema.decodeUnknownOption(
  Schema.Struct({
    anyOf: Schema.optionalKey(Schema.Array(Schema.Json)),
    oneOf: Schema.optionalKey(Schema.Array(Schema.Json)),
  })
);

const decodeChildren = Schema.decodeUnknownOption(
  Schema.Union([Schema.Array(Schema.Json), Schema.Record(Schema.String, Schema.Json)])
);

const numeric = (node: Json) =>
  Option.exists(decodeBranch(node), ({ type }) =>
    [type].flat().some((type) => type === "number" || type === "integer")
  );

const offersNonFinite = (node: Json) =>
  Option.exists(decodeBranch(node), (branch) =>
    NON_FINITE.some((value) => branch.const === value || branch.enum?.includes(value) === true)
  );

const numericUnion = (branches: ReadonlyArray<Json> | undefined) =>
  branches?.some(numeric) === true && branches.some(offersNonFinite);

/** JSON pointers to numeric unions that also offer a non-finite string. */
const nonFiniteUnions = (node: Json, path = ""): ReadonlyArray<string> => {
  const own = Option.exists(
    decodeUnion(node),
    ({ anyOf, oneOf }) => numericUnion(anyOf) || numericUnion(oneOf)
  )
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
  McpBinding.cases.Navigator.make({
    sessionId: SessionId.make("navigator-1"),
    constellationId: ConstellationId.make("c1"),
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

  return catalogs.flatMap((tools, index) => {
    const role = bindings[index]!._tag;
    expect(tools.length, `${role} catalog`).toBeGreaterThan(0);

    if (role === "Navigator") expect(tools.map((tool) => tool.name)).toContain("message_lead");

    return tools.flatMap((tool) => [
      [`polaris/${role}/${tool.name}`, tool.inputSchema] as const,
      ...(tool.sdkInputSchema === undefined
        ? []
        : [[`polaris/${role}/${tool.name} (sdk)`, tool.sdkInputSchema] as const]),
    ]);
  });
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
