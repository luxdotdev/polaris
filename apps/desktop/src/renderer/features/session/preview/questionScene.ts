/** Questions waiting on the user: a short one with its context, and a long one in Markdown. */
import { ApprovalRequest, RequestId, TurnItem } from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { ago, model, session, turn, view } from "./fixtures.ts";

const I = TurnItem.cases;

/** A question with numbered answers. */
export const question = (): SessionModel => {
  const s = session("s-question", { title: "Session rows v2", state: "needs-you" });
  const t = turn(s.id, 1, "Tighten the session rows for Compact density", "working");

  return model({
    session: s,
    turns: [
      view(t, [
        I.AssistantMessage.make({
          id: "m1",
          text: "Compact drops the second line. Before I change the tile size, one question.",
        }),
      ]),
    ],
    pendingApprovals: [
      new ApprovalRequest({
        id: RequestId.make("r-q"),
        sessionId: s.id,
        turnId: t.id,
        kind: "question",
        title: "Should Compact keep the Harness tile at 20px?",
        detail: "DESIGN.md sets 20px; the Paper artboard shows 18px.",
        options: ["Keep 20px, as DESIGN.md says", "Use 18px, as the artboard shows"],
        openedAt: ago(120),
      }),
    ],
  });
};

/** A long question written in Markdown, as agents write them, with styled answers. */
export const questionMarkdown = (): SessionModel => {
  const s = session("s-question-markdown", { title: "Checkout service", state: "needs-you" });
  const t = turn(s.id, 1, "Move the checkout agent to the new model", "working");

  return model({
    session: s,
    turns: [
      view(t, [I.AssistantMessage.make({ id: "m1", text: "One decision before I build this." })]),
    ],
    pendingApprovals: [
      new ApprovalRequest({
        id: RequestId.make("r-q-markdown"),
        sessionId: s.id,
        turnId: t.id,
        kind: "question",
        title: "Network",
        detail: null,
        options: [],
        questions: [
          {
            header: "Network",
            question: `**The new model needs a private connection in the shared network. Is that OK?**

It is served only through \`model-runtime\`, and the network's one connection goes to \`model-gateway\`. The new one would be an endpoint in \`atlas-dev\`.

- The build can go on either way.
- I'd ask again before anyone creates it.
- Your other changes stand: a $100 monthly limit per author and a $20 daily one.`,
            options: [
              {
                label: "Plan for the new `model-runtime` endpoint (Recommended)",
                description: "Keeps the model you chose. Adds **one endpoint** and a small charge.",
              },
              {
                label: "Use the previous model",
                description: "Already listed on `model-gateway`, so the network doesn't change.",
              },
            ],
            multiSelect: false,
          },
        ],
        openedAt: ago(120),
      }),
    ],
  });
};
