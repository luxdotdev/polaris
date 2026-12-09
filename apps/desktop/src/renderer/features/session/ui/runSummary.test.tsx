import "../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeAll, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { standInBridge } from "../../bridge.ts";
import type { ItemView } from "../model/items.ts";
import { groupItems } from "../model/runs.ts";
import { EntryView } from "./entries.tsx";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const shell = (id: string, command: string, output: string, exitCode = 0): ItemView => ({
  kind: "command",
  id,
  live: false,
  command,
  output,
  exitCode,
  status: exitCode === 0 ? "completed" : "failed",
});

const opened = (): Array<unknown> => {
  const requests: Array<unknown> = [];

  standInBridge({
    request: (method, input) => {
      requests.push([method, input]);

      // SAFETY: shell.openExternal is the only method the link calls; its answer is unread.
      return Promise.resolve({ ok: true, value: null }) as never;
    },
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  });

  return requests;
};

const ctx = { hue: "claude", onOpenDiff: () => {} } as const;

const entryOf = (items: ReadonlyArray<ItemView>) => {
  const [entry] = groupItems(items);

  if (entry === undefined) throw new Error("no entry");

  return entry;
};

test("the PR title and number link to the PR, and a click there leaves the run folded", () => {
  const requests = opened();

  const entry = entryOf([
    shell("t", "bun test", "ok"),
    shell(
      "g",
      `git commit -m "Add invoice export" && gh pr create -R acme/billing-api --title "Add invoice export" --fill`,
      "[invoice-export 1a2b3c4] Add invoice export\n\nCreating pull request for invoice-export into main in acme/billing-api\n\nhttps://github.com/acme/billing-api/pull/123\n"
    ),
  ]);

  const { getByRole, getByTestId } = render(<EntryView entry={entry} ctx={ctx} />);

  const toggle = getByRole("button", {
    name: "Ran 1 command, committed 1a2b3c4, opened Add invoice export #123",
  });

  const link = getByTestId("pr-link");

  expect(link.textContent).toBe("Add invoice export #123");
  expect(link.querySelector("svg")).not.toBeNull();
  // The number sits outside the title's truncation; the tooltip names the PR in full.
  expect(getByTestId("pr-number").textContent).toBe(" #123");
  expect(link.getAttribute("title")).toBe("Add invoice export #123 · acme/billing-api");
  fireEvent.click(link);
  expect(requests).toEqual([
    ["shell.openExternal", { url: "https://github.com/acme/billing-api/pull/123" }],
  ]);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
});

test("a failed chain says what succeeded above the command, whose error stays open", () => {
  opened();

  const failed = shell(
    "f",
    "git commit -m 'Fix rounding' && git push",
    "[invoice-export 9f8e7d6] Fix rounding\nTo github.com:acme/billing-api.git\n ! [rejected]        invoice-export -> invoice-export (fetch first)\nerror: failed to push some refs",
    1
  );

  const { getByTestId, queryByText } = render(
    <EntryView entry={{ kind: "item", item: failed }} ctx={ctx} />
  );

  expect(getByTestId("git-succeeded").textContent).toBe("Committed 9f8e7d6");
  expect(queryByText(/failed to push some refs/)).not.toBeNull();
});
