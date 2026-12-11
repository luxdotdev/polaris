import "../../../test/dom.testing.ts";
// Loaded first, as the app does: Output alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import { AgentSession, type SessionId, SessionStreamItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { seq, session as sessionFixture } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import { applySessionItem, emptySessionModel } from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { C1 } from "../../sessions/preview/fixtures.ts";
import { focusTask, useFocusedTask } from "../hooks.ts";
import type { ConstellationRecord } from "../model/types.ts";
import { emptyConstellations } from "../model/types.ts";
import { type Focus, leadKey, leadUi, patchLeadUi } from "../state.ts";
import { ConstellationOutput } from "./slots.tsx";

const record: ConstellationRecord = {
  ...C1,
  sequence: 0,
  proposals: [],
  handovers: [],
  digests: [],
  notifications: new Map(),
  progress: new Map(),
  messages: [],
};

const sessionId: SessionId = C1.constellation.leadSessionId;

const SHOWN = C1.constellation.id;

// SAFETY: C1 has Tasks.
const TASK = C1.constellation.tasks[0]!.id;

let hosts = 0;

let key = "";

afterEach(() => {
  cleanup();
  standInBridge(null);
  patchLeadUi(key, () => ({ focus: null, selected: null, viewing: null }));
});

const FocusedTask = ({ hostKey }: { readonly hostKey: string }) => (
  <span data-testid="focused-task">{useFocusedTask(hostKey, sessionId) ?? "none"}</span>
);

/** A Lead's Output on its Constellation tab, and the sidebar's read of its focused Task. */
const mount = () => {
  hosts += 1;
  const hostKey = `focus-host-${hosts}`;
  key = leadKey(hostKey, sessionId);
  const view = hostView(hostKey, "connected");

  installFakeBridge();

  const snapshot = SessionStreamItem.cases.Snapshot.make({
    sequence: seq(1),
    session: new AgentSession({ ...asPlain(sessionFixture), id: sessionId }),
    turns: [],
    pendingApprovals: [],
    asides: [],
  });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [view],
    constellations: {
      [hostKey]: { ...emptyConstellations, byId: new Map([[record.constellation.id, record]]) },
    },
    sessions: { [sessionKey(hostKey, sessionId)]: applySessionItem(emptySessionModel, snapshot) },
  }));

  const screen = render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <ConstellationOutput hostKey={hostKey} sessionId={sessionId} />
        <FocusedTask hostKey={hostKey} />
      </TooltipProvider>
    </AppProvider>
  );

  const focus = (next: Focus | null) => act(() => patchLeadUi(key, () => ({ focus: next })));

  const read = () => ({
    message: screen.queryAllByRole("button", { name: /Message lead/ }).length > 0,
    sidebar: screen.getByTestId("focused-task").textContent,
  });

  return { hostKey, focus, read };
};

const OURS = { message: true, sidebar: TASK };

const NONE = { message: false, sidebar: "none" };

describe("a focus reaches only the Constellation it was set on (02-5)", () => {
  test.each<[string, Focus | null, typeof OURS]>([
    ["on the one shown", { kind: "task", taskId: TASK, constellationId: SHOWN }, OURS],
    ["on whichever shows", { kind: "task", taskId: TASK }, OURS],
    ["on another of the Lead's", { kind: "task", taskId: TASK, constellationId: "c-other" }, NONE],
    ["none", null, NONE],
  ])("a Task focused %s", (_, focus, expected) => {
    const lead = mount();

    lead.focus(focus);

    expect(lead.read()).toEqual(expected);
  });

  test("focusing a Task on another Constellation keeps the selection on the one shown", () => {
    const lead = mount();

    act(() => patchLeadUi(key, () => ({ selected: "task:A0" })));
    act(() =>
      focusTask({
        hostKey: lead.hostKey,
        leadSessionId: sessionId,
        taskId: "Z9",
        constellationId: "c-other",
      })
    );
    expect(leadUi(key).selected).toBe("task:A0");

    act(() =>
      focusTask({
        hostKey: lead.hostKey,
        leadSessionId: sessionId,
        taskId: TASK,
        constellationId: SHOWN,
      })
    );
    expect(leadUi(key).selected).toBe(`task:${TASK}`);
  });
});
