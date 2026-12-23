import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ApprovalRequest, ScheduleId, SubagentId } from "@polaris/protocol";
import { subagentMoon } from "@polaris/ui";
import { afterEach, describe, expect, test } from "bun:test";
import { approval } from "../../../store/fixtures.testing.ts";
import { type NoticeInput, notices } from "../model/notices.ts";
import type { TodoList } from "../model/todoList.ts";
import {
  dismissUsage,
  type UsageDismissal,
  type UsageLowInput,
  usageLow,
} from "../model/usageLow.ts";
import { useState } from "react";
import { NoticeStrip, usageWords } from "./NoticeStrip.tsx";

afterEach(() => cleanup());

const todo: TodoList = {
  steps: [
    { text: "Read the notice strip", status: "completed", detail: null },
    { text: "Write the tests", status: "in-progress", detail: "Writing the tests" },
    { text: "Run the checks", status: "pending", detail: null },
  ],
  current: 1,
  label: "Writing the tests",
  count: "2 of 3",
  done: 1,
};

const quiet: NoticeInput = {
  approvals: [],
  working: false,
  todo: null,
  outbox: [],
  contextShare: null,
  contextDismissedAt: null,
  limited: false,
  resetsAt: null,
};

const show = (patch: Partial<NoticeInput>) =>
  render(
    <NoticeStrip
      harness="claude"
      notices={notices({ ...quiet, ...patch })}
      working={patch.working === true ? { elapsed: "1m 12s", onStop: () => undefined } : undefined}
      onUnqueue={() => undefined}
      onCompact={null}
      onDismissContext={() => undefined}
      onSwitchModel={() => undefined}
    />
  );

describe("the todo list in the notice strip", () => {
  test("the working line reads the item in progress and its count, and opens the checklist", () => {
    show({ working: true, todo });

    const strip = screen.getByTestId("notice-strip");
    const line = within(strip).getByTestId("notice-todo");

    expect(line.textContent).toContain("Writing the tests");
    expect(line.textContent).toContain("· 2 of 3");
    expect(line.textContent).toContain("1m 12s");
    expect(line.textContent).not.toContain("is working");
    expect(within(line).getByText("Stop")).not.toBeNull();
    expect(strip.children).toHaveLength(1);
    expect(screen.queryByTestId("todo-list")).toBeNull();

    fireEvent.click(within(line).getByTestId("todo-toggle"));

    const list = screen.getByTestId("todo-list");

    expect(strip.contains(list)).toBe(false);
    expect(list.textContent).toContain("Read the notice strip");
    expect(list.textContent).toContain("Run the checks");
  });

  test("the keyboard opens an overflowing checklist, scrolls it to its last item, and Escape returns to the line", async () => {
    const steps = Array.from({ length: 40 }, (_, n) => ({
      text: `Step ${n + 1} of the long synthetic list`,
      status:
        n < 20
          ? ("completed" as const)
          : n === 20
            ? ("in-progress" as const)
            : ("pending" as const),
      detail: null,
    }));

    let stops = 0;

    render(
      <NoticeStrip
        harness="claude"
        notices={notices({
          ...quiet,
          working: true,
          todo: { ...todo, steps, current: 20, count: "21 of 40" },
        })}
        working={{ elapsed: "1m 12s", onStop: () => (stops += 1) }}
        onUnqueue={() => undefined}
        onCompact={null}
        onDismissContext={() => undefined}
        onSwitchModel={() => undefined}
      />
    );

    const toggle = screen.getByTestId("todo-toggle");

    toggle.focus();
    fireEvent.click(toggle);

    const list = screen.getByRole("dialog", { name: "To-do list, 21 of 40" });

    expect(list.contains(document.activeElement)).toBe(true);
    Object.defineProperty(list, "clientHeight", { configurable: true, value: 611 });
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: 1388 });

    fireEvent.keyDown(document.activeElement ?? list, { key: "PageDown" });
    expect(list.scrollTop).toBe(571);
    fireEvent.keyDown(document.activeElement ?? list, { key: "PageDown" });
    fireEvent.keyDown(document.activeElement ?? list, { key: "ArrowDown" });
    expect(list.scrollTop).toBe(1388 - 611);
    fireEvent.keyDown(document.activeElement ?? list, { key: "Home" });
    expect(list.scrollTop).toBe(0);

    fireEvent.keyDown(document.activeElement ?? list, { key: "Escape" });

    expect(screen.queryByTestId("todo-list")).toBeNull();
    // A boolean: bun's diff of a DOM node dumps the whole document, seconds per poll.
    await waitFor(() => expect(document.activeElement === toggle).toBe(true));
    expect(stops).toBe(0);
  });

  test("hovering the line shows the whole item in progress", () => {
    const label = "Rewrite the synthetic importer so every long field survives a narrow window";

    show({ working: true, todo: { ...todo, label } });

    expect(screen.getByTestId("todo-toggle").getAttribute("title")).toBe(label);
  });

  test("waits behind an approval's +n", () => {
    show({ approvals: [approval], todo });

    expect(screen.getByTestId("notice-approval")).not.toBeNull();
    expect(screen.queryByTestId("notice-todo")).toBeNull();
    expect(screen.getByTestId("notice-more").textContent).toContain("+1");
  });
});

describe("an approval in the notice strip", () => {
  test("a Subagent's request says a subagent asks, with its moon", () => {
    const asked = ApprovalRequest.make({
      id: approval.id,
      sessionId: approval.sessionId,
      turnId: approval.turnId,
      kind: "command",
      subagentId: SubagentId.make("sub-2"),
      title: approval.title,
      detail: null,
      options: [],
      openedAt: approval.openedAt,
    });

    show({
      approvals: [asked],
      subagents: [
        { id: "sub-1", index: 0 },
        { id: "sub-2", index: 1 },
      ],
    });

    const row = screen.getByTestId("notice-approval");

    expect(row.textContent).toContain("A subagent wants to run");
    expect(row.querySelector("[data-slot=celestial]")?.getAttribute("data-body")).toBe(
      subagentMoon(1)
    );
  });

  test("the lead's own request names the Harness, with no moon", () => {
    show({ approvals: [approval], subagents: [{ id: "sub-1", index: 0 }] });

    const row = screen.getByTestId("notice-approval");

    expect(row.textContent).toContain("Claude Code wants to run");
    expect(row.querySelector("[data-slot=celestial]")).toBeNull();
  });
});

type Limit = UsageLowInput["limits"][number];

const NOW = Date.parse("2026-12-07T10:00:00.000Z");

const window_ = (patch: Partial<Limit>): Limit => ({
  provider: "claude",
  account: null,
  source: "harness",
  harness: "claude",
  kind: "weekly",
  scope: "Opus",
  windowMinutes: 10_080,
  usedPercent: 92,
  status: "ok",
  resetsAt: "2026-12-09T10:00:00.000Z",
  observedAt: "2026-12-07T09:00:00.000Z",
  plan: "max",
  weeklyPerSession: null,
  ...patch,
});

/** The composer's part in it: closes kept in state, as `SessionComposer` keeps them. */
const Strip = (props: {
  readonly limits: ReadonlyArray<Limit>;
  readonly now?: number;
  readonly contextShare?: number;
}) => {
  const [dismissed, setDismissed] = useState<ReadonlyArray<UsageDismissal>>([]);
  const now = props.now ?? NOW;

  const low = usageLow({
    limits: props.limits,
    plans: [],
    hostKey: "studio",
    harness: "claude",
    model: "opus",
    dismissed,
    now,
  });

  return (
    <NoticeStrip
      harness="claude"
      notices={notices({ ...quiet, contextShare: props.contextShare ?? null, usage: low })}
      working={undefined}
      onUnqueue={() => undefined}
      onCompact={null}
      onDismissContext={() => undefined}
      onDismissUsage={(l) => setDismissed((d) => dismissUsage(d, l, "studio"))}
      onSwitchModel={() => undefined}
      now={now}
    />
  );
};

const usageRow = () => screen.getByTestId("notice-usage");

describe("usage running low in the notice strip", () => {
  const words = (patch: Partial<Limit>) => {
    const low = usageLow({
      limits: [window_(patch)],
      plans: [],
      hostKey: "studio",
      harness: "claude",
      model: "opus",
      dismissed: [],
      now: NOW,
    });

    return low === null ? null : usageWords(low, NOW);
  };

  test("says what's left, the window and its reset", () => {
    expect(words({ usedPercent: 92 })).toEqual({
      title: "Usage 8% left",
      detail: "Weekly (Opus) · resets in 2d",
    });
  });

  test("a status-only warning and a reached window say so in words", () => {
    expect(words({ usedPercent: null, status: "warning" })?.title).toBe(
      "Near the weekly (Opus) limit"
    );
    expect(words({ usedPercent: 100 })).toEqual({
      title: "Weekly (Opus) limit reached",
      detail: "resets in 2d",
    });
  });

  test("a status-only warning draws a dial, not a meter", () => {
    render(<Strip limits={[window_({ usedPercent: null, status: "warning" })]} />);

    expect(within(usageRow()).getByTestId("usage-status-glyph")).not.toBeNull();
    expect(usageRow().querySelector("[data-slot='context-ring']")).toBeNull();
  });

  test("waits behind the context bar, and +1 opens it under the bar", () => {
    render(<Strip limits={[window_({ usedPercent: 93 })]} contextShare={0.95} />);

    expect(screen.queryByTestId("notice-usage")).toBeNull();
    fireEvent.click(screen.getByTestId("notice-more"));

    expect(screen.getByTestId("notice-context")).not.toBeNull();
    expect(usageRow().textContent).toContain("Usage 7% left");
  });

  test("closing one window shows the next one low", () => {
    render(
      <Strip
        limits={[
          window_({ kind: "five-hour", scope: null, usedPercent: 93 }),
          window_({ usedPercent: 92 }),
        ]}
      />
    );

    expect(usageRow().textContent).toContain("5-hour");
    fireEvent.click(within(usageRow()).getByLabelText("Close"));

    expect(usageRow().textContent).toContain("Weekly (Opus)");
    fireEvent.click(within(usageRow()).getByLabelText("Close"));

    expect(screen.queryByTestId("notice-strip")).toBeNull();
  });

  test("a closed warning returns in the window's next cycle", () => {
    const before = [window_({ usedPercent: 95 })];
    const { rerender } = render(<Strip limits={before} />);

    fireEvent.click(within(usageRow()).getByLabelText("Close"));
    expect(screen.queryByTestId("notice-usage")).toBeNull();

    const next = [window_({ usedPercent: 95, resetsAt: "2026-12-16T10:00:00.000Z" })];

    rerender(<Strip limits={next} now={Date.parse("2026-12-09T10:00:00.000Z")} />);
    expect(usageRow().textContent).toContain("Usage 5% left");
  });

  test("a reached window has Switch model and no close", () => {
    render(<Strip limits={[window_({ usedPercent: 100 })]} />);

    expect(within(usageRow()).getByText("Switch model")).not.toBeNull();
    expect(within(usageRow()).queryByLabelText("Close")).toBeNull();
  });
});

describe("the scheduled row", () => {
  const entries = [
    {
      id: ScheduleId.make("sch-1"),
      label: "Today 15:00",
      message: "Check the deploy finished",
      repeats: false,
      nextFiringAt: "2026-12-10T20:00:00.000Z",
      zone: "America/New_York",
    },
    {
      id: ScheduleId.make("sch-2"),
      label: "Weekdays 9:00",
      message: "Summarize overnight failures",
      repeats: true,
      nextFiringAt: "2026-12-11T14:00:00.000Z",
      zone: "America/New_York",
    },
  ];

  const show = (cancelled: Array<string>) =>
    render(
      <NoticeStrip
        harness="claude"
        notices={notices({ ...quiet, scheduled: { entries, next: "next today at 15:00" } })}
        onUnqueue={() => undefined}
        working={undefined}
        onCancelSchedule={(id) => cancelled.push(id)}
        onCompact={null}
        onDismissContext={() => undefined}
        onSwitchModel={() => undefined}
      />
    );

  test("reads the count and the next time, and a Once's cancel cancels at once", () => {
    const cancelled: Array<string> = [];

    show(cancelled);

    expect(screen.getByTestId("notice-scheduled").textContent).toContain(
      "2 scheduled· next today at 15:00"
    );
    expect(screen.queryByTestId("scheduled-turns")).toBeNull();

    fireEvent.click(screen.getByTestId("notice-more"));
    fireEvent.click(screen.getByLabelText("Cancel the schedule “Today 15:00”"));

    expect(screen.getByTestId("scheduled-turns").textContent).toContain(
      "Summarize overnight failures"
    );
    expect(cancelled).toEqual(["sch-1"]);
  });

  test("a repeating schedule's cancel asks in place, and only the confirm deletes it", () => {
    const cancelled: Array<string> = [];

    show(cancelled);
    fireEvent.click(screen.getByTestId("notice-more"));
    fireEvent.click(screen.getByLabelText("Cancel the schedule “Weekdays 9:00”"));

    expect(cancelled).toEqual([]);
    expect(screen.getByRole("alertdialog").textContent).toContain("Delete “Weekdays 9:00”?");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(cancelled).toEqual([]);

    fireEvent.click(screen.getByLabelText("Cancel the schedule “Weekdays 9:00”"));
    fireEvent.click(screen.getByRole("button", { name: "Delete schedule" }));
    expect(cancelled).toEqual(["sch-2"]);
  });
});
