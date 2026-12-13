import "../../../test/dom.testing.ts";
import { EditorView } from "@codemirror/view";
import { type HarnessAvailability, type HarnessKind, WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { cardHosts, layers } from "../cm/index.ts";
import { type InlineFile, inlineFile } from "../cm/layer.ts";
import { cardField, cardOf, openCard, showProposal } from "../cm/state.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { InlineRequest } from "../model/card.ts";
import { cards, patchCard, startCard } from "../store.ts";
import { InlineLayers } from "./InlineLayers.tsx";

const HOST = "inline-host";

const FILE: InlineFile = {
  hostKey: HOST,
  workspaceId: WorkspaceId.make("ws-inline"),
  path: "/repo/a.ts",
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  cards.setState({}, true);
  layers.setState([], true);
  cardHosts.setState({}, true);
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

const REQUEST: InlineRequest = {
  workspaceId: FILE.workspaceId,
  path: FILE.path,
  content: "const a = 1;\n",
  selection: { from: 0, to: 12 },
  prompt: "add a retry",
  harness: "claude",
  model: null,
  effort: null,
};

const PATCH = { replacements: [{ from: 10, to: 11, text: "2" }], summary: "a is 2" };

/** Mounts the real InlineLayers over one editor whose card got PATCH at version 0. */
const mount = () => {
  const bridge = installFakeBridge();

  bridge.answerOk("harness.availability", {
    harnesses: ["claude", "codex", "antigravity"].map(ready),
    checkedAt: "2026-12-05T00:00:00.000Z",
  });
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
  bridge.answerOk("settings.getSessionDefaults", {});
  bridge.refuse("attachments.stage", { code: "Unavailable", message: "not in this test" });

  const host = hostView(HOST);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...host,
        status: { ...host.status, capabilities: ["harness.availability", "inline.propose"] },
      },
    ],
  }));

  const view = new EditorView({
    doc: REQUEST.content,
    extensions: [cardField, inlineFile.of(FILE)],
  });

  view.dispatch({ effects: openCard.of({ from: 0, to: 12 }) });
  view.dispatch({ effects: showProposal.of({ version: 0, replacements: PATCH.replacements }) });
  const id = cardOf(view.state)?.id ?? 0;

  startCard(id);
  patchCard(id, () => ({
    harness: "claude",
    prompt: REQUEST.prompt,
    phase: { kind: "proposed", request: REQUEST, patch: PATCH, thoughtMs: 4000, version: 0 },
  }));

  const cardHost = document.createElement("div");

  document.body.append(cardHost);
  cardHosts.setState({ [id]: cardHost }, true);

  /** What the editor's layer publishes after a measure: the card's lines and version. */
  const publish = () => {
    const card = cardOf(view.state);

    layers.setState(
      [
        {
          view,
          file: FILE,
          dom: document.createElement("div"),
          bar: null,
          card: card === null ? null : { id, first: 1, last: 1, version: card.version },
        },
      ],
      true
    );
  };

  publish();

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
        <InlineLayers />
      </TooltipProvider>
    </AppProvider>
  );

  return { screen, bridge, view, id, publish };
};

/** The StartSession commands dispatched, in order. */
const startedSessions = (bridge: FakeBridge) =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) => (Predicate.isTagged(command, "StartSession") ? [command] : []));

test("Open as agent session after editing past a proposal sends the card as it is now, with no patch (04-5)", async () => {
  const { screen, bridge, view, id, publish } = mount();

  act(() => {
    view.dispatch({ changes: { from: 10, to: 11, insert: "3" } });
    publish();
    patchCard(id, () => ({ harness: "antigravity", prompt: "explain this" }));
  });

  expect(screen.getByTestId("inline-card").dataset["view"]).toBe("Elsewhere");

  await act(async () => {
    fireEvent.click(screen.getByTestId("inline-open-session"));
    await Bun.sleep(5);
  });

  const staged = bridge.sent("attachments.stage").map((s) => new TextDecoder().decode(s.bytes));

  expect(staged).toEqual(["const a = 3;"]);

  const started = startedSessions(bridge);

  expect(started.map((c) => c.harness)).toEqual(["antigravity"]);
  const prompt = started[0]?.prompt ?? "";

  expect(prompt.startsWith("explain this\n")).toBe(true);
  expect(prompt).toContain('"text":"const a = 3;"');
  expect(prompt).not.toContain("Inline proposal:");
});

test("Open as agent session on a proposal the buffer still matches carries that proposal", async () => {
  const { screen, bridge } = mount();

  expect(screen.getByTestId("inline-card").dataset["view"]).toBe("Proposed");

  await act(async () => {
    fireEvent.click(screen.getByTestId("inline-open-session"));
    await Bun.sleep(5);
  });

  const started = startedSessions(bridge);

  expect(started.map((c) => c.harness)).toEqual(["claude"]);
  expect(started[0]?.prompt).toContain(`Inline proposal:\n\n${JSON.stringify(PATCH)}`);
});
