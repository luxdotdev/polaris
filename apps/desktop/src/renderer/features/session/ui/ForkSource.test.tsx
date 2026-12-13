import "../../../test/dom.testing.ts";
import { SessionId, TurnId, WorkspaceId } from "@polaris/protocol";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { afterEach, expect, test } from "bun:test";
import { useState } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { turnWith } from "../../../store/fixtures.testing.ts";
import { emptySessionModel, type SessionModel } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { ForkSource, type ForkSourceValue } from "./ForkSource.tsx";
import { forkPicks, pickMachine, TurnSourceView, turnSourceOf } from "./forkSourceView.ts";

const hostKey = "fork-source";

const source = SessionId.make("source");

const key = sessionKey(hostKey, source);

const view = (id: string, index: number) => ({
  turn: turnWith({ id: TurnId.make(id), sessionId: source, index, status: "completed" }),
  items: [],
  live: new Map(),
  subagents: [],
});

afterEach(() => {
  cleanup();
  forkPicks.clear();
});

/** The page's half: it holds the chosen session and every value ForkSource reports. */
const Page = ({ reported }: { readonly reported: Array<ForkSourceValue | null> }) => {
  const [sessionId, setSessionId] = useState<SessionId | null>(source);
  const [forking, setForking] = useState(true);

  return !forking ? (
    <button type="button" onClick={() => setForking(true)}>
      Fork a turn
    </button>
  ) : (
    <>
      <button type="button" onClick={() => setForking(false)}>
        Start fresh
      </button>
      <ForkSource
        hostKey={hostKey}
        workspaceId={WorkspaceId.make("app")}
        sessionId={sessionId}
        onSession={setSessionId}
        onChange={(value) => reported.push(value)}
      />
    </>
  );
};

const mount = (state: Partial<AppState> = {}) => {
  const models = hostModel([{ id: "app", sessions: [{ id: "source", state: "working" }] }]);

  const model: SessionModel = {
    ...emptySessionModel,
    synchronized: true,
    session: models.sessions.get(source)?.session ?? null,
    turns: [view("t1", 0), view("t2", 1)],
  };

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView(hostKey)],
    hostModels: { [hostKey]: models },
    sessions: { [key]: model },
    ...state,
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const reported: Array<ForkSourceValue | null> = [];

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <Page reported={reported} />
    </AppProvider>
  );

  return { screen, store, reported };
};

const pickTurn = async (screen: ReturnType<typeof render>, name: string) => {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Turn" }), { key: "ArrowDown" });
  });
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("option", { name }), { key: "Enter" });
  });
};

test("traced: a source session's update keeps the Turn the user picked, shown and forked alike", async () => {
  const { screen, store, reported } = mount();

  expect(reported.at(-1)?.turnId).toBe(TurnId.make("t2"));
  await pickTurn(screen, "Turn 1");
  expect(reported.at(-1)?.turnId).toBe(TurnId.make("t1"));

  // The source is still working: its title changes, which replaces model.session.
  act(() =>
    store.setState((s) => {
      const model = s.sessions[key] ?? emptySessionModel;
      const session = model.session === null ? null : { ...model.session, title: "Renamed" };

      return { sessions: { ...s.sessions, [key]: { ...model, session } } };
    })
  );

  expect(reported.at(-1)?.turnId).toBe(TurnId.make("t1"));
  expect(screen.getByRole("combobox", { name: "Turn" }).textContent).toBe("Turn 1");
});

test("leaving Fork a turn and coming back keeps the picked Turn", async () => {
  const { screen, reported } = mount();

  await pickTurn(screen, "Turn 1");
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Start fresh" }));
  });
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Fork a turn" }));
  });

  expect(reported.at(-1)?.turnId).toBe(TurnId.make("t1"));
  expect(screen.getByRole("combobox", { name: "Turn" }).textContent).toBe("Turn 1");
});

test("a source whose Host is away says so, instead of loading forever", () => {
  const away = hostView(hostKey);

  const { screen, reported } = mount({
    hosts: [{ ...away, status: { ...away.status, state: "offline" } }],
    sessions: {},
  });

  expect(screen.getByTestId("fork-source").textContent).toContain("is offline");
  expect(reported.at(-1)).toBeNull();
});

test.each([
  ["no session here has a turn any more", []],
  ["the picked source leaves the list", [{ id: "other", state: "idle" as const }]],
])("when %s, nothing is left to fork", async (_, sessions) => {
  const { store, reported } = mount();

  await act(async () => undefined);
  expect(reported.at(-1)?.turnId).toBe(TurnId.make("t2"));

  act(() => store.setState({ hostModels: { [hostKey]: hostModel([{ id: "app", sessions }]) } }));

  expect(reported.at(-1)).toBeNull();
});

const t1 = TurnId.make("t1");

const t2 = TurnId.make("t2");

test("the forked Turn is the pick exactly while it is listed, else the latest finished", () => {
  forEveryCombination(
    {
      loaded: [false, true],
      away: [null, "Build box is offline"],
      done: [[], [t2, t1], [t2]] satisfies ReadonlyArray<ReadonlyArray<TurnId>>,
      picked: [null, t1, t2],
    },
    (input) => {
      const view = turnSourceOf(input);
      const honored = input.picked !== null && input.done.includes(input.picked);
      let expected: TurnSourceView = TurnSourceView.NoTurns();

      if (!input.loaded)
        expected =
          input.away === null
            ? TurnSourceView.Loading()
            : TurnSourceView.Away({ text: input.away });
      else if (input.done[0] !== undefined)
        expected = TurnSourceView.Ready({
          turnId: honored && input.picked !== null ? input.picked : input.done[0],
          picked: honored,
        });

      expect(view).toEqual(expected);
    }
  );
});

const S1 = SessionId.make("s1");

const S2 = SessionId.make("s2");

const pickWalk = walkMachine(pickMachine, {
  events: [S1, S2].flatMap((sessionId) => [
    { type: "pick" as const, sessionId, turnId: t1 },
    { type: "pick" as const, sessionId, turnId: t2 },
  ]),
});

test("every pick, in any session and from any state, becomes the page's one pick", () => {
  expect(pickWalk.states.length).toBe(5);

  for (const { event, nextState } of pickWalk.edges) {
    expect(nextState.value).toBe("picked");
    expect(nextState.context).toEqual({ sessionId: event.sessionId, turnId: event.turnId });
  }
});
