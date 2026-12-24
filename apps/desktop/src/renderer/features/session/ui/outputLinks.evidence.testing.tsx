/**
 * Evidence for links in command output (ENG-1173, ENG-1785), a worktree setup's among them, and
 * a `send_request` row's foot (ENG-840), through the real `Item` and `SetupCard`. `?theme=light` switches the look.
 */
import "../../../styles.css";
import "../../../app/slots.tsx";
import {
  ConstellationId,
  SessionId,
  TaskId,
  TurnItem,
  WorkspaceId,
  WorktreeSetupRun,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { EditorPlaceProvider } from "../../editor-links/index.ts";
import { chooseCollapse } from "../model/collapse.ts";
import { completedItemView } from "../model/items.ts";
import { Item } from "./items.tsx";
import { SetupCard } from "./SetupCard.tsx";
import { SessionTargetContext } from "./polarisTool/index.tsx";

installFakeBridge();

const command = (id: string, text: string, output: string) =>
  TurnItem.cases.CommandExecution.make({
    id,
    command: text,
    cwd: "/code/ledger",
    output,
    exitCode: 1,
    status: "failed",
  });

const ITEMS = [
  command(
    "check",
    "bun check",
    [
      "src/invoices/overdue.ts(41,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      "    at total (/code/ledger/src/invoices/total.ts:18:3)",
      "See https://www.typescriptlang.org/tsconfig/#strict.",
      "Preview: http://localhost:5173/invoices",
      "https://github.com@example.net/login and javascript:alert(1) stay text",
    ].join("\n")
  ),
  command(
    "diff",
    "git diff --stat && git diff",
    [
      "diff --git a/src/invoices/overdue.ts b/src/invoices/overdue.ts",
      "--- a/src/invoices/overdue.ts",
      "+++ b/src/invoices/overdue.ts",
      "@@ -40,3 +40,3 @@",
    ].join("\n")
  ),
  command(
    "status",
    "git status && bun check",
    [
      "\tmodified:   README.md",
      "\tnew file:   docs/release notes.md",
      "    at total (/code/My Ledger/src/total.ts:18:3)",
      "Edit index.ts, then README.md: a bare name in prose stays text",
    ].join("\n")
  ),
  TurnItem.cases.ToolCall.make({
    id: "send",
    name: "mcp__polaris__send_request",
    input: { method: "POST", url: "http://localhost:4000/invoices" },
    output:
      "HTTP 201 Created · 8 ms\n\n{}\n\nTrace 4bf92f3577b34da6a3ce929d0e0e4736: call trace with this id to see what the server did for this request.",
    status: "completed",
  }),
];

chooseCollapse("polaris:send", true);

const SETUP = WorktreeSetupRun.make({
  id: "setup",
  constellationId: ConstellationId.make("c"),
  taskId: TaskId.make("A1"),
  command: "bun run setup",
  cwd: "/code/ledger.worktrees/A1",
  status: "failed",
  output: "scripts/setup.ts:8:3 failed: the database at http://localhost:5432 didn't answer",
  exitCode: 1,
  startedAt: "2026-10-02T00:00:00.000Z",
  endedAt: "2026-10-02T00:00:01.000Z",
});

const light = new URLSearchParams(location.search).get("theme") === "light";

document.documentElement.dataset.theme = light ? "light" : "dark";

const store = createStore<AppState>(() => ({ ...initialState, theme: light ? "light" : "dark" }));

const root = document.getElementById("root");

if (root === null) throw new Error("no root");

const target = { hostKey: "local", sessionId: SessionId.make("s-overdue") };

createRoot(root).render(
  <AppProvider
    value={{
      connection: {
        store,
        openSession: () => () => {},
        setDensity: (density) => store.setState({ density }),
        setAppearance: (patch) => store.setState(patch),
      },
      navigation: createNavigation({ app: store, storage: null }),
      commands: createCommandRegistry({ platform: "mac" }),
    }}
  >
    <TooltipProvider>
      <EditorPlaceProvider
        value={{ ...target, root: "/code/ledger", workspaceId: WorkspaceId.make("ledger") }}
      >
        <SessionTargetContext.Provider value={target}>
          <div className="bg-bg text-text-default flex w-[680px] flex-col gap-3 p-5">
            <SetupCard setup={SETUP} />
            {ITEMS.map((item) => (
              <Item
                key={item.id}
                item={completedItemView(item)}
                hue="claude"
                onOpenDiff={() => {}}
                onOpenFile={() => {}}
              />
            ))}
          </div>
        </SessionTargetContext.Provider>
      </EditorPlaceProvider>
    </TooltipProvider>
  </AppProvider>
);
