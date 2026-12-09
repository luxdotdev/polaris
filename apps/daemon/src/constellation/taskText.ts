import { Task, type SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { ProtectTransfer } from "../store/EventStore.ts";
import { admitAttributedText } from "../store/attributedText.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { declaredTaskData } from "./data.ts";
import { PRIVATE_RESULT_WITHHELD } from "./delivery/privateResults.ts";

/** Project only the fields the local prompt will carry. The folded Task is never changed. */
export const projectTaskText = Effect.fnUntraced(function* (
  record: ConstellationRecord | undefined,
  task: Task,
  recipient: SessionId,
  protect: ProtectTransfer,
  fields: "title" | "description" = "description"
) {
  const sources = record?.taskSources.get(task.id);

  const admit = (text: string) =>
    admitAttributedText(sources?.get(text), recipient, protect, text.trim() !== "");

  const title = (yield* admit(task.title)) ? task.title : `Task ${task.id}`;
  const full = fields === "description";

  return new Task({
    ...declaredTaskData(task),
    canceled: task.canceled,
    revision: task.revision,
    title,
    brief: full && (yield* admit(task.brief)) ? task.brief : PRIVATE_RESULT_WITHHELD,
    criteria: full ? yield* Effect.filter(task.criteria, admit) : [],
    area: full ? yield* Effect.filter(task.area, admit) : [],
  });
});
