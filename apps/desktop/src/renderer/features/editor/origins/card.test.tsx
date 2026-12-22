import "../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { setDiagnostics } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { act } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from "bun:test";
import { hostModel } from "../../../routes/fixtures.testing.ts";
import { initialState } from "../../../store/store.ts";
import { editorFile } from "../cm/extensions.ts";
import { inlineDiagnostics } from "../cm/inlineDiagnostics.ts";
import { fileKey } from "../model/drafts.ts";
import { editorStore } from "../runtime/store.ts";
import { cardField } from "./cardTooltip.tsx";
import { bindOriginsApp } from "./data.ts";
import { inlineBlame, setInlineBlame } from "./extension.tsx";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

const FILE = { hostKey: "local", workspaceId: "ws", path: "/code/ws/a.ts" };

let view: EditorView | null = null;

const editor = () => {
  if (view === null) throw new Error("no editor mounted");

  return view;
};

const tick = (ms: number) => act(() => void jest.advanceTimersByTime(ms));

beforeEach(() => {
  jest.useFakeTimers();
  bindOriginsApp(() => ({ ...initialState, hostModels: { local: hostModel([{ id: "ws" }]) } }));
  editorStore.setState({
    buffers: {
      [fileKey(FILE.hostKey, FILE.path)]: {
        status: {
          kind: "ready",
          model: {
            base: "",
            version: null,
            dirty: true,
            saving: null,
            conflict: null,
            error: null,
          },
        },
        language: "typescript",
        deleted: false,
        readOnly: false,
        draft: false,
        unkept: false,
        grammar: false,
      },
    },
  });
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: "one\ntwo\nthree",
      extensions: [editorFile.of(FILE), inlineDiagnostics, inlineBlame],
    }),
  });
  // Both lines typed since the disk text: each shows "Not committed" without asking git.
  editor().dispatch({
    changes: [
      { from: 0, insert: "1" },
      { from: 4, insert: "2" },
    ],
  });
  tick(150);
});

afterEach(() => {
  try {
    view?.destroy();
    view = null;
    setInlineBlame(true);
    bindOriginsApp(null);
    editorStore.setState({ buffers: {} });
  } finally {
    // Left on, fake timers stop every later file in the run.
    jest.useRealTimers();
  }

  document.body.replaceChildren();
});

const annotations = () => editor().dom.querySelectorAll(".cm-originAnnotation").length;

/** A diagnostic of `severity` on the cursor's line, where the annotation sits. */
const diagnose = (severity: "error" | "hint") =>
  act(async () => {
    const line = editor().state.doc.lineAt(editor().state.selection.main.head);

    editor().dispatch(
      setDiagnostics(editor().state, [
        { from: line.from, to: line.from + 1, severity, message: "Expected a number." },
      ])
    );
  });

const annotation = () => {
  const found = editor().dom.querySelector(".cm-originAnnotation");

  if (found === null) throw new Error("no annotation");

  return found;
};

const card = () => editor().state.field(cardField);

const altB = () =>
  act(() => {
    runScopeHandlers(editor(), new KeyboardEvent("keydown", { key: "b", altKey: true }), "editor");
  });

const cross = () => {
  annotation().dispatchEvent(new MouseEvent("mouseenter"));
  annotation().dispatchEvent(new MouseEvent("mouseleave"));
};

describe("the Origins card's lifecycle (05-4)", () => {
  test("a card opened with ⌥B stays open when the pointer crosses the annotation", () => {
    altB();
    expect(card()?.focus).toBe(true);
    cross();
    tick(500);

    expect(card()).not.toBeNull();
  });

  test("a hover that began on one line never opens the card for the next one", () => {
    annotation().dispatchEvent(new MouseEvent("mouseenter"));
    act(() => editor().dispatch({ selection: { anchor: editor().state.doc.line(2).from } }));
    tick(150);
    tick(300);

    expect(card()).toBeNull();
  });

  test("turning inline blame off closes the card with the annotation", () => {
    altB();
    expect(card()).not.toBeNull();
    act(() => setInlineBlame(false));

    expect(card()).toBeNull();
  });

  test("a diagnostic's message on the line takes its place: the annotation and its card go", async () => {
    altB();
    expect(card()).not.toBeNull();
    await diagnose("error");

    expect(annotations()).toBe(0);
    expect(card()).toBeNull();
  });

  test("a hint shows no message, so the annotation stays", async () => {
    await diagnose("hint");

    expect(annotations()).toBe(1);
  });
});
