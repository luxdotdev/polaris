import { ApprovalRequest, RequestId, ScheduleId, SessionId, TurnId } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { FIXTURE_DATA_APPROVAL } from "../../data/preview/fixtures.ts";
import { approvalNotice, type Notice, type NoticeInput, notices, stripLayout } from "./notices.ts";
import { type Outgoing, queuedOutgoing } from "./outbox.ts";
import { usageLow } from "./usageLow.ts";

const request = new ApprovalRequest({
  id: RequestId.make("r1"),
  sessionId: SessionId.make("s1"),
  turnId: TurnId.make("t1"),
  kind: "command",
  title: "Run cargo build",
  detail: "cargo build --release",
  options: [],
  openedAt: "2026-10-28T00:00:00.000Z",
});

const quiet: NoticeInput = {
  approvals: [],
  working: false,
  todo: null,
  outbox: [],
  contextShare: 0.17,
  contextDismissedAt: null,
  limited: false,
  resetsAt: null,
};

const usage = usageLow({
  plans: [],
  limits: [
    {
      provider: "claude",
      account: null,
      source: "harness",
      harness: "claude",
      kind: "weekly",
      scope: null,
      windowMinutes: 10_080,
      usedPercent: 94,
      status: "warning",
      resetsAt: null,
      observedAt: "2026-12-07T09:00:00.000Z",
      plan: "max",
      weeklyPerSession: null,
    },
  ],
  hostKey: "studio",
  harness: "claude",
  model: "opus",
  dismissed: [],
  now: Date.parse("2026-12-07T09:30:00.000Z"),
});

const kinds = (patch: Partial<NoticeInput>) => notices({ ...quiet, ...patch }).map((n) => n.kind);

describe("the composer's notice strip", () => {
  test("is empty when there is nothing to know", () => {
    expect(kinds({})).toEqual([]);
  });

  test.each<[boolean, Array<Notice["kind"]>]>([
    [true, ["approval", "working", "queued", "scheduled", "context", "usage", "fanout"]],
    [false, ["approval", "todo", "queued", "scheduled", "context", "usage", "fanout"]],
  ])(
    "ranks approval, working (or the todo list), queued, scheduled, context, usage, fan-out",
    (on, order) => {
      expect(
        kinds({
          usage,
          fanOut: 3,
          contextShare: 0.91,
          outbox: [queuedOutgoing("then open a pull request", [])],
          scheduled: {
            entries: [
              {
                id: ScheduleId.make("sch-1"),
                label: "Today 15:00",
                message: "Check the deploy",
                repeats: false,
                nextFiringAt: "2026-12-10T20:00:00.000Z",
                zone: "America/New_York",
              },
            ],
            next: "next today at 15:00",
          },
          todo: {
            steps: [{ text: "Run the checks", status: "in-progress", detail: null }],
            current: 0,
            label: "Run the checks",
            count: "1 of 1",
            done: 0,
          },
          working: on,
          approvals: [request],
        })
      ).toEqual(order);
    }
  );

  test("limited takes usage low's place, since it already says the limit is reached", () => {
    expect(kinds({ usage, contextShare: 0.91, limited: true })).toEqual(["context", "limited"]);
  });

  test("shows one row at a time: usage low waits behind the context bar", () => {
    const layout = stripLayout(notices({ ...quiet, usage, contextShare: 0.95 }));

    expect(layout.shown.map((n) => n.kind)).toEqual(["context"]);
    expect(layout.behind.map((n) => n.kind)).toEqual(["usage"]);
  });

  test("counts only follow-ups still waiting, not steers or ones already sent", () => {
    const sent: Outgoing = { ...queuedOutgoing("sent one", []), status: "sent" };
    const steer: Outgoing = { ...queuedOutgoing("a steer", []), kind: "steer" };
    const waiting = queuedOutgoing("waiting one", []);
    const [queued] = notices({ ...quiet, outbox: [sent, steer, waiting] });

    expect(queued).toEqual({ kind: "queued", entries: [waiting] });
  });

  test("context shows from 85% and, once closed, again only when it grows", () => {
    expect(kinds({ contextShare: 0.84 })).toEqual([]);
    expect(kinds({ contextShare: 0.85 })).toEqual(["context"]);
    expect(kinds({ contextShare: 0.9, contextDismissedAt: 0.9 })).toEqual([]);
    expect(kinds({ contextShare: 0.93, contextDismissedAt: 0.9 })).toEqual(["context"]);
    expect(kinds({ contextShare: null })).toEqual([]);
  });
});

describe("an approval in the strip", () => {
  const asking = (kind: ApprovalRequest["kind"], detail: string | null, commandText?: string) =>
    new ApprovalRequest({
      id: request.id,
      sessionId: request.sessionId,
      turnId: request.turnId,
      kind,
      title: "A request",
      detail,
      commandText,
      options: [],
      openedAt: request.openedAt,
    });

  test("names what each kind wants", () => {
    expect(approvalNotice(asking("file-change", null)).wants).toBe("wants to change files");
    expect(approvalNotice(asking("tool", null)).wants).toBe("wants to use a tool");
  });

  test("a Data Source Approval names the source it wants to read", () => {
    expect(approvalNotice(FIXTURE_DATA_APPROVAL).wants).toBe("wants to read analytics");
  });

  test("shows a command's own text, never its title in its place", () => {
    expect(approvalNotice(asking("command", "cargo build --release")).shown).toBe(
      "cargo build --release"
    );
    expect(approvalNotice(asking("command", null)).shown).toBeNull();
    expect(approvalNotice(asking("file-change", "src/a.ts")).shown).toBeNull();
  });

  test("shows the command, not the notes above it (V-561)", () => {
    const note = "Runs with the sandbox off.";

    expect(approvalNotice(asking("command", `${note}\n\nmake deploy`)).shown).toBe("make deploy");
    expect(approvalNotice(asking("command", note, "make deploy")).shown).toBe("make deploy");
  });
});
