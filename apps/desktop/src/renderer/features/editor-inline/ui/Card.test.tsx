import "../../../test/dom.testing.ts";
import { EditorView } from "@codemirror/view";
import type { HarnessAvailability, HarnessKind } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { CardSession } from "../model/card.ts";
import { cards, patchCard, startCard } from "../store.ts";
import { Card } from "./Card.tsx";

const HOST = "inline-host";

const ID = 7;

afterEach(() => {
  cleanup();
  standInBridge(null);
  cards.setState({}, true);
});

const ready = (harness: HarnessKind): HarnessAvailability => ({
  harness,
  status: "ready",
  version: "1.5.21",
  minVersion: "1.0.0",
  signInKind: null,
  olderThanTested: null,
  detail: null,
  signInArgv: null,
  permissionModes: ["supervised"],
});

const mount = async () => {
  const bridge = installFakeBridge();

  bridge.answerOk("harness.models", {
    harness: "claude",
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: "2026-12-05T00:00:00.000Z",
  });
  bridge.answerOk("harness.availability", {
    harnesses: ["claude", "codex", "antigravity"].map(ready),
    checkedAt: "2026-12-05T00:00:00.000Z",
  });

  const view = hostView(HOST);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: ["harness.availability"] } }],
  }));

  const opened: Array<CardSession> = [];

  startCard(ID);
  patchCard(ID, () => ({ harness: "claude", prompt: "add a retry" }));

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
        <Card
          view={new EditorView({ doc: "const a = 1;\n" })}
          id={ID}
          hostKey={HOST}
          lines={{ first: 1, last: 1 }}
          unsupported={null}
          onOpenAsSession={(session) => opened.push(session)}
        />
      </TooltipProvider>
    </AppProvider>
  );

  await act(async () => {
    await Bun.sleep(5);
  });

  return { screen, opened, bridge };
};

test("Antigravity can be picked in the inline card, and ↵ opens the prompt as its agent session (ENG-1159)", async () => {
  const { screen, opened, bridge } = await mount();

  act(() => {
    fireEvent.click(screen.getByTestId("model-picker"));
  });
  const more = screen.getByTestId("more-harnesses");

  act(() => {
    fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" });
  });
  act(() => {
    fireEvent.click(screen.getByTestId("pick-harness-antigravity"));
  });

  expect(cards.getState()[ID]?.harness).toBe("antigravity");
  expect(screen.getByTestId("inline-notice").textContent).toBe(
    "Antigravity CLI doesn't support inline edits."
  );

  act(() => {
    fireEvent.keyDown(screen.getByTestId("inline-prompt"), { key: "Enter" });
  });

  expect(opened.map((s) => [s.harness, s.prompt])).toEqual([["antigravity", "add a retry"]]);
  expect(bridge.feeds("inline.propose")).toEqual([]);
});
