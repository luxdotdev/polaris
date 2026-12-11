import "../../../test/dom.testing.ts";
import { cleanup, render, screen } from "@testing-library/react";
import { Actor, ScheduleId } from "@polaris/protocol";
import { afterEach, describe, expect, test } from "bun:test";
import { ScheduledCaption, scheduledCaption } from "./scheduledCaption.tsx";

afterEach(() => cleanup());

const NY = "America/New_York";

describe("a scheduled prompt's caption", () => {
  test.each([
    [
      "on the day it was due",
      "2026-12-10T20:00:00.000Z",
      "2026-12-10T20:00:02.000Z",
      "Scheduled for 15:00",
    ],
    [
      "a day late, after the host was off",
      "2026-12-13T14:00:00.000Z",
      "2026-12-14T13:30:00.000Z",
      "Scheduled for Dec 13 at 9:00",
    ],
  ])("%s", (_name, scheduledFor, startedAt, caption) => {
    expect(scheduledCaption(scheduledFor, startedAt, NY)).toBe(caption);
  });

  test("shows only on a Turn a Schedule sent", () => {
    const scheduled = Actor.cases.Schedule.make({
      scheduleId: ScheduleId.make("sch-1"),
      scheduledFor: "2026-12-10T20:00:00.000Z",
    });

    const { rerender } = render(
      <ScheduledCaption actor={scheduled} startedAt="2026-12-10T20:00:02.000Z" />
    );

    expect(screen.getByTestId("scheduled-caption").textContent).toStartWith("Scheduled for");

    rerender(
      <ScheduledCaption actor={Actor.cases.Client.make({})} startedAt="2026-12-10T20:00:02.000Z" />
    );

    expect(screen.queryByTestId("scheduled-caption")).toBeNull();
  });
});
