import "../../test/dom.testing.ts";
import { TurnDetail, TurnId, TurnPage } from "@polaris/protocol";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../routes/commands.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider, useApp } from "../../shell/hooks.ts";
import { seq, sessionId, turnWith } from "../../store/fixtures.testing.ts";
import { emptySessionModel, withOlderTurns } from "../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { type Row } from "./model/conversation.ts";
import { olderPages, useOlderTurns } from "./older.ts";
import {
  type TurnRevealFailure,
  requestTurn,
  turnRequests,
  useRequestedTurn,
} from "./revealTurn.ts";

const hostKey = "local";

const key = sessionKey(hostKey, sessionId);

const source = TurnId.make("source-fixture");

const target = { hostKey, sessionId, turnId: source };

const noop = () => undefined;

const detail = (id: TurnId, index: number) =>
  TurnDetail.make({ turn: turnWith({ id, index }), items: [], subagents: [] });

const RevealProbe = ({
  reveal,
  unavailable,
}: {
  readonly reveal: (key: string) => void;
  readonly unavailable: (failure: TurnRevealFailure) => void;
}) => {
  const turns = useApp((s) => s.sessions[key]?.turns ?? emptySessionModel.turns);

  const rows = turns.map(({ turn }): Row => ({
    kind: "prompt",
    key: turn.id,
    turnId: turn.id,
    number: turn.index + 1,
    text: turn.prompt,
    attachments: [],
    model: null,
    effort: null,
    startedAt: turn.startedAt,
  }));

  const input = { hostKey, sessionId, turns };
  const older = useOlderTurns({ ...input, enabled: true });

  useRequestedTurn(input, rows, older, reveal, unavailable);

  return null;
};

const mount = (first: number) => {
  const model = withOlderTurns(emptySessionModel, {
    turns: [detail(TurnId.make("current-fixture"), first)],
    sequence: seq(1),
    hasMore: first > 0,
  });

  const store = createStore<AppState>(() => ({ ...initialState, sessions: { [key]: model } }));

  const connection: Connection = {
    store,
    openSession: () => noop,
    setDensity: noop,
    setAppearance: noop,
  };

  const navigation = createNavigation({ app: store, storage: null });

  const revealed: string[] = [];
  const failures: TurnRevealFailure[] = [];

  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <RevealProbe
        reveal={(row) => revealed.push(row)}
        unavailable={(failure) => failures.push(failure)}
      />
    </AppProvider>
  );

  return { revealed, failures };
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  turnRequests.setState({ pending: null });
  olderPages.clear();
});

test("an absent source turn reports that all available history has been checked", async () => {
  const { failures } = mount(0);

  await act(async () => requestTurn(target));

  expect(failures).toEqual(["missing"]);
  expect(turnRequests.getState().pending).toBeNull();
});

test("an empty final page reports the absent turn without requesting the same history again", async () => {
  const bridge = installFakeBridge();
  let first = true;

  bridge.answer("session.turns", () => {
    if (!first) return new Promise(() => undefined);
    first = false;

    return { ok: true, value: TurnPage.make({ turns: [], sequence: seq(2), hasMore: false }) };
  });
  const { failures } = mount(3);

  await act(async () => requestTurn(target));
  expect(bridge.sent("session.turns").map((request) => request.beforeIndex)).toEqual([3]);
  expect(failures).toEqual(["missing"]);
});

test("a source turn on the final page is revealed instead of reported missing", async () => {
  const bridge = installFakeBridge();

  bridge.answerOk(
    "session.turns",
    TurnPage.make({ turns: [detail(source, 0)], sequence: seq(2), hasMore: false })
  );
  const { failures, revealed } = mount(3);

  await act(async () => requestTurn(target));
  expect(bridge.sent("session.turns").map((request) => request.beforeIndex)).toEqual([3]);
  expect(turnRequests.getState().pending).toBeNull();
  expect(failures).toEqual([]);
  expect(revealed).toEqual([source]);
});

test("a refused page reports the load failure, not an absent source turn", async () => {
  const bridge = installFakeBridge();

  bridge.refuse("session.turns", { code: "NotConnected", message: "socket details" });
  const { failures } = mount(3);

  await act(async () => requestTurn(target));
  expect(failures).toEqual(["load-failed"]);
  expect(turnRequests.getState().pending).toBeNull();
});
