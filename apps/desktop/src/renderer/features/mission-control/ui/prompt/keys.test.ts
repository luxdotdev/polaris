import { describe, expect, test } from "bun:test";
import { lead, place, session } from "../../model/fixtures.testing.ts";
import { resultRows, type Row } from "../rows.ts";
import { escapeGoesBack, numberOf, type PromptKey, promptKey } from "./keys.ts";
import { INITIAL_PROMPT, nextPrompt, type PromptState } from "./state.ts";

const key = (k: string, patch: Partial<PromptKey> = {}): PromptKey => ({
  key: k,
  mod: false,
  ctrl: false,
  shift: false,
  alt: false,
  composing: false,
  ...patch,
});

const leadItem = lead("rollout", 1);

const workspace = { ...place("workspace:orchard", "orchard"), hostKey: "studio" };

const rows = resultRows([leadItem, session("s1"), workspace, place("view.review")]);

const rowAt = (n: number): Row => {
  const row = rows[n];

  if (row === undefined) throw new Error(`no row ${n}`);

  return row;
};

const [leadRow, workerRow, sessionRow] = [rowAt(0), rowAt(1), rowAt(2)];

const drilled: PromptState = nextPrompt(INITIAL_PROMPT, {
  type: "drill",
  target: {
    kind: "lead",
    hostKey: leadItem.hostKey,
    constellationId: leadItem.constellationId,
    sessionId: leadItem.sessionId,
    title: leadItem.title,
    rowId: leadItem.id,
  },
});

describe("Tab looks inside a Lead", () => {
  test("on the Lead's row it drills in with the Lead's name for the chip", () => {
    expect(promptKey(key("Tab"), INITIAL_PROMPT, leadRow)).toMatchObject({
      kind: "drill",
      target: { title: "rollout", rowId: leadRow.id },
      taskId: null,
    });
  });

  test("on a nested worker it drills into its Lead, focused on the worker's Task", () => {
    expect(promptKey(key("Tab"), INITIAL_PROMPT, workerRow)).toMatchObject({
      kind: "drill",
      taskId: "T0",
    });
  });

  test("on a row with nothing inside it keeps focus in the field and does nothing else", () => {
    expect(promptKey(key("Tab"), INITIAL_PROMPT, rowAt(4))).toEqual({ kind: "stay" });
    expect(promptKey(key("Tab"), INITIAL_PROMPT, null)).toEqual({ kind: "stay" });
  });

  test("⇧Tab leaves the drill-in; Tab inside it stays put", () => {
    expect(promptKey(key("Tab", { shift: true }), drilled, null)).toEqual({ kind: "back" });
    expect(promptKey(key("Tab"), drilled, leadRow)).toEqual({ kind: "stay" });
  });

  test("⇧Tab backs out of a prefix chip, as the keys list says", () => {
    const chip = nextPrompt(INITIAL_PROMPT, { type: "input", value: "?" });

    expect(promptKey(key("Tab", { shift: true }), chip, null)).toEqual({ kind: "back" });
    expect(promptKey(key("Tab", { shift: true }), INITIAL_PROMPT, null)).toEqual({ kind: "stay" });
  });
});

describe("Tab looks inside a session or Workspace (ENG-1370)", () => {
  test("a session's row drills into that session", () => {
    expect(promptKey(key("Tab"), INITIAL_PROMPT, sessionRow)).toMatchObject({
      kind: "drill",
      target: { kind: "session", hostKey: "studio", sessionId: "s1", rowId: sessionRow.id },
    });
  });

  test("a Workspace's row drills into it, and a session inside it drills on", () => {
    const action = promptKey(key("Tab"), INITIAL_PROMPT, rowAt(3));

    expect(action).toMatchObject({
      kind: "drill",
      target: { kind: "workspace", hostKey: "studio", workspaceId: "orchard" },
    });

    if (action?.kind !== "drill") throw new Error("no drill-in");
    const inside = nextPrompt(INITIAL_PROMPT, { type: "drill", target: action.target });

    expect(promptKey(key("Tab"), inside, sessionRow)).toMatchObject({
      kind: "drill",
      target: { kind: "session", sessionId: "s1" },
    });
  });
});

describe("backing out", () => {
  test("⌫ on an empty field leaves a chip or a drill-in, never an ordinary prompt", () => {
    const chip = nextPrompt(INITIAL_PROMPT, { type: "input", value: "@" });

    expect(promptKey(key("Backspace"), chip, null)).toEqual({ kind: "back" });
    expect(promptKey(key("Backspace"), drilled, null)).toEqual({ kind: "back" });
    expect(promptKey(key("Backspace"), INITIAL_PROMPT, null)).toBeNull();

    const typing = nextPrompt(drilled, { type: "input", value: "C1" });

    expect(promptKey(key("Backspace"), typing, null)).toBeNull();
  });

  test("Esc goes back a level when there is one, closes otherwise, and waits out an IME", () => {
    expect(escapeGoesBack(drilled, false)).toBe(true);
    expect(escapeGoesBack(INITIAL_PROMPT, false)).toBe(false);
    expect(escapeGoesBack(drilled, true)).toBe(false);
  });
});

describe("number keys and ⌃N/⌃P", () => {
  test("⌘1–9 pick a row by its number", () => {
    expect(promptKey(key("3", { mod: true }), INITIAL_PROMPT, null)).toEqual({
      kind: "nth",
      index: 2,
    });
    expect(promptKey(key("0", { mod: true }), INITIAL_PROMPT, null)).toBeNull();
    expect(promptKey(key("3"), INITIAL_PROMPT, null)).toBeNull();
  });

  test("⌃N and ⌃P move like ↓ and ↑", () => {
    expect(promptKey(key("n", { ctrl: true }), INITIAL_PROMPT, null)).toEqual({
      kind: "move",
      delta: 1,
    });
    expect(promptKey(key("p", { ctrl: true }), INITIAL_PROMPT, null)).toEqual({
      kind: "move",
      delta: -1,
    });
  });

  test("↑ and ↓ move one row", () => {
    expect(promptKey(key("ArrowDown"), drilled, null)).toEqual({ kind: "move", delta: 1 });
    expect(promptKey(key("ArrowUp"), INITIAL_PROMPT, null)).toEqual({ kind: "move", delta: -1 });
  });

  test("keys typed into an IME are the IME's, ↑↓ through its candidates included", () => {
    expect(promptKey(key("Tab", { composing: true }), INITIAL_PROMPT, leadRow)).toBeNull();
    expect(promptKey(key("ArrowDown", { composing: true }), INITIAL_PROMPT, null)).toBeNull();
    expect(promptKey(key("ArrowUp", { composing: true }), INITIAL_PROMPT, null)).toBeNull();
  });

  test("only the first nine rows carry a number", () => {
    const list = Array.from({ length: 12 }, (_, n) => `r${n}`);

    expect([numberOf(list, "r0"), numberOf(list, "r8"), numberOf(list, "r9")]).toEqual([
      1,
      9,
      null,
    ]);
  });
});
