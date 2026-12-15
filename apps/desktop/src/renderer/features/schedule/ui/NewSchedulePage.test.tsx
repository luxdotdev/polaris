import "../../../test/dom.testing.ts";
import {
  type Schedule,
  ScheduleRule,
  ScheduleTarget,
  SessionId,
  WorkspaceId,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView, type SessionSpec } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { schedulesFromSnapshot } from "../../../store/hostSchedules.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { patchSessionUi, uiKey } from "../../session/state.ts";
import { connectSettings } from "../../settings/store.ts";
import { setEditing } from "../data/editing.ts";
import { fixtureSchedule } from "../preview/fixtures.ts";
import { NewSchedulePage } from "./NewSchedulePage.tsx";

let disconnect: (() => void) | null = null;

afterEach(() => {
  disconnect?.();
  disconnect = null;
  cleanup();
  standInBridge(null);
});

let hosts = 0;

const NOW = new Date("2026-12-10T15:00:00Z");

/** The page on a Host with a ready Claude Code and Schedules; `rows` are in its Host model. */
const mount = async (
  rows: ReadonlyArray<Schedule>,
  draft = "Triage new issues",
  {
    state = "connected",
    sessions = [],
    editing = null,
    codex = false,
  }: {
    readonly state?: "connected" | "offline" | "reconnecting";
    readonly sessions?: ReadonlyArray<SessionSpec>;
    readonly editing?: Schedule["id"] | null;
    /** Codex alone, on a Daemon with `session.daybreak`, its saved default the retired alias. */
    readonly codex?: boolean;
  } = {}
) => {
  hosts += 1;
  const hostKey = `sched-${hosts}`;
  const bridge = installFakeBridge();

  bridge.answerOk("harness.availability", {
    harnesses: [
      {
        harness: codex ? "codex" : "claude",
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

  if (codex) {
    bridge.answerOk("harness.models", {
      harness: "codex",
      models: [
        {
          id: "gpt-6-sol",
          name: "GPT-6-Sol",
          description: null,
          efforts: [],
          defaultEffort: null,
          isDefault: true,
          security: false,
          gate: null,
          daybreak: "available",
        },
      ],
      switchesModel: true,
      backgroundsCommands: false,
      stopsSubagents: false,
      runsShellCommands: false,
      steersAttachments: false,
      access: { daybreak: "granted", cvp: "unknown" },
      fetchedAt: "2026-12-10T00:00:00.000Z",
    });
    // Through the settings bridge, so one another file left connected can't answer instead.
    bridge.answerOk("settings.getSessionDefaults", {
      codex: { model: "gpt-daybreak-blue-latest", effort: null, permissionMode: "supervised" },
    });
  }

  bridge.refuse("settings.get", { code: "Unsupported", message: "not in this test" });

  if (codex) disconnect = connectSettings(polaris());
  bridge.answer("schedules.create", ({ scheduleId }) => ({
    ok: true,
    value: fixtureSchedule(99, { id: scheduleId }),
  }));
  patchSessionUi(uiKey(hostKey, "schedule:webapp"), () => ({ draft }));
  setEditing(hostKey, "webapp", editing);

  const view = hostView(hostKey, state);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...view,
        status: {
          ...view.status,
          capabilities: [
            "harness.availability",
            "schedules",
            ...(codex ? (["session.daybreak"] as const) : []),
          ],
        },
      },
    ],
    hostModels: {
      [hostKey]: {
        ...hostModel([{ id: "webapp", sessions }]),
        schedules: schedulesFromSnapshot(rows),
      },
    },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation,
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
    await Bun.sleep(20);
  });

  return { screen, bridge, navigation };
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

/** Picks the "Weekdays 9:00" preset in the When popover. */
const setWeekdays = async (screen: Awaited<ReturnType<typeof mount>>["screen"]) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId("when"));
    await Bun.sleep(10);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Weekdays 9:00" }));
    await Bun.sleep(10);
  });
};

const agentMade = () =>
  fixtureSchedule(3, {
    message: "Check the deploy finished",
    rule: ScheduleRule.cases.Once.make({ at: "2026-12-10T20:00:00.000Z" }),
    nextFiringAt: "2026-12-10T20:00:00.000Z",
    target: ScheduleTarget.cases.OwnSession.make({ sessionId: SessionId.make("release") }),
  });

test("an agent's schedule into its own session opens that session and never loads to Save", async () => {
  const { screen, bridge, navigation } = await mount([agentMade()], "Triage new issues", {
    sessions: [{ id: "release", state: "idle", title: "Release checklist" }],
  });

  const row = screen.getByRole("button", { name: /Check the deploy finished/ });

  expect(row.textContent).toContain("into Release checklist");

  await act(async () => {
    fireEvent.click(row);
    await Bun.sleep(10);
  });

  expect(navigation.store.getState().sessionId).toBe(SessionId.make("release"));
  expect(send(screen).textContent).toBe("Schedule");

  await setWeekdays(screen);
  await act(async () => {
    fireEvent.click(send(screen));
    await Bun.sleep(10);
  });

  expect(bridge.sent("schedules.change")).toEqual([]);
  expect(bridge.sent("schedules.create")).toHaveLength(1);
});

test("an agent's schedule set for editing from elsewhere isn't loaded either", async () => {
  const own = agentMade();
  const { screen } = await mount([own], "Triage new issues", { editing: own.id });

  expect(send(screen).textContent).toBe("Schedule");
  expect(screen.getByText("New schedule · webapp")).not.toBeNull();
});

test("an offline host can't schedule, and the page says why", async () => {
  const { screen } = await mount([], "Triage new issues", { state: "offline" });

  await setWeekdays(screen);

  expect(send(screen).hasAttribute("disabled")).toBe(true);
  expect(screen.getByTestId("host-state-note").textContent).not.toBe("");
});

test("editing names itself, and New schedule leaves it for a blank one", async () => {
  const saved = fixtureSchedule(1, { message: "Rotate the staging certificates" });
  const { screen } = await mount([saved], "", { editing: saved.id });

  expect(screen.getByText("Editing schedule · webapp")).not.toBeNull();
  expect(send(screen).textContent).toBe("Save");

  await act(async () => {
    fireEvent.click(screen.getByTestId("schedule-new"));
    await Bun.sleep(10);
  });

  expect(screen.getByText("New schedule · webapp")).not.toBeNull();
  expect(send(screen).textContent).toBe("Schedule");
  expect(screen.getByRole("textbox", { name: "Prompt" }).textContent).toBe("");
  expect(screen.queryByTestId("schedule-new")).toBeNull();
});

test("a saved Daybreak default starts a Schedule on GPT-6-Sol without it, and says so", async () => {
  const { screen, bridge } = await mount([], "Audit the auth module", { codex: true });
  const chip = screen.getByTestId("model-picker");

  expect(chip.getAttribute("aria-label")).toContain("GPT-6-Sol");
  expect(chip.getAttribute("aria-label")).not.toContain("Daybreak on");
  expect(screen.getByTestId("daybreak-note").textContent).toBe(
    "Daybreak can't be scheduled yet, so each session starts without it."
  );

  await act(async () => {
    fireEvent.click(chip);
    await Bun.sleep(10);
  });
  expect(screen.queryByTestId("daybreak-toggle")).toBeNull();
  await act(async () => {
    fireEvent.click(chip);
    await Bun.sleep(10);
  });

  await act(async () => {
    fireEvent.click(screen.getByTestId("when"));
    await Bun.sleep(10);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Weekdays 9:00" }));
    await Bun.sleep(10);
  });
  await act(async () => {
    fireEvent.click(send(screen));
    await Bun.sleep(10);
  });

  const [created] = bridge.sent("schedules.create");

  expect(
    Predicate.isTagged(created?.target, "NewSession") ? created.target.start.model : null
  ).toBe("gpt-6-sol");
});
