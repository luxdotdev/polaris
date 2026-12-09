/**
 * OpenCode's to-do tool, `todowrite`: each call carries the whole list
 * (`{ todos: [{ content, status }] }`), so it becomes the plan of its Turn or
 * Subagent, as Claude Code's TodoWrite does, and is completed with its last state.
 */
import { TurnItem } from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import type * as P from "./protocol.ts";

/** The tool's name as OpenCode announces it. */
export const TODOWRITE = "todowrite";

const Todo = Schema.Struct({
  content: Schema.String.check(Schema.isPattern(/\S/)),
  status: Schema.Literals(["pending", "in_progress", "completed"]),
});

/** A cancelled todo (or one that doesn't decode) is left out: it is no longer to be done. */
const decodeInput = Schema.decodeUnknownOption(
  Schema.Struct({
    todos: Schema.Array(
      Schema.NullOr(Todo).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(null))))
    ),
  })
);

const planOf = (key: string, input: P.Metadata) =>
  Option.map(decodeInput(input), ({ todos }) =>
    TurnItem.cases.Plan.make({
      id: `plan:${key}`,
      steps: todos.flatMap((todo) =>
        todo === null
          ? []
          : [
              {
                text: todo.content.trim(),
                status: todo.status === "in_progress" ? "in-progress" : todo.status,
                detail: null,
              },
            ]
      ),
      explanation: null,
    })
  );

/** The latest list of a Turn (its id) and of each Subagent (its id), until it ends. */
export class OpenCodePlans {
  private readonly open = new Map<string, TurnItem>();

  /** The plan a `todowrite` input sets; null while its input doesn't read as a list. */
  set(key: string, input: P.Metadata): TurnItem | null {
    const plan = Option.getOrNull(planOf(key, input));

    if (plan !== null) this.open.set(key, plan);

    return plan;
  }

  /** The plan to complete as its Turn or Subagent ends. */
  take(key: string): TurnItem | undefined {
    const plan = this.open.get(key);
    this.open.delete(key);

    return plan;
  }
}
