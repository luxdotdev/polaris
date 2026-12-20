import "../../../test/dom.testing.ts";
import { ScheduleRule, Starter } from "@polaris/protocol";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, jest, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { schedulesFromSnapshot } from "../../../store/hostSchedules.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { hostModel } from "../../../routes/fixtures.testing.ts";
import { fixtureSchedule } from "../preview/fixtures.ts";
import { ScheduleLine } from "./ScheduleLine.tsx";

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

test("a session's rule follows the clock past midnight rather than the moment it mounted", () => {
  // 23:59 on Dec 9 in New York; the Schedule runs once at 15:00 on Dec 10.
  jest.useFakeTimers({ now: Date.parse("2026-12-10T04:59:00.000Z") });

  const schedule = fixtureSchedule(1, {
    rule: ScheduleRule.cases.Once.make({ at: "2026-12-10T20:00:00.000Z" }),
    nextFiringAt: "2026-12-10T20:00:00.000Z",
  });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hostModels: {
      studio: { ...hostModel([{ id: "webapp" }]), schedules: schedulesFromSnapshot([schedule]) },
    },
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
      <ScheduleLine
        hostKey="studio"
        starter={Starter.cases.Schedule.make({ scheduleId: schedule.id })}
      >
        Idle
      </ScheduleLine>
    </AppProvider>
  );

  expect(screen.getByTestId("row-schedule").textContent).toContain("Tomorrow 15:00");

  act(() => {
    jest.advanceTimersByTime(2 * 60_000);
  });

  expect(screen.getByTestId("row-schedule").textContent).toContain("Today 15:00");
});
