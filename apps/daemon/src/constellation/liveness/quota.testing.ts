import { TaskDefinition, TaskId, TaskSweep } from "@polaris/protocol";

export const paired = new TaskDefinition({
  id: TaskId.make("S1"),
  kind: "task",
  title: "Review the parser",
  deps: [],
  brief: "Compare what each worker checked.",
  sweep: TaskSweep.cases.Paired.make({
    scope: "parser",
    pairs: [
      { harness: "claude", model: "sonnet" },
      { harness: "codex", model: "gpt-5.3-codex-spark" },
    ],
  }),
});
