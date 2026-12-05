/** Schema validation and tool discovery use the same annotated command catalogue. */
import {
  compactCommandTool,
  type AnnotatedCommand,
  type ConstellationRejected,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { redactedKind, inputDecodeOptions } from "../inputIssues.ts";
import { inputRejection, rejection, type BoundTool, type McpToolResult } from "./shared.ts";
import { sessionTool } from "./session.ts";

export const commandTool = (
  name: string,
  description: string,
  catalog: ReadonlyArray<AnnotatedCommand>,
  run: (
    command: AnnotatedCommand,
    payload: Schema.Json
  ) => Effect.Effect<McpToolResult, ConstellationRejected>
): BoundTool => ({
  ...compactCommandTool(name, description, catalog),
  call: sessionTool(name, description, Schema.Record(Schema.String, Schema.Json), (input) =>
    Effect.gen(function* () {
      const command = catalog.find((command) => command.name.split(".")[1] === input.verb);

      if (command === undefined) {
        const verbs = catalog.map((entry) => JSON.stringify(entry.name.split(".")[1])).join(", ");

        return yield* rejection(
          "E-INPUT",
          `Invalid input for ${name}: verb got ${redactedKind(input.verb, ["verb"])}; expected one of ${verbs}.`,
          `Set verb to one of ${verbs}.`
        );
      }

      const { verb: _verb, ...values } = input;

      const decoded = yield* Schema.decodeUnknownEffect(command.payloadSchema)(
        Object.assign({}, command.defaults, values),
        inputDecodeOptions
      ).pipe(Effect.mapError((error) => inputRejection(name, error, values)));

      const payload = yield* Schema.decodeUnknownEffect(Schema.Json)(decoded).pipe(
        Effect.mapError((error) => inputRejection(name, error, values))
      );

      return yield* run(command, payload);
    })
  ).call,
});
