import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ApprovalRequest, SubagentId } from "@polaris/protocol";
import { subagentMoon } from "@polaris/ui";
import { afterEach, describe, expect, test } from "bun:test";
import { approval } from "../../../store/fixtures.testing.ts";
import { type NoticeInput, notices } from "../model/notices.ts";
import type { TodoList } from "../model/todoList.ts";
import { usageLow } from "../model/usageLow.ts";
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
  test("sits under Working with the item in progress and its count, and opens to the checklist", () => {
    show({ working: true, todo });

    const row = screen.getByTestId("notice-todo");

    expect(row.textContent).toContain("Writing the tests");
    expect(row.textContent).toContain("2 of 3");
    expect(screen.queryByTestId("notice-more")).toBeNull();
    expect(screen.queryByTestId("todo-list")).toBeNull();

    fireEvent.click(within(row).getByTestId("todo-toggle"));

    const list = screen.getByTestId("todo-list");

    expect(list.textContent).toContain("Read the notice strip");
    expect(list.textContent).toContain("Run the checks");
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

describe("usage running low in the notice strip", () => {
  const NOW = Date.parse("2026-12-07T10:00:00.000Z");

  const lowOn = (patch: { usedPercent: number | null; status?: "ok" | "warning" | "reached" }) =>
    usageLow({
      limits: [
        {
          harness: "claude",
          kind: "weekly",
          scope: "Opus",
          windowMinutes: 10_080,
          status: "ok",
          resetsAt: "2026-12-09T10:00:00.000Z",
          observedAt: "2026-12-07T09:00:00.000Z",
          plan: "max",
          weeklyPerSession: null,
          ...patch,
        },
      ],
      harness: "claude",
      model: "opus",
      dismissed: [],
      now: NOW,
    });

  const words = (patch: Parameters<typeof lowOn>[0]) => {
    const low = lowOn(patch);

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

  test("waits behind the context bar's +n and closes until less is left", () => {
    const closed: Array<number | null> = [];
    const low = lowOn({ usedPercent: 93 });

    const { unmount } = show({ contextShare: 0.95, usage: low });

    expect(screen.getByTestId("notice-context")).not.toBeNull();
    expect(screen.queryByTestId("notice-usage")).toBeNull();
    expect(screen.getByTestId("notice-more").textContent).toContain("+1");
    unmount();

    render(
      <NoticeStrip
        harness="claude"
        notices={notices({ ...quiet, usage: low })}
        working={undefined}
        onUnqueue={() => undefined}
        onCompact={null}
        onDismissContext={() => undefined}
        onDismissUsage={(l) => closed.push(l.left)}
        onSwitchModel={() => undefined}
      />
    );

    fireEvent.click(within(screen.getByTestId("notice-usage")).getByLabelText("Close"));
    expect(closed).toEqual([7]);
  });
});
