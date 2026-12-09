/**
 * Antigravity CLI's to-do tool, `update_steps`: its input is the whole list each time
 * (`{ steps: [{ title, status }] }`), so a call becomes the Turn's plan as an ACP `plan` update does.
 */
import { Effect, Option, Schema } from "effect";
import type * as P from "./protocol.ts";

/** The tool's name as agy announces it. */
export const UPDATE_STEPS = "update_steps";

const STATUS = {
  pending: "pending",
  in_progress: "in_progress",
  done: "completed",
  completed: "completed",
} as const;

const Step = Schema.Struct({
  title: Schema.String.check(Schema.isPattern(/\S/)),
  status: Schema.Literals(["pending", "in_progress", "done", "completed"]),
});

/** A step that doesn't decode (a status agy may add) is left out rather than failing the list. */
const Steps = Schema.Array(
  Schema.NullOr(Step).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(null))))
);

const decodeInput = Schema.decodeUnknownOption(Schema.Struct({ steps: Steps }));

/** Whether a tool call is agy's to-do tool. */
export const isStepsCall = (fields: P.ToolCallFields): boolean =>
  (fields.name ?? fields.title) === UPDATE_STEPS;

/** The plan an `update_steps` call sets; none while its input is missing or unreadable. */
export const stepEntries = (fields: P.ToolCallFields): Option.Option<ReadonlyArray<P.PlanEntry>> =>
  Option.map(decodeInput(fields.rawInput), ({ steps }) =>
    steps.flatMap((step) =>
      step === null ? [] : [{ content: step.title.trim(), status: STATUS[step.status] }]
    )
  );
