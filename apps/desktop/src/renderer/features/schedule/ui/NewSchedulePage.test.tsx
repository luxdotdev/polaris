import "../../../test/dom.testing.ts";
import { type Schedule, WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { patchSessionUi, uiKey } from "../../session/state.ts";
import { schedulesStore } from "../data/feed.ts";
import { fixtureSchedule } from "../preview/fixtures.ts";
import { NewSchedulePage } from "./NewSchedulePage.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
  schedulesStore.setState({ byHost: {} });
});

let hosts = 0;

const NOW = new Date("2026-12-10T15:00:00Z");

/** The page on a Host with a ready Claude Code and Schedules; `rows` arrive on its watch. */
const mount = async (rows: ReadonlyArray<Schedule>, draft = "Triage new issues") => {
  hosts += 1;
  const hostKey = `sched-${hosts}`;
  const bridge = installFakeBridge();

  bridge.answerOk("harness.availability", {
    harnesses: [
      {
        harness: "claude",
        status: "ready",
        version: "3.0.0",
        minVersion: "2.0.0",
        signInKind: null,
        olderThanTested: null,
        detail: null,
        signInArgv: ["claude", "login"],
        permissionModes: ["supervised", "auto-edits", "auto"],
      },
    ],
    checkedAt: "2026-12-10T00:00:00.000Z",
  });
  bridge.refuse("harness.models", { code: "Unsupported", message: "not in this test" });
  bridge.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  bridge.answer("schedules.create", ({ scheduleId }) => ({
    ok: true,
    value: fixtureSchedule(99, { id: scheduleId }),
  }));
  patchSessionUi(uiKey(hostKey, "schedule:webapp"), () => ({ draft }));

  const view = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      { ...view, status: { ...view.status, capabilities: ["harness.availability", "schedules"] } },
    ],
    hostModels: { [hostKey]: hostModel([{ id: "webapp" }]) },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <NewSchedulePage
          hostKey={hostKey}
          workspaceId={WorkspaceId.make("webapp")}
          now={() => NOW}
        />
      </TooltipProvider>
    </AppProvider>
  );

  await act(async () => {
    for (const feed of bridge.feeds("schedules.watch")) feed.listener.items([rows]);
    await Bun.sleep(20);
  });

  return { screen, bridge };
};

const send = (screen: Awaited<ReturnType<typeof mount>>["screen"]) =>
  screen.getByTestId("composer-send");

test("Schedule stays disabled with a message until a time is set, then saves that rule", async () => {
  const { screen, bridge } = await mount([]);

  expect(send(screen).textContent).toBe("Schedule");
  expect(send(screen).hasAttribute("disabled")).toBe(true);
  expect(screen.getByTestId("when").textContent).toBe("at a time you pick");

  await act(async () => {
    fireEvent.click(screen.getByTestId("when"));
    await Bun.sleep(10);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Weekdays 9:00" }));
    await Bun.sleep(10);
  });

  expect(screen.getByTestId("when").textContent).toBe("every weekday at 9:00");
  expect(send(screen).hasAttribute("disabled")).toBe(false);

  await act(async () => {
    fireEvent.click(send(screen));
    await Bun.sleep(10);
  });

  const [created] = bridge.sent("schedules.create");

  expect(created?.message).toBe("Triage new issues");
  expect(Predicate.isTagged(created?.rule, "Cron") ? created.rule.expression : null).toBe(
    "0 9 * * 1-5"
  );
});

test("with no Schedules in the Workspace there is no list", async () => {
  const { screen } = await mount([]);

  expect(screen.queryByTestId("scheduled-list")).toBeNull();
});

test("the list shows a paused row as paused, and a click loads the row to Save", async () => {
  const paused = fixtureSchedule(2, {
    message: "Rotate the staging certificates",
    state: "paused",
    pauseReason: "requested",
    nextFiringAt: null,
  });

  const { screen } = await mount([fixtureSchedule(1), paused]);

  const list = screen.getByTestId("scheduled-list");

  expect(list.textContent).toContain("Scheduled in webapp");

  const rows = screen.getAllByTestId("schedule-row");
  const pausedRow = rows.find((row) => row.dataset["state"] === "paused");

  expect(pausedRow?.textContent).toContain("paused");

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Rotate the staging certificates/ }));
    await Bun.sleep(10);
  });

  expect(send(screen).textContent).toBe("Save");
  expect(screen.getByRole("textbox", { name: "Prompt" }).textContent).toContain(
    "Rotate the staging certificates"
  );
});
