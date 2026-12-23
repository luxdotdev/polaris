import "../../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../../app/slots.tsx";
import { SessionId, TaskId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { hostModel, hostView } from "../../../../routes/fixtures.testing.ts";
import { createNavigation, type SessionTarget } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../../store/store.ts";
import { focusTask } from "../../../constellation/hooks.ts";
import { modelsFromViews } from "../../../constellation/model/fold.ts";
import { leadKey, leadUi } from "../../../constellation/state.ts";
import { worker } from "../../../constellation/preview/graph.ts";
import { session } from "../../../constellation/preview/sessions.ts";
import type { WaitingSession } from "../../../needs-you/model/inbox.ts";
import {
  approvalIn,
  ASKING,
  entry,
  FIXTURE_HOST,
  fixtureRecord,
  fixtureSessions,
  HANDED,
} from "../../constellation/fixture.ts";
import { runPreviewPrimary, usePreviewPrimary, usePreviewShown } from "./keys.ts";
import { openLeadQuestions } from "./lead.tsx";
import { WaitingCard } from "./session.tsx";
import { TaskPreviewPane } from "./task.tsx";
import { questionAnswers, questionKey } from "../../../constellation/ui/questionAnswer.ts";

afterEach(() => {
  cleanup();
  questionAnswers.clear();
});

describe("⌘↵ in the preview", () => {
  /** A pane whose box is `width` wide: 0 is how CSS hides it below 840px. */
  const pane = (width: number) => {
    const element = document.createElement("div");

    element.getBoundingClientRect = () => new DOMRect(0, 0, width, 428);

    return { current: element };
  };

  const bind = (width: number) => {
    const ran: Array<string> = [];
    const action = () => ran.push("approve");

    renderHook(() => {
      usePreviewShown(pane(width));
      usePreviewPrimary(action);
    });

    return ran;
  };

  test("never approves while the pane is hidden on a narrow card", () => {
    const ran = bind(0);

    expect(runPreviewPrimary()).toBe(false);
    expect(ran).toEqual([]);
  });

  test("approves when the pane is shown", () => {
    const ran = bind(600);

    expect(runPreviewPrimary()).toBe(true);
    expect(ran).toEqual(["approve"]);
  });
});

test("the Lead preview's Answer opens the Lead's chat, not the asking worker's transcript", () => {
  const lead = { hostKey: "answer-host", sessionId: SessionId.make("lead-1") };
  const target = { hostKey: lead.hostKey, leadSessionId: lead.sessionId };
  const selected: Array<SessionTarget> = [];

  focusTask({ ...target, taskId: "B2" });
  openLeadQuestions(lead, (t) => selected.push(t));

  expect(leadUi(leadKey(target.hostKey, target.leadSessionId)).focus).toBeNull();
  expect(selected).toEqual([lead]);
});

const mount = (children: React.ReactNode) => {
  const record = fixtureRecord();
  const sessions = fixtureSessions();

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView(FIXTURE_HOST)],
    constellations: modelsFromViews({ [FIXTURE_HOST]: [record] }),
    hostModels: { [FIXTURE_HOST]: { ...hostModel([]), sessions: new Map(sessions) } },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );

  return { record, navigation };
};

const target = (taskId: string) => ({
  hostKey: FIXTURE_HOST,
  constellationId: fixtureRecord().constellation.id,
  taskId: TaskId.make(taskId),
});

describe("a Task in the preview", () => {
  test("Send back opens the send-back form itself, without Approve and Accept tabs", () => {
    mount(<TaskPreviewPane target={target(HANDED)} onClose={() => undefined} />);

    fireEvent.click(screen.getByTestId("task-send-back"));
    const form = screen.getByTestId("task-send-back-form");

    expect(form.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(screen.queryByRole("radio", { name: "Approve" })).toBeNull();
    expect(screen.queryByText("Accept")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("task-send-back-form")).toBeNull();
  });

  test("a worker asking the user shows its question and an Answer", () => {
    mount(<TaskPreviewPane target={target(ASKING)} onClose={() => undefined} />);

    expect(screen.getByText("Revoke on archive or on Attempt end?")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(screen.getByLabelText(`Answer ${ASKING}`)).not.toBeNull();
  });

  test("an answer to a question that closed goes with it; the open one's stays (02-8)", () => {
    const { constellationId } = target(ASKING);
    const closed = questionKey(FIXTURE_HOST, constellationId, "gone-attempt", "gone-question");
    const open = questionKey(FIXTURE_HOST, constellationId, `att-${ASKING}-1`, "q-c1");

    for (const key of [closed, open]) {
      questionAnswers.open(key);
      questionAnswers.type(key, "On archive");
    }

    mount(<TaskPreviewPane target={target(ASKING)} onClose={() => undefined} />);

    expect(questionAnswers.get(closed).value).toBe("asked");
    expect(screen.getByLabelText(`Answer ${ASKING}`)).toHaveProperty("value", "On archive");
  });
});

describe("a session's request in the preview", () => {
  const waiting = (kind: "secret" | "command"): WaitingSession => {
    const id = worker("S9");
    const s = session(id, { title: "Secret asker" });

    const request = approvalIn(id, kind);

    return {
      key: `${FIXTURE_HOST}\u0000${id}`,
      hostKey: FIXTURE_HOST,
      hostLabel: FIXTURE_HOST,
      workspace: null,
      branch: null,
      entry: entry(s, [request]),
      requests: [request],
      since: request.openedAt,
    };
  };

  test("Answer in the conversation closes Mission Control before it opens the session", () => {
    const steps: Array<string> = [];

    const { navigation } = mount(
      <WaitingCard item={waiting("secret")} onClose={() => steps.push("closed")} />
    );

    navigation.store.subscribe(({ sessionId }, before) => {
      if (sessionId !== before.sessionId) steps.push(`opened ${sessionId}`);
    });

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Answer in the conversation" }));
    });

    expect(steps).toEqual(["closed", `opened ${worker("S9")}`]);
  });

  test("Approve carries no ↵: in Mission Control ↵ opens the row", () => {
    mount(<WaitingCard item={waiting("command")} onClose={() => undefined} />);

    expect(screen.getByRole("button", { name: /Approve/ }).textContent).toBe("Approve");
  });
});
