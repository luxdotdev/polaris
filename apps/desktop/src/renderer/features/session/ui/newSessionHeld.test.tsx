import "../../../test/dom.testing.ts";
import { type Command, type PermissionMode, WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Predicate } from "effect";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { refreshAvailability } from "../../harness/live.ts";
import { clearStarting } from "../starting.ts";
import { patchSessionUi, uiKey } from "../state.ts";
import { NewSessionPage } from "./NewSessionPage.tsx";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
  clearStarting();
});

const MODES: ReadonlyArray<PermissionMode> = ["supervised", "auto-edits", "auto"];

const probe = (harness: string, status: "ready" | "unknown" = "ready") => ({
  harness,
  status,
  version: status === "ready" ? "2.1.300" : null,
  minVersion: "2.0.0",
  signInKind: null,
  olderThanTested: null,
  detail: null,
  signInArgv: null,
  permissionModes: MODES,
});

const report = (claude: "ready" | "unknown" = "ready") => ({
  harnesses: [probe("claude", claude), probe("codex"), probe("cursor"), probe("opencode")],
  checkedAt: "2026-12-04T00:00:00.000Z",
});

const at = (minute: number) => `2026-12-04T10:${String(minute).padStart(2, "0")}:00.000Z`;

let hosts = 0;

/** A Host with four ready Harnesses, last used in the order Claude Code, Codex, Cursor. */
const setUp = () => {
  hosts += 1;
  const hostKey = `held-${hosts}`;
  const bridge = installFakeBridge();

  bridge.answerOk("harness.availability", report());
  bridge.answer("harness.models", () => new Promise(() => undefined));
  bridge.answerOk("dispatch", { sequence: null });
  bridge.refuse("settings.get", { code: "Unsupported", message: "not in this test" });

  const view = hostView(hostKey);

  /** The Host's sessions, each Harness's at the minute it last did something. */
  const modelWith = (minutes: Readonly<Record<string, number>>) => {
    const model = hostModel([
      { id: "app", sessions: Object.keys(minutes).map((id) => ({ id, state: "working" })) },
    ]);

    return {
      ...model,
      sessions: new Map(
        [...model.sessions].map(([id, entry]) => [
          id,
          {
            ...entry,
            session: { ...entry.session, harness: `${id}`, updatedAt: at(minutes[id] ?? 0) },
          },
        ])
      ),
    };
  };

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: ["harness.availability"] } }],
    hostModels: { [hostKey]: modelWith({ claude: 30, codex: 20, cursor: 10 }) },
  }));

  const settle = () => act(() => drained());

  const open = async () => {
    const page = render(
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
          <NewSessionPage
            hostKey={hostKey}
            workspaceId={WorkspaceId.make("app")}
            onStarted={() => undefined}
          />
        </TooltipProvider>
      </AppProvider>
    );

    await settle();

    const cards = () =>
      page
        .getAllByRole("radio")
        .map((card) => (card.dataset["testid"] ?? "").replace("harness-", ""))
        .filter((id) => id !== "fork");

    return {
      ...page,
      cards,
      chosen: () =>
        page
          .getAllByRole("radio", { checked: true })
          .map((card) => (card.dataset["testid"] ?? "").replace("harness-", "")),
      pick: async (harness: string) => {
        fireEvent.click(page.getByTestId(`harness-${harness}`));
        await settle();
      },
      send: async () => {
        fireEvent.click(page.getByRole("button", { name: "Send" }));
        await settle();
      },
    };
  };

  return {
    hostKey,
    bridge,
    open,
    /** The Host's snapshot, sessions included, hasn't arrived. */
    awaitSnapshot: () => store.setState({ hostModels: {} }),
    type: (draft: string) =>
      act(() => patchSessionUi(uiKey(hostKey, "new:app"), () => ({ draft }))),
    work: (minutes: Readonly<Record<string, number>>) =>
      act(() => store.setState({ hostModels: { [hostKey]: modelWith(minutes) } })),
    started: () =>
      bridge
        .sent("dispatch")
        .flatMap(({ command }: { readonly command: Command }) =>
          Predicate.isTagged(command, "StartSession") ? [command.harness] : []
        ),
  };
};

test("agents working on other Harnesses never move the default, nor the cards", async () => {
  const host = setUp();
  const page = await host.open();

  expect(page.chosen()).toEqual(["claude"]);
  expect(page.cards()).toEqual(["claude", "codex", "cursor"]);

  host.work({ claude: 30, codex: 20, cursor: 45, opencode: 50 });

  expect(page.chosen()).toEqual(["claude"]);
  expect(page.cards()).toEqual(["claude", "codex", "cursor"]);
});

test("a probe that can't answer for the default leaves it chosen", async () => {
  const host = setUp();
  const page = await host.open();

  host.bridge.answerOk("harness.availability", report("unknown"));
  // No refusal: the report that says "unknown" is in.
  expect(await act(() => refreshAvailability(host.hostKey))).toBeNull();

  expect(page.chosen()).toEqual(["claude"]);
});

test("the default waits for the Host's sessions, so the first report can't settle it early", async () => {
  const host = setUp();

  host.awaitSnapshot();
  const page = await host.open();

  host.work({ claude: 10, codex: 40 });

  expect(page.chosen()).toEqual(["codex"]);
});

test("a picked Harness is still chosen after leaving the page and coming back", async () => {
  const host = setUp();
  const page = await host.open();

  await page.pick("codex");
  page.unmount();

  expect((await host.open()).chosen()).toEqual(["codex"]);
});

test("a draft comes back on the Harness it was written for, though another was used since", async () => {
  const host = setUp();
  const page = await host.open();

  host.type("Fix the parser");
  page.unmount();
  host.work({ claude: 30, codex: 50, cursor: 10 });

  expect((await host.open()).chosen()).toEqual(["claude"]);
});

test("a page left untouched opens on the most recently used Harness next time", async () => {
  const host = setUp();

  (await host.open()).unmount();
  host.work({ claude: 30, codex: 50, cursor: 10 });

  expect((await host.open()).chosen()).toEqual(["codex"]);
});

test("sending uses the picked Harness and drops the pick: the next page starts from the default", async () => {
  const host = setUp();
  const page = await host.open();

  await page.pick("cursor");
  host.type("Fix the parser");
  await page.send();
  expect(host.started()).toEqual(["cursor"]);
  page.unmount();

  expect((await host.open()).chosen()).toEqual(["claude"]);
});
