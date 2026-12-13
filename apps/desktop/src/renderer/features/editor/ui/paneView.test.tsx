import "../../../test/dom.testing.ts";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { DiffTab } from "../diff/index.ts";
import { editorStore } from "../runtime/store.ts";
import type { LogTab } from "../status/logTabs.ts";
import { type PaneInput, PaneFrame, paneOf, type PaneView, PaneView as View } from "./paneView.tsx";

const HOST = "host-a";

const WORKSPACE = "ws-a";

const FILE = "/code/sample/notes.ts";

// SAFETY: paneOf and PaneFrame only carry the tabs through; their fields are never read here.
const LOG = { id: "language-log:sample" } as LogTab;

// SAFETY: as above.
const DIFF = { id: "diff:sample" } as DiffTab;

afterEach(() => {
  cleanup();
  editorStore.setState({ closing: null });
});

describe("which body the Editor pane shows", () => {
  const every = (check: (input: PaneInput, view: PaneView) => void) =>
    forEveryCombination(
      { log: [undefined, LOG], diff: [undefined, DIFF], file: [null, FILE] },
      (input) => check(input, paneOf(input))
    );

  /** What the view shows, as the input it came from. */
  const shown = (view: PaneView) =>
    View.$match(view, {
      Log: ({ tab }) => tab,
      Diff: ({ tab }) => tab,
      File: ({ path }) => path,
      NoFile: () => null,
    });

  test("the body is one of the open tabs, unchanged; no file only when none is open", () => {
    every((input, view) => {
      const open: ReadonlyArray<ReturnType<typeof shown>> = [
        input.log,
        input.diff,
        input.file,
      ].flatMap((t) => (t === undefined || t === null ? [] : [t]));

      if (open.length === 0) expect(view._tag).toBe("NoFile");
      else expect(open).toContain(shown(view));
    });
  });

  test("a log wins over a diff", () => {
    every((input, view) => {
      if (input.log !== undefined) expect(shown(view)).toBe(LOG);
    });
  });

  test("the file shows only with no log or diff open", () => {
    every((input, view) => {
      if (input.log !== undefined || input.diff !== undefined) expect(view._tag).not.toBe("File");
    });
  });
});

describe("the Save changes prompt (05-9)", () => {
  const views: ReadonlyArray<PaneView> = [
    View.Log({ tab: LOG }),
    View.Diff({ tab: DIFF }),
    View.File({ path: FILE }),
    View.NoFile(),
  ];

  test.each(views.map((view) => [view._tag, view] as const))(
    "opens over the %s body when a file with unsaved edits is closed",
    (_tag, view) => {
      render(
        <PaneFrame
          view={view}
          hostKey={HOST}
          workspaceId={WORKSPACE}
          body={{ Log: () => "log", Diff: () => "diff", File: () => "file", NoFile: () => "none" }}
        />
      );
      // What closeTab sets for a file with unsaved edits: the tabs stay, the prompt is asked.
      act(() =>
        editorStore.setState({
          closing: { hostKey: HOST, workspaceId: WORKSPACE, path: FILE, viewId: FILE },
        })
      );

      expect(within(document.body).getByText("Save changes to notes.ts?")).toBeTruthy();
    }
  );
});
