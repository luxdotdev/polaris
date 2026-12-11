import "../../../test/dom.testing.ts";
import { EditorView } from "@codemirror/view";
import { type HarnessAvailability, type HarnessKind, WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { inlineFile } from "../cm/layer.ts";
import { cardField, cardOf, openCard, showProposal } from "../cm/state.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { CardSession, InlineRequest } from "../model/card.ts";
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

interface MountOptions {
  readonly id?: number;
  readonly session?: Partial<CardSession>;
  readonly view?: EditorView;
  readonly version?: number | null;
  readonly unsupported?: string | null;
}

const mount = async (options: MountOptions = {}) => {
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

  const id = options.id ?? ID;

  startCard(id);
  patchCard(id, () => ({ harness: "claude", prompt: "add a retry", ...options.session }));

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
          view={options.view ?? new EditorView({ doc: "const a = 1;\n" })}
          id={id}
          hostKey={HOST}
          lines={{ first: 1, last: 1 }}
          version={options.version ?? null}
          unsupported={options.unsupported ?? null}
          onOpenAsSession={() => {
            const session = cards.getState()[id];

            if (session !== undefined) opened.push(session);
          }}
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

const REQUEST: InlineRequest = {
  workspaceId: WorkspaceId.make("ws-inline"),
  path: "/repo/a.ts",
  content: "const a = 1;\n",
  selection: { from: 0, to: 12 },
  prompt: "add a retry",
  harness: "claude",
  model: null,
  effort: null,
};

const PATCH = { replacements: [{ from: 10, to: 11, text: "2" }], summary: "a is 2" };

/** An editor whose card shows PATCH, made at the card's version 0. */
const proposedEditor = () => {
  const view = new EditorView({ doc: REQUEST.content, extensions: [cardField] });

  view.dispatch({ effects: openCard.of({ from: 0, to: 12 }) });
  view.dispatch({ effects: showProposal.of({ version: 0, replacements: PATCH.replacements }) });

  return view;
};

const PROPOSED = {
  kind: "proposed",
  request: REQUEST,
  patch: PATCH,
  thoughtMs: 4000,
  version: 0,
} as const;

test("a proposal the buffer moved past stops offering Accept, and offers to ask again (04-5)", async () => {
  const view = proposedEditor();
  const id = cardOf(view.state)?.id ?? 0;

  view.dispatch({ changes: { from: 0, insert: "// x\n" } });

  const { screen } = await mount({
    id,
    view,
    version: cardOf(view.state)?.version ?? null,
    session: { phase: PROPOSED },
  });

  expect(screen.queryByTestId("inline-accept")).toBeNull();
  expect(screen.getByTestId("inline-notice").textContent).toBe(
    "The file changed after the proposal arrived"
  );
  expect(screen.getByRole("button", { name: "Ask again" })).not.toBeNull();
  expect(screen.getByTestId("inline-card").dataset["view"]).toBe("Retry");
});

test("a proposal the buffer still matches offers Accept, and Accept applies it", async () => {
  const view = proposedEditor();
  const id = cardOf(view.state)?.id ?? 0;
  const { screen } = await mount({ id, view, version: 0, session: { phase: PROPOSED } });

  act(() => {
    fireEvent.click(screen.getByTestId("inline-accept"));
  });

  expect(view.state.doc.toString()).toBe("const a = 2;\n");
});

const FAILED = { kind: "failed", message: "The Harness stopped", request: REQUEST } as const;

/** An editor holding the file and an open card, so `submitCard` would really send. */
const fileEditor = () => {
  const view = new EditorView({
    doc: REQUEST.content,
    extensions: [
      cardField,
      inlineFile.of({ hostKey: HOST, workspaceId: REQUEST.workspaceId, path: REQUEST.path }),
    ],
  });

  view.dispatch({ effects: openCard.of({ from: 0, to: 12 }) });

  return view;
};

test("after a failure on a Host that can't propose, neither the button nor ↵ asks again (04-5)", async () => {
  const view = fileEditor();
  const id = cardOf(view.state)?.id ?? 0;

  const { screen, bridge } = await mount({
    id,
    view,
    session: { phase: FAILED },
    unsupported: "This host's daemon is too old to edit inline.",
  });

  act(() => {
    fireEvent.keyDown(screen.getByTestId("inline-prompt"), { key: "Enter" });
  });

  expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  expect(cards.getState()[id]?.phase.kind).toBe("failed");
  expect(bridge.feeds("inline.propose")).toEqual([]);
});

test("after a failure, picking a Harness that can't edit inline offers its agent session (04-5)", async () => {
  const { screen, opened } = await mount({ session: { phase: FAILED, harness: "antigravity" } });

  expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  expect(screen.getByTestId("inline-notice").textContent).toBe(
    "Antigravity CLI doesn't support inline edits."
  );

  act(() => {
    fireEvent.keyDown(screen.getByTestId("inline-prompt"), { key: "Enter" });
  });

  expect(opened.map((s) => s.harness)).toEqual(["antigravity"]);
});
