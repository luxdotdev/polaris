import "../../../test/dom.testing.ts";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { DiffTab } from "../diff/index.ts";
import { editorStore } from "../runtime/store.ts";
import type { LogTab } from "../status/logTabs.ts";
import { PaneFrame, paneOf, type PaneView, PaneView as View } from "./paneView.tsx";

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
  test("a log wins over a diff, either over the file, and no file only with nothing else", () => {
    forEveryCombination(
      { log: [undefined, LOG], diff: [undefined, DIFF], file: [null, FILE] },
      (input) => {
        const view = paneOf(input);

        if (input.log !== undefined) expect(view._tag).toBe("Log");
        else if (input.diff !== undefined) expect(view._tag).toBe("Diff");
        else expect(view._tag).toBe(input.file === null ? "NoFile" : "File");
      }
    );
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
