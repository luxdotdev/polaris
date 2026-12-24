import { describe, expect, test } from "bun:test";
import { ConstellationId, SessionId, WorkspaceId } from "@polaris/protocol";
import {
  canGoBack,
  drillGone,
  drillPath,
  type DrillTarget,
  INITIAL_PROMPT,
  nextPrompt,
  type PromptEvent,
} from "./state.ts";

const target: DrillTarget = {
  kind: "lead",
  hostKey: "local",
  constellationId: ConstellationId.make("c1"),
  sessionId: SessionId.make("lead"),
  title: "Billing v2 rollout",
  rowId: "lead:1",
};

const workspace: DrillTarget = {
  kind: "workspace",
  hostKey: "local",
  workspaceId: WorkspaceId.make("billing"),
  title: "billing",
  rowId: "workspace:billing",
};

const run = (...events: ReadonlyArray<PromptEvent>) => events.reduce(nextPrompt, INITIAL_PROMPT);

const typed = (value: string): PromptEvent => ({ type: "input", value });

describe("the prompt's state", () => {
  test("a prefix typed first becomes a chip and leaves the rest as the query", () => {
    expect(run(typed("@")).scope).toBe("host");
    expect(run(typed("#web"))).toMatchObject({ scope: "workspace", text: "web" });
  });

  test("a prefix character later in the query is just text", () => {
    expect(run(typed("a"), typed("a#"))).toMatchObject({ scope: null, text: "a#" });
    expect(run(typed("@"), typed("#"))).toMatchObject({ scope: "host", text: "#" });
  });

  test("inside a Lead, prefixes are task text", () => {
    expect(run({ type: "drill", target }, typed("@x"))).toMatchObject({ scope: null, text: "@x" });
  });

  test("drilling in starts a clean prompt with the Lead's chip", () => {
    expect(run(typed("bill"), { type: "drill", target })).toMatchObject({
      text: "",
      drill: target,
    });
  });

  test("back leaves the chip, then the drill-in, then has nothing to leave", () => {
    const chip = run(typed("?"));

    expect(nextPrompt(chip, { type: "back" })).toEqual(INITIAL_PROMPT);

    const drilled = run({ type: "drill", target }, { type: "toggle", fold: "A", open: true });
    const out = nextPrompt(drilled, { type: "back" });

    expect(out.drill).toBeNull();
    expect(out.folds.size).toBe(0);
    expect(canGoBack(out)).toBe(false);
  });

  test("folds and Round steppers are kept while drilled in", () => {
    const state = run(
      { type: "drill", target },
      { type: "toggle", fold: "A", open: true },
      { type: "round", loop: "L1", round: 1 },
      typed("C")
    );

    expect([state.folds.get("A"), state.rounds.get("L1"), state.text]).toEqual([true, 1, "C"]);
  });

  test("a Constellation that leaves drops its chip and says so until something is typed", () => {
    const gone = run({ type: "drill", target }, { type: "gone" });

    expect(gone).toMatchObject({ drill: null, gone: "lead" });
    expect(canGoBack(gone)).toBe(false);
    expect(drillGone(gone, false)).toBe("lead");
    expect(drillGone(nextPrompt(gone, typed("a")), false)).toBeNull();
  });

  test("the list reads as gone from the first render its Constellation is missing", () => {
    const drilled = run({ type: "drill", target });

    expect(drillGone(drilled, false)).toBe("lead");
    expect(drillGone(drilled, true)).toBeNull();
    expect(drillGone(INITIAL_PROMPT, false)).toBeNull();
  });

  test("back restores the query Tab was pressed in", () => {
    const out = run(typed("bill"), { type: "drill", target: workspace }, { type: "back" });

    expect(out).toMatchObject({ text: "bill", drill: null });
  });

  test("a Workspace's Lead backs out to the Workspace, with what was typed there", () => {
    const inLead = run({ type: "drill", target: workspace }, typed("roll"), {
      type: "drill",
      target,
    });

    expect(drillPath(inLead)).toEqual([workspace, target]);

    const out = nextPrompt(inLead, { type: "back" });

    expect(out).toMatchObject({ text: "roll", drill: workspace });
    expect(nextPrompt(out, { type: "back" })).toEqual(INITIAL_PROMPT);
  });
});
