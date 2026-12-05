import { describe, expect, test } from "bun:test";
import { SessionId, Subagent, SubagentId, TurnId, TurnItem } from "@polaris/protocol";
import type { SubagentView } from "../../../store/sessionModel.ts";
import type { ItemView, PlanStep } from "./items.ts";
import { callLine, feedWell, stepKicker, withLiveWell, wellPlan } from "./liveWell.ts";
import { type Entry, groupItems } from "./runs.ts";
import { subagentCard } from "./subagents.ts";

const command = (id: string, live = false): ItemView => ({
  kind: "command",
  id,
  live,
  command: `bun test ${id}`,
  output: live ? "1\n2\n3\n4\n" : "",
  exitCode: live ? null : 0,
  status: live ? "running" : "completed",
});

const failed = (id: string): ItemView => ({
  kind: "command",
  id,
  live: false,
  command: "bun test",
  output: "",
  exitCode: 1,
  status: "failed",
});

const message = (id: string, live = false): ItemView => ({
  kind: "message",
  id,
  live,
  text: "Now writing.",
});

const thinking = (id: string, live: boolean): ItemView => ({
  kind: "reasoning",
  id,
  live,
  text: "",
  startedAt: null,
  endedAt: null,
});

const step = (text: string, status: PlanStep["status"]): PlanStep => ({
  text,
  status,
  detail: null,
});

const plan = (id: string, steps: ReadonlyArray<PlanStep>): ItemView => ({
  kind: "plan",
  id,
  live: false,
  steps,
  explanation: null,
});

const rowsOf = (entries: ReadonlyArray<Entry>) =>
  entries.map((entry) => {
    switch (entry.kind) {
      case "item":
        return entry.item.id;
      case "run":
        return `run:${entry.summary}`;
      case "well":
        return `well:${entry.well.summary ?? "-"}:${entry.well.finished.length}+${entry.well.current.map((i) => i.id).join(",")}`;
      default:
        return entry.kind;
    }
  });

const commands = (n: number) => Array.from({ length: n }, (_, i) => command(`c${i}`));

const live = (items: ReadonlyArray<ItemView>, working = true) =>
  rowsOf(withLiveWell(groupItems(items), working, wellPlan(items)));

describe("the live Turn well", () => {
  // ENG-1139: "Ran 51 commands ✓" showed while the Turn was still running.
  test("a working Turn's calls since it last spoke gather into one well, the running one raised", () => {
    expect(live([message("m0"), ...commands(51), command("now", true)])).toEqual([
      "m0",
      "well:Ran 51 commands:51+now",
    ]);
  });

  test("at the Turn's end the same calls fold to the Tool Run line", () => {
    expect(live([message("m0"), ...commands(51)], false)).toEqual(["m0", "run:Ran 51 commands"]);
  });

  test("calls before the agent spoke stay a Tool Run; only those after it are live", () => {
    expect(live([...commands(2), message("m0"), command("c9"), command("now", true)])).toEqual([
      "run:Ran 2 commands",
      "m0",
      "well:Ran 1 command:1+now",
    ]);
  });

  test("a failed call stays in the well, and the thinking under way follows it", () => {
    expect(live([...commands(2), failed("f"), thinking("r", true)])).toEqual([
      "well:Ran 2 commands:3+",
      "r",
    ]);
  });

  test("while the agent speaks there is no well", () => {
    expect(live([...commands(2), message("m1", true)])).toEqual(["run:Ran 2 commands", "m1"]);
  });

  test("a plan in the stretch moves into the well, which counts its step", () => {
    const steps = [
      step("Move the ticket", "completed"),
      step("Read the notes", "completed"),
      step("Write index.html", "in-progress"),
      step("Publish", "pending"),
    ];

    const items = [message("m0"), plan("p", steps), command("c1"), command("now", true)];
    const entries = withLiveWell(groupItems(items), true, wellPlan(items));
    const well = entries.at(-1);

    expect(rowsOf(entries)).toEqual(["m0", "well:Ran 1 command:1+now"]);
    expect(well?.kind === "well" && well.well.plan !== null && stepKicker(well.well.plan)).toBe(
      "STEP 3 · OF 4"
    );
  });

  test.each([
    [[step("a", "completed"), step("b", "pending")], "STEP 2 · OF 2"],
    [[step("a", "completed"), step("b", "completed")], "STEP 2 · OF 2"],
    [[step("a", "pending"), step("b", "pending")], "STEP 1 · OF 2"],
  ])("with no step in progress the kicker names the next one", (steps, kicker) => {
    const shown = wellPlan([plan("p", steps)]);

    expect(shown === null ? null : stepKicker(shown)).toBe(kicker);
  });

  test("a call reads as its verb and subject", () => {
    expect(
      callLine({
        kind: "files",
        id: "e",
        live: true,
        changes: [{ path: "src/index.html", kind: "modify" }],
        status: "running",
        writing: true,
      })
    ).toEqual({ verb: "Writing", subject: "index.html", mono: true });
    expect(callLine(command("x"))).toEqual({ verb: null, subject: "$ bun test x", mono: true });
  });
});

const I = TurnItem.cases;

const subagentView = (status: "working" | "completed"): SubagentView => ({
  subagent: new Subagent({
    id: SubagentId.make("sa"),
    sessionId: SessionId.make("s1"),
    turnId: TurnId.make("t1"),
    parentItemId: "toolu_agent",
    title: "Run the tests",
    agent: "Explore",
    model: null,
    status,
    startedAt: "2026-10-01T00:00:00.000Z",
    endedAt: status === "working" ? null : "2026-10-01T00:00:12.000Z",
    report: null,
  }),
  items: ["a", "b"].map((id) =>
    I.CommandExecution.make({
      id,
      command: `ls ${id}`,
      cwd: "/r",
      output: "",
      exitCode: 0,
      status: "completed",
    })
  ),
  live: new Map(),
});

describe("a Subagent's live well", () => {
  test("a working Subagent's transcript and feed show the well; a finished one its Tool Run", () => {
    expect(rowsOf(subagentCard(subagentView("working"), undefined).entries)).toEqual([
      "well:Ran 2 commands:2+",
    ]);
    expect(feedWell(subagentView("working"))?.summary).toBe("Ran 2 commands");
    expect(rowsOf(subagentCard(subagentView("completed"), undefined).entries)).toEqual([
      "run:Ran 2 commands",
    ]);
    expect(feedWell(subagentView("completed"))).toBeNull();
  });
});
