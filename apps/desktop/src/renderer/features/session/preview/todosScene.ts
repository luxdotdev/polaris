/**
 * The `todos-antigravity` scene (ENG-1373): an Antigravity session working through the three
 * steps its `update_steps` call set, as the Daemon hands them on: the Turn's `Plan` item.
 */
import { TurnItem } from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { ago, model, session, turn, view } from "./fixtures.ts";

const I = TurnItem.cases;

type Step = { text: string; status: "completed" | "in-progress" | "pending"; detail: null };

const SHORT: ReadonlyArray<Step> = [
  { text: "Read the upload client", status: "completed", detail: null },
  { text: "Add a retry with backoff", status: "in-progress", detail: null },
  { text: "Run the upload tests", status: "pending", detail: null },
];

/** `todos-long`: forty steps, more than the room above the composer, for its keyboard path. */
const LONG: ReadonlyArray<Step> = Array.from({ length: 40 }, (_, n) => ({
  text: `Retry step ${n + 1}: cover the slow-network upload case ${n + 1}`,
  status: n < 20 ? "completed" : n === 20 ? "in-progress" : "pending",
  detail: null,
}));

export const todosLong = (): SessionModel => todosAntigravity(LONG, "s-todos-long");

export const todosAntigravity = (
  steps: ReadonlyArray<Step> = SHORT,
  id = "s-todos"
): SessionModel => {
  const s = session(id, {
    harness: "antigravity",
    model: "gemini-4-neon-medium",
    effort: null,
    title: "Retry flaky uploads",
    turnCount: 1,
  });

  const t = turn(s.id, 1, "Uploads fail on a slow network. Add a retry and cover it.", "working");

  const plan = I.Plan.make({
    id: `${t.id}:plan`,
    steps: [...steps],
    explanation: null,
  });

  const thinking = I.Reasoning.make({ id: "r2", text: "", startedAt: ago(3), endedAt: null });

  return model({
    session: s,
    turns: [
      view(
        t,
        [
          I.ToolCall.make({
            id: "c1",
            name: "view_file",
            kind: "read",
            title: "src/upload/client.ts",
            input: { AbsolutePath: "/repo/src/upload/client.ts" },
            output: null,
            status: "completed",
          }),
          I.AssistantMessage.make({
            id: "m1",
            text: "The client gives up after the first timeout. I'll wrap the request in a retry with backoff.",
          }),
        ],
        [
          [plan.id, { item: plan, text: "", output: "" }],
          ["r2", { item: thinking, text: "Choosing the backoff delays.", output: "" }],
        ]
      ),
    ],
  });
};
