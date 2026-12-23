import "../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { WorkspaceId } from "@polaris/protocol";
import { Command } from "@polaris/ui";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { RequestOutput, Result } from "../../../shared/api.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { FileFinderResults } from "./FileFinder.tsx";
import type { Scope } from "./scope.ts";
import { WorkspaceSearchResults } from "./WorkspaceSearch.tsx";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

const SCOPE: Scope = {
  hostKey: "studio",
  workspaceId: WorkspaceId.make("ws-finder"),
  root: "/code/atlas",
  name: "atlas",
};

let bridge: FakeBridge;

/** Replies the test gives by hand, per query or pattern. */
type Pending<A> = Map<string, (reply: Result<A>) => void>;

const hold = <A,>(pending: Pending<A>, key: string) =>
  new Promise<Result<A>>((resolve) => void pending.set(key, resolve));

let paths: Pending<RequestOutput<"files.searchPaths">>;

let greps: Pending<RequestOutput<"files.grep">>;

beforeEach(() => {
  localStorage.clear();
  bridge = installFakeBridge();
  paths = new Map();
  greps = new Map();
  bridge.answer("files.searchPaths", (input) => hold(paths, input.query));
  bridge.answer("files.grep", (input) =>
    hold(greps, `${input.pattern}|${input.regex}|${input.caseSensitive}`)
  );
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const mount = (body: "files" | "text") => {
  const store = createStore<AppState>(() => initialState);

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  render(
    <AppProvider value={{ connection, navigation, commands }}>
      <Command shouldFilter={false}>
        {body === "files" ? (
          <FileFinderResults scope={SCOPE} initialQuery="" />
        ) : (
          <WorkspaceSearchResults scope={SCOPE} initial="" />
        )}
      </Command>
    </AppProvider>
  );
};

const page = () => within(document.body);

const type = (testId: string, value: string) =>
  fireEvent.change(page().getByTestId(testId), { target: { value } });

const reply = async <A,>(pending: Pending<A>, key: string, result: Result<A>) => {
  await waitFor(() => expect(pending.has(key)).toBe(true));
  await act(async () => pending.get(key)?.(result));
};

const asked = (pending: ReadonlyMap<string, unknown>, key: string) =>
  waitFor(() => expect(pending.has(key)).toBe(true));

const failure = (message: string) => ({ ok: false, error: { code: "Unknown", message } }) as const;

describe("Go to file while it asks (04-3)", () => {
  const hits = (...found: string[]) => ({
    ok: true as const,
    value: found.map((path) => ({ path: `/code/atlas/${path}`, score: 1 })),
  });

  test("typed text reads Searching until its answer, never 'No files match'", async () => {
    mount("files");
    type("finder-input", "app");

    expect(page().queryByText("No files match")).toBeNull();
    expect(page().getByText("Searching…")).toBeTruthy();
    await reply(paths, "app", hits());
    expect(page().getByText("No files match")).toBeTruthy();
  });

  test("an older query's hits never list under new text", async () => {
    mount("files");
    type("finder-input", "ap");
    await reply(paths, "ap", hits("src/app.ts"));
    expect(page().getAllByTestId("finder-item")).toHaveLength(1);
    type("finder-input", "apx");

    expect(page().queryAllByTestId("finder-item")).toHaveLength(0);
    expect(page().getByText("Searching…")).toBeTruthy();
  });

  test("a failure stays with its own text: cleared, it reads recent files; retyped, Searching", async () => {
    mount("files");
    type("finder-input", "ap");
    await reply(paths, "ap", failure("Can't search studio"));
    expect(page().getByText("Can't search studio")).toBeTruthy();
    type("finder-input", "");
    expect(page().getByText("No recent files")).toBeTruthy();
    type("finder-input", "app");

    expect(page().queryByText("Can't search studio")).toBeNull();
    expect(page().getByText("Searching…")).toBeTruthy();
  });

  test("retrying the exact text that failed reads Searching, then its new answer", async () => {
    mount("files");
    type("finder-input", "ap");
    await reply(paths, "ap", failure("Can't search studio"));
    paths.delete("ap");
    type("finder-input", "");
    type("finder-input", "ap");

    expect(page().queryByText("Can't search studio")).toBeNull();
    expect(page().getByText("Searching…")).toBeTruthy();
    await reply(paths, "ap", hits("src/app.ts"));
    expect(page().getAllByTestId("finder-item")).toHaveLength(1);
  });

  test("an answer for text no longer typed is dropped", async () => {
    mount("files");
    type("finder-input", "a");
    await asked(paths, "a");
    type("finder-input", "ap");
    await asked(paths, "ap");
    type("finder-input", "app");
    await reply(paths, "a", hits("src/a.ts"));

    expect(page().queryAllByTestId("finder-item")).toHaveLength(0);
    await reply(paths, "app", hits("src/apple.ts"));

    const listed = () =>
      page()
        .getAllByTestId("finder-item")
        .map((row) => row.textContent?.startsWith("apple.ts"));

    expect(listed()).toEqual([true]);
    // One that comes after the typed text's own answer doesn't take it away either.
    await reply(paths, "ap", hits("src/app.ts"));
    expect(listed()).toEqual([true]);
  });
});

describe("Find in workspace while it asks (04-4)", () => {
  const matches = (...lines: string[]) => ({
    ok: true as const,
    value: lines.map((text, i) => ({ path: "/code/atlas/src/a.ts", line: i + 1, column: 1, text })),
  });

  test("a typed pattern reads Searching through the settle and the grep, never 'No matches'", async () => {
    mount("text");
    type("search-input", "foo");

    expect(page().queryByText("No matches")).toBeNull();
    expect(page().getByText("Searching…")).toBeTruthy();
    await reply(greps, "foo|false|false", matches());
    expect(page().getByText("No matches")).toBeTruthy();
  });

  test("the last pattern's matches and count go as soon as the pattern changes", async () => {
    mount("text");
    type("search-input", "foo");
    await reply(greps, "foo|false|false", matches("const foo = 1"));
    expect(page().getAllByTestId("search-match")).toHaveLength(1);
    expect(page().getByTestId("search-count").textContent).toBe("1 result in 1 file");
    type("search-input", "food");

    expect(page().queryAllByTestId("search-match")).toHaveLength(0);
    expect(page().queryByTestId("search-count")).toBeNull();
    expect(page().getByText("Searching…")).toBeTruthy();
  });

  test("matches for a pattern no longer typed don't take the typed one's away", async () => {
    mount("text");
    type("search-input", "foo");
    await asked(greps, "foo|false|false");
    type("search-input", "food");
    await reply(greps, "food|false|false", matches("const food = 1"));
    await reply(greps, "foo|false|false", matches("const foo = 1", "foo()"));

    expect(page().getAllByTestId("search-match")).toHaveLength(1);
    expect(page().getByTestId("search-count").textContent).toBe("1 result in 1 file");
  });

  test("a toggle is a new search: the old matches don't stand for it", async () => {
    mount("text");
    type("search-input", "foo");
    await reply(greps, "foo|false|false", matches("const foo = 1"));
    fireEvent.click(page().getByRole("button", { name: /^Regex/ }));

    expect(page().queryAllByTestId("search-match")).toHaveLength(0);
    expect(page().getByText("Searching…")).toBeTruthy();
    await reply(greps, "foo|true|false", matches("const foo = 1", "foo()"));
    expect(page().getAllByTestId("search-match")).toHaveLength(2);
  });

  test("retrying the exact pattern that failed reads Searching, then its new matches", async () => {
    mount("text");
    type("search-input", "foo");
    await reply(greps, "foo|false|false", failure("Can't search studio"));
    greps.delete("foo|false|false");
    type("search-input", "");
    type("search-input", "foo");

    expect(page().queryByText("Can't search studio")).toBeNull();
    expect(page().getByText("Searching…")).toBeTruthy();
    await reply(greps, "foo|false|false", matches("const foo = 1"));
    expect(page().getAllByTestId("search-match")).toHaveLength(1);
  });

  test("a bad regex's error goes when the pattern is fixed", async () => {
    mount("text");
    fireEvent.click(page().getByRole("button", { name: /^Regex/ }));
    type("search-input", "foo(");
    await reply(greps, "foo(|true|false", failure("Unclosed group in foo("));
    expect(page().getByText("Unclosed group in foo(")).toBeTruthy();
    type("search-input", "foo()");

    expect(page().queryByText("Unclosed group in foo(")).toBeNull();
    expect(page().getByText("Searching…")).toBeTruthy();
  });
});
