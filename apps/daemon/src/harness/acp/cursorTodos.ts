import { Schema } from "effect";
import type { PlanEntry, ToolCallFields } from "./protocol.ts";

export const CURSOR_UPDATE_TODOS = "cursor/update_todos";

const UpdateTodos = Schema.Struct({
  toolCallId: Schema.String,
  todos: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      content: Schema.String,
      status: Schema.Literals(["pending", "in_progress", "completed", "cancelled"]),
    })
  ),
  merge: Schema.Boolean,
});

export type CursorTodoUpdate = typeof UpdateTodos.Type;

export const decodeCursorTodos = Schema.decodeUnknownOption(UpdateTodos);

const isTodoInput = Schema.is(Schema.Struct({ _toolName: Schema.Literal("updateTodos") }));

export const isCursorTodoCall = (call: ToolCallFields): boolean =>
  isTodoInput(call.rawInput) ||
  call.title === "Update TODOs" ||
  call.title?.startsWith("Update TODOs: ") === true;

/** Each Agent Session keeps its own list, even when a patch arrives in a later Turn. */
export const cursorTodoList = () => {
  const byId = new Map<string, PlanEntry>();

  return ({ todos, merge }: CursorTodoUpdate): ReadonlyArray<PlanEntry> => {
    if (!merge) byId.clear();

    for (const { id, content, status } of todos)
      if (status === "cancelled") byId.delete(id);
      else byId.set(id, { content, status });

    return [...byId.values()];
  };
};
