/**
 * The accept popover in every state of its view on fixtures (`#accept/states`), each in a 400px
 * card as the popover draws it: ready, running, reopened mid-run with the plan unread, a failed
 * step, a failed step reopened, done, a refused draft and a plan that couldn't be read.
 */
import { AcceptBranch, type AcceptPlan, type SessionId, type TurnId } from "@polaris/protocol";
import { createRoot } from "react-dom/client";
import type { Plain } from "../../../store/plain.ts";
import { initialTransition } from "xstate";
import { accountLine } from "../model/action.ts";
import type { AcceptProgress } from "../model/flow.ts";
import { PanelView } from "../model/panel.ts";
import { acceptRunMachine, type Sent } from "../model/run.ts";
import { AcceptPanel } from "../ui/AcceptPanel.tsx";
import type { AcceptPanelState, Fields } from "../ui/useAcceptPanel.ts";

const PLAN: Plain<AcceptPlan> = {
  // SAFETY: session ids are branded strings; any one names the fixture's session.
  sessionId: "s-preview" as SessionId,
  root: "/work/atlas",
  turns: [
    // SAFETY: Turn ids are branded strings; these name the fixture's Turns.
    { turnId: "t1" as TurnId, index: 0, title: "Serve on one port", files: 3 },
    // SAFETY: as above.
    { turnId: "t2" as TurnId, index: 1, title: "Tidy the listeners", files: 1 },
  ],
  laterTurns: 0,
  branch: "main",
  defaultBranch: "main",
  worktree: false,
  remote: { name: "origin", url: "git@github.com:acme/atlas.git" },
  files: 4,
  additions: 86,
  deletions: 12,
};

const FIELDS: Fields = {
  title: "Serve the API and the dashboard on one port",
  body: "Both listeners now share one server; the dashboard mounts under /ui.",
  prTitle: "",
  prBody: "Closes #3",
  turnTitles: ["Serve on one port", "Tidy the listeners"],
};

const ACCOUNT = accountLine("pull", "mona", "acme");

const SENT: Sent = {
  request: {
    // SAFETY: as PLAN's session id.
    sessionId: "s-preview" as SessionId,
    // SAFETY: as PLAN's Turn ids.
    throughTurnId: "t2" as TurnId,
    revertLaterTurns: false,
    branch: AcceptBranch.cases.Create.make({ name: "mona/serve-on-one-port" }),
    granularity: "single",
    title: FIELDS.title,
    body: FIELDS.body,
    turnTitles: FIELDS.turnTitles,
    push: true,
    pull: null,
  },
  end: "pull",
  account: ACCOUNT,
};

const DONE: AcceptProgress = {
  done: ["accept", "commit", "push", "pull", "link"],
  branch: "mona/serve-on-one-port",
  base: "main",
  commits: ["c1"],
  pull: { number: 42, url: "https://github.com/acme/atlas/pull/42" },
};

const noop = () => undefined;

const [IDLE] = initialTransition(acceptRunMachine);

const stateOf = (
  view: PanelView,
  patch: Partial<Pick<AcceptPanelState, "draft" | "fields" | "canSubmit">> = {}
): AcceptPanelState => ({
  plan: { kind: "ready", value: PLAN },
  draft: { kind: "ready", value: { ...FIELDS, source: "harness", note: null } },
  redraft: noop,
  fields: FIELDS,
  setFields: noop,
  choice: { kind: "create", name: "mona/serve-on-one-port" },
  setChoice: noop,
  perTurn: false,
  setPerTurn: noop,
  revertLater: false,
  setRevertLater: noop,
  end: "pull",
  account: ACCOUNT,
  run: IDLE,
  view,
  submit: async () => undefined,
  canSubmit: true,
  ...patch,
});

const STATES: ReadonlyArray<readonly [string, AcceptPanelState]> = [
  ["ready", stateOf(PanelView.Ready({ plan: PLAN }))],
  ["running", stateOf(PanelView.Running({ step: "push", plan: PLAN, sent: SENT }))],
  ["reopened mid-run", stateOf(PanelView.Running({ step: "pull", plan: null, sent: SENT }))],
  [
    "failed step",
    stateOf(
      PanelView.RunFailed({
        step: "push",
        message: "rejected: non-fast-forward",
        plan: PLAN,
        sent: SENT,
      })
    ),
  ],
  [
    "failed, reopened",
    stateOf(
      PanelView.RunFailed({
        step: "push",
        message: "rejected: non-fast-forward",
        plan: null,
        sent: SENT,
      })
    ),
  ],
  ["done", stateOf(PanelView.Done({ progress: DONE }))],
  [
    "drafting",
    stateOf(PanelView.Ready({ plan: PLAN }), {
      draft: { kind: "loading" },
      fields: null,
      canSubmit: false,
    }),
  ],
  [
    "draft refused",
    stateOf(PanelView.Ready({ plan: PLAN }), {
      draft: { kind: "failed", message: "The Harness quit before drafting the message" },
      fields: null,
      canSubmit: false,
    }),
  ],
  ["plan unreadable", stateOf(PanelView.PlanFailed({ message: "The session's Worktree is gone" }))],
];

export const AcceptStates = () => (
  <div
    className="bg-bg flex min-h-screen flex-wrap content-start gap-6 p-6"
    data-testid="accept-states"
  >
    {STATES.map(([name, state]) => (
      <div key={name} className="flex w-[400px] flex-col gap-2">
        <span className="text-caption text-text-subtle font-mono uppercase">{name}</span>
        <div
          data-surface="raised"
          className="bg-raised border-hairline overflow-clip rounded-[14px] border"
        >
          <AcceptPanel
            state={state}
            harness="Claude Code"
            turns={[{ number: 1 }, { number: 2 }]}
            later={0}
            newBranchName="mona/serve-on-one-port"
          />
        </div>
      </div>
    ))}
  </div>
);

export const mountAcceptPreview = (root: HTMLElement) => {
  createRoot(root).render(<AcceptStates />);

  return noop;
};
