/** Links in a command's output (ENG-1173): what each opens, and where relative paths resolve. */
import "../../../test/dom.testing.ts";
import {
  ConstellationId,
  SessionId,
  TaskId,
  TurnItem,
  WorkspaceId,
  WorktreeSetupRun,
} from "@polaris/protocol";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { editorRoute } from "../../../routes/editor.ts";
import { hostModel } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { EditorPlaceProvider } from "../../editor-links/index.ts";
import { drained } from "../drain.testing.ts";
import { clearCollapseChoices } from "../model/collapse.ts";
import { completedItemView } from "../model/items.ts";
import { Command } from "./command.tsx";
import { clearFolds } from "./commandFold.ts";
import { subjectAt } from "./menuSubject.ts";
import { SetupCard } from "./SetupCard.tsx";

const HOST = "pi";

const SESSION = {
  hostKey: HOST,
  workspaceId: WorkspaceId.make("repo"),
  sessionId: SessionId.make("s-1"),
};

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  editorRoute.setState({ request: null });
});

afterEach(() => {
  cleanup();
  clearFolds();
  clearCollapseChoices();
  standInBridge(null);
});

/** A failed command, so its output starts open. */
const mount = (output: string, cwd = "/code/repo") => {
  const item = TurnItem.cases.CommandExecution.make({
    id: "c",
    command: "bun check",
    cwd,
    output,
    exitCode: 1,
    status: "failed",
  });

  show(<Command item={asCommand(completedItemView(item))} hue="codex" />);
};

/** `children` in a session at `/code/repo`. */
const show = (children: ReactNode) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hostModels: { [HOST]: hostModel([{ id: "repo" }]) },
  }));

  render(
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
      <EditorPlaceProvider
        value={{
          ...SESSION,
          root: "/code/repo",
        }}
      >
        {children}
      </EditorPlaceProvider>
    </AppProvider>
  );
};

const asCommand = (view: ReturnType<typeof completedItemView>) => {
  if (view.kind !== "command") throw new Error("a command");

  return view;
};

test("a path opens in the editor at its line, from the directory the command ran in", () => {
  mount("src/a.ts(12,5): error TS2322", "/code/repo/packages/ui");

  const link = screen.getByRole("link", { name: "src/a.ts(12,5)" });
  const opened = { path: "/code/repo/packages/ui/src/a.ts", line: 12, column: 5 };

  fireEvent.click(link);
  expect(editorRoute.getState().request).toMatchObject({ hostKey: HOST, ...opened });

  editorRoute.setState({ request: null });
  fireEvent.keyDown(link, { key: "Enter" });
  expect(editorRoute.getState().request).toMatchObject(opened);

  // The row's right-click menu offers the same file.
  expect(subjectAt(link)).toMatchObject({ path: opened.path, line: 12, link: null });
});

test("a web URL leaves through a new window, which main checks; the output reads unchanged", () => {
  const output = "Docs: https://a.dev/x.\nsrc/a.ts:3 ok";

  mount(output);
  const link = screen.getByRole("link", { name: "https://a.dev/x" });

  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("href")).toBe("https://a.dev/x");
  expect(screen.getByTestId("command-output").textContent).toBe(output);
});

test("a localhost URL opens in the session's Browser, on the session's Host", async () => {
  mount("Local: http://localhost:5173/");

  fireEvent.click(screen.getByRole("link", { name: "http://localhost:5173/" }));
  await act(drained);

  expect(bridge.sent("browser.openTab")).toEqual([{ ...SESSION, url: "http://localhost:5173/" }]);
});

test("a worktree setup's output links too, from the worktree it ran in", () => {
  show(
    <SetupCard
      setup={WorktreeSetupRun.make({
        id: "setup",
        constellationId: ConstellationId.make("c"),
        taskId: TaskId.make("A1"),
        command: "bun run setup",
        cwd: "/code/worktrees/A1",
        status: "failed",
        output: "scripts/setup.ts:8:3 failed",
        exitCode: 1,
        startedAt: "2026-10-02T00:00:00.000Z",
        endedAt: "2026-10-02T00:00:01.000Z",
      })}
    />
  );
  fireEvent.click(screen.getByRole("link", { name: "scripts/setup.ts:8:3" }));

  expect(editorRoute.getState().request).toMatchObject({
    path: "/code/worktrees/A1/scripts/setup.ts",
    line: 8,
    column: 3,
  });
});
