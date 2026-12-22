/** Space on a Task row (ENG-1728): which worker it previews, and when that worker's feed is open. */
import "../../../test/dom.testing.ts";
// Loaded first, as the app does: Output alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import { type SessionId, SessionStreamItem, Turn, TurnId, TurnItem } from "@polaris/protocol";
import { AgentSession } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { seq, session as sessionFixture } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import {
  applySessionItem,
  emptySessionModel,
  type SessionModel,
} from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { C1, HOSTS } from "../../sessions/preview/fixtures.ts";
import type { ConstellationRecord } from "../model/types.ts";
import { emptyConstellations } from "../model/types.ts";
import { leadKey, leadUi, patchLeadUi } from "../state.ts";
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

const HOST = "local";

const LEAD: SessionId = C1.constellation.leadSessionId;

const key = leadKey(HOST, LEAD);

const workerOf = (taskId: string) => {
  const attempt = C1.constellation.attempts.findLast((a) => a.taskId === taskId);

  if (attempt === undefined) throw new Error(`${taskId} has no Attempt`);

  return attempt.sessionId;
};

const modelOf = (id: SessionId, items: ReadonlyArray<TurnItem>): SessionModel =>
  applySessionItem(
    emptySessionModel,
    SessionStreamItem.cases.Snapshot.make({
      sequence: seq(1),
      session: new AgentSession({ ...asPlain(sessionFixture), id }),
      turns: [
        {
          turn: new Turn({
            id: TurnId.make(`t-${id}`),
            sessionId: id,
            index: 0,
            prompt: "The brief",
            attachments: [],
            model: null,
            effort: null,
            status: "working",
            checkpointBefore: null,
            checkpointAfter: null,
            startedAt: "2026-12-21T10:00:00.000Z",
            endedAt: null,
          }),
          items,
          subagents: [],
        },
      ],
      pendingApprovals: [],
      asides: [],
    })
  );

const B2_ITEMS = [
  TurnItem.cases.AssistantMessage.make({ id: "m1", text: "Moving the tests onto the validator." }),
  TurnItem.cases.CommandExecution.make({
    id: "c1",
    command: "bun run typecheck",
    cwd: "/r",
    output: "",
    exitCode: 0,
    status: "completed",
  }),
];

/** Sessions whose feed is open now. */
let feeds: Array<string> = [];

const mount = () => {
  installFakeBridge();

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: HOSTS.filter((h: HostView) => h.key === HOST),
    constellations: {
      [HOST]: { ...emptyConstellations, byId: new Map([[record.constellation.id, record]]) },
    },
    sessions: {
      [sessionKey(HOST, LEAD)]: modelOf(LEAD, []),
      [sessionKey(HOST, workerOf("B2"))]: modelOf(workerOf("B2"), B2_ITEMS),
    },
  }));

  const screen = render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: (_, id) => {
            feeds.push(id);

            return () => {
              feeds = feeds.filter((open) => open !== id);
            };
          },
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <textarea data-testid="field" />
        <ConstellationOutput hostKey={HOST} sessionId={LEAD} />
      </TooltipProvider>
    </AppProvider>
  );

  const row = (taskId: string) => {
    const found = screen.container.querySelector(`[data-row-key="task:${taskId}"]`);

    if (found === null) throw new Error(`no row for ${taskId}`);

    return found;
  };

  const rail = screen.getByTestId("constellation-rail");

  return {
    screen,
    rail,
    point: (taskId: string) => {
      fireEvent.mouseEnter(rail);
      fireEvent.mouseOver(row(taskId));
    },
    leave: () => fireEvent.mouseLeave(rail),
    press: (name: string, target: Element = document.activeElement ?? document.body) =>
      act(async () => {
        fireEvent.keyDown(target, { key: name });
      }),
    /** The previewed Task's id, or null with no card. */
    shown: () => screen.queryByTestId("worker-peek")?.getAttribute("aria-label") ?? null,
    text: () => screen.getByTestId("worker-peek").textContent ?? "",
  };
};

const SIZES = { offsetWidth: 640, offsetHeight: 1200, clientHeight: 1200 } as const;

const originals = Object.keys(SIZES).map(
  (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const
);

// happy-dom has no layout: give the virtualizer a pane, and rows 40px tall.
beforeAll(() => {
  for (const [name, size] of Object.entries(SIZES))
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute("data-index") && name === "offsetHeight" ? 40 : size;
      },
    });
});

afterAll(() => {
  for (const [name, descriptor] of originals)
    if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
    else Object.defineProperty(HTMLElement.prototype, name, descriptor);
});

beforeEach(() => {
  feeds = [];
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  patchLeadUi(key, () => ({ focus: null, selected: null, viewing: null }));
});

describe("Space on a Task row previews its worker", () => {
  test("the hovered one: its latest message and calls, its feed open only while the card is", async () => {
    const tab = mount();

    tab.point("B2");
    expect(tab.shown()).toBeNull();
    expect(feeds).not.toContain(workerOf("B2"));

    await tab.press(" ");

    expect(tab.shown()).toBe("B2 preview");
    expect(tab.text()).toContain("Moving the tests onto the validator.");
    expect(tab.text()).toContain("bun run typecheck");
    expect(feeds).toContain(workerOf("B2"));

    await tab.press(" ");

    expect(tab.shown()).toBeNull();
    expect(feeds).not.toContain(workerOf("B2"));
  });

  test("the arrows move the card, and Space then means the selected row, not the hovered one", async () => {
    const tab = mount();

    tab.point("B2");
    await tab.press(" ");
    await tab.press("ArrowDown");

    expect(tab.shown()).toBe("B3 preview");
    expect(leadUi(key).selected).toBe("task:B3");
    expect(feeds).not.toContain(workerOf("B2"));

    await tab.press(" ");

    expect(tab.shown()).toBeNull();
  });

  test("Space on another hovered row moves the card there", async () => {
    const tab = mount();

    tab.point("B2");
    await tab.press(" ");
    tab.point("B3");
    await tab.press(" ");

    expect(tab.shown()).toBe("B3 preview");
  });

  test("Esc closes the card and leaves the focused worker focused", async () => {
    const tab = mount();
    const focus = { kind: "task", taskId: "B1" } as const;

    act(() => patchLeadUi(key, () => ({ focus })));
    tab.point("B2");
    await tab.press(" ");
    await tab.press("Escape");

    expect(tab.shown()).toBeNull();
    expect(leadUi(key).focus).toEqual(focus);
  });

  test("Enter closes the card and focuses the worker", async () => {
    const tab = mount();

    tab.point("B2");
    await tab.press(" ");
    await tab.press("Enter");

    expect(tab.shown()).toBeNull();
    expect(leadUi(key).focus).toMatchObject({ kind: "task", taskId: "B2" });
  });

  test("a field keeps its spaces, and with the pointer away Space previews nothing", async () => {
    const tab = mount();
    const field = tab.screen.getByTestId("field");

    tab.point("B2");
    await tab.press(" ", field);
    expect(tab.shown()).toBeNull();

    // B2 is selected, so only the pointer being away keeps Space from it.
    await tab.press(" ", document.body);
    await tab.press(" ", document.body);
    expect([leadUi(key).selected, tab.shown()]).toEqual(["task:B2", null]);

    tab.leave();
    act(() => tab.rail.blur());
    await tab.press(" ", document.body);
    expect(tab.shown()).toBeNull();
  });

  test("a Task with no worker yet opens no feed", async () => {
    const tab = mount();
    const before = [...feeds];

    tab.point("G2");
    await tab.press(" ");

    expect(tab.shown()).toBe("G2 preview");
    expect(tab.text()).not.toContain("Open worker");
    expect(feeds).toEqual(before);
  });
});
