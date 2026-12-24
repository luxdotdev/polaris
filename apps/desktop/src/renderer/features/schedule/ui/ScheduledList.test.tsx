import "../../../test/dom.testing.ts";
import type { Schedule } from "@polaris/protocol";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { fixtureSchedule } from "../preview/fixtures.ts";
import { ScheduledList } from "./ScheduledList.tsx";

afterEach(() => cleanup());

const NOW = new Date("2026-12-10T15:00:00Z");

const show = (schedules: ReadonlyArray<Schedule>) => {
  const calls: Array<[string, Schedule["id"]]> = [];
  const call = (name: string) => (s: Schedule) => calls.push([name, s.id]);

  render(
    <ScheduledList
      workspaceName="webapp"
      schedules={schedules}
      editing={null}
      now={NOW}
      onEdit={call("edit")}
      onOpenSession={call("open")}
      sessionTitle={() => "Release checklist"}
      onRunNow={call("run")}
      onPause={call("pause")}
      onResume={call("resume")}
      onDelete={call("delete")}
    />
  );

  return calls;
};

const openMenu = () =>
  act(() => {
    fireEvent.pointerDown(screen.getByLabelText("Schedule actions"), {
      button: 0,
      pointerType: "mouse",
    });
  });

const deleteFromMenu = () => {
  openMenu();
  act(() => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
  });
};

test("Delete asks in place, naming the rule; Cancel keeps it, and only the confirm deletes", () => {
  const schedule = fixtureSchedule(1);
  const calls = show([schedule]);

  deleteFromMenu();

  const confirm = screen.getByRole("alertdialog");

  expect(confirm.textContent).toContain("Delete “Weekdays 9:00”?");
  expect(calls).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getAllByTestId("schedule-row")).toHaveLength(1);

  deleteFromMenu();
  fireEvent.click(screen.getByRole("button", { name: "Delete schedule" }));

  expect(calls).toEqual([["delete", schedule.id]]);
});

test("a paused row says why and offers Resume in reach", () => {
  const paused = fixtureSchedule(2, {
    state: "paused",
    pauseReason: "failures",
    nextFiringAt: null,
  });

  const calls = show([fixtureSchedule(1), paused]);

  const [, row] = screen.getAllByTestId("schedule-row");

  expect(row?.querySelector("[data-testid=schedule-lane]")?.textContent).toBe(
    "paused · 3 firings failed"
  );

  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  expect(calls).toEqual([["resume", paused.id]]);
});

test.each(["requested", "failures", "target", "invalid"] as const)(
  "the user can keep a Schedule paused for %s, so an agent can't resume it",
  (pauseReason) => {
    const paused = fixtureSchedule(1, { state: "paused", pauseReason, nextFiringAt: null });
    const calls = show([paused]);

    openMenu();
    act(() => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Keep paused" }));
    });

    expect(calls).toEqual([["pause", paused.id]]);
  }
);

test("one the user paused already offers only Resume", () => {
  show([fixtureSchedule(1, { state: "paused", pauseReason: "user", nextFiringAt: null })]);
  openMenu();

  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Run now",
    "Resume",
    "Delete…",
  ]);
});
