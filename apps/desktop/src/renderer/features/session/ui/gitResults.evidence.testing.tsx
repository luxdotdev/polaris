/**
 * Evidence for git results in a tool run's summary (ENG-1302): runs folded and open, a lone
 * git command, a long title and a failed chain, through the real `EntryView`. `?theme=light` switches
 * the look; `?width=448` narrows the pane.
 */
import "../../../styles.css";
import "../../../app/slots.tsx";
import { TurnItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { chooseCollapse } from "../model/collapse.ts";
import { completedItemView, type ItemView } from "../model/items.ts";
import { groupItems } from "../model/runs.ts";
import { EntryView } from "./entries.tsx";

const read = (id: string, path: string): ItemView =>
  completedItemView(
    TurnItem.cases.ToolCall.make({
      id,
      name: "Read",
      kind: "read",
      mcp: null,
      input: { file_path: path },
      output: null,
      status: "completed",
    })
  );

const shell = (id: string, command: string, output: string, exitCode = 0): ItemView =>
  completedItemView(
    TurnItem.cases.CommandExecution.make({
      id,
      command,
      cwd: "/work/billing-api",
      output,
      exitCode,
      status: exitCode === 0 ? "completed" : "failed",
    })
  );

const run = (prefix: string) => [
  read(`${prefix}r1`, "src/invoices/export.ts"),
  read(`${prefix}r2`, "src/invoices/totals.ts"),
  shell(`${prefix}t`, "bun test src/invoices", "24 pass\n0 fail"),
  shell(
    `${prefix}g`,
    `git add -A && git commit -m "Add invoice export" && git push -u origin invoice-export`,
    `[invoice-export 1a2b3c4] Add invoice export
 3 files changed, 84 insertions(+), 2 deletions(-)
To github.com:acme/billing-api.git
 * [new branch]      invoice-export -> invoice-export
branch 'invoice-export' set up to track 'origin/invoice-export'.`
  ),
  shell(
    `${prefix}p`,
    `gh pr create --repo acme/billing-api --title "Add invoice export" --body-file /tmp/pr.md`,
    "\nCreating pull request for invoice-export into main in acme/billing-api\n\nhttps://github.com/acme/billing-api/pull/123\n"
  ),
];

chooseCollapse("run:or1", true);

const SECTIONS: ReadonlyArray<readonly [string, ReadonlyArray<ItemView>]> = [
  ["Folded", run("f")],
  ["Open", run("o")],
  [
    "A lone git command, to a remote other than origin",
    [
      shell(
        "u",
        "git push upstream main:release/2.4",
        "To github.com:acme/billing-api.git\n * [new branch]      main -> release/2.4"
      ),
    ],
  ],
  [
    "A long title and branch",
    [
      shell(
        "l",
        `git push -u origin invoice-export-with-rounding-and-currency-totals && gh pr create --title "Export invoices as CSV with rounded totals per currency and a summary row" --fill`,
        `To github.com:acme/billing-api.git
 * [new branch]      invoice-export-with-rounding-and-currency-totals -> invoice-export-with-rounding-and-currency-totals

Creating pull request for invoice-export-with-rounding-and-currency-totals into main in acme/billing-api

https://github.com/acme/billing-api/pull/4821
`
      ),
    ],
  ],
  [
    "A failed chain",
    [
      shell(
        "x",
        `git commit -m "Fix rounding in totals" && git push`,
        `[invoice-export 9f8e7d6] Fix rounding in totals
 1 file changed, 1 insertion(+), 1 deletion(-)
To github.com:acme/billing-api.git
 ! [rejected]        invoice-export -> invoice-export (fetch first)
error: failed to push some refs to 'github.com:acme/billing-api.git'
hint: Updates were rejected because the remote contains work that you do not
hint: have locally. Integrate the remote changes (e.g., 'git pull ...')
hint: before pushing again.`,
        1
      ),
    ],
  ],
];

const params = new URLSearchParams(location.search);

const light = params.get("theme") === "light";

const width = Number(params.get("width") ?? 720);

document.documentElement.dataset.theme = light ? "light" : "dark";

const store = createStore<AppState>(() => ({ ...initialState, theme: light ? "light" : "dark" }));

const connection: Connection = {
  store,
  openSession: () => () => {},
  setDensity: (density) => store.setState({ density }),
  setAppearance: (patch) => store.setState(patch),
};

const root = document.getElementById("root");

if (root === null) throw new Error("no root");

createRoot(root).render(
  <AppProvider
    value={{
      connection,
      navigation: createNavigation({ app: store, storage: null }),
      commands: createCommandRegistry({ platform: "mac" }),
    }}
  >
    <TooltipProvider>
      <div
        className="bg-bg text-text-default flex flex-col gap-4 p-5"
        style={{ width }}
        data-testid="pane"
      >
        {SECTIONS.map(([label, items]) => (
          <div key={label} className="flex flex-col gap-1.5">
            <div className="text-caption text-text-faint">{label}</div>
            {groupItems(items).map((entry, i) => (
              <EntryView key={i} entry={entry} ctx={{ hue: "claude-code", onOpenDiff: () => {} }} />
            ))}
          </div>
        ))}
      </div>
    </TooltipProvider>
  </AppProvider>
);
