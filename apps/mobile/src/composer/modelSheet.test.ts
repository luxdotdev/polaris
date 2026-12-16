import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { type Capability, Command, Model, ModelId, SessionId, TurnId } from "@polaris/protocol";
import {
  currentModel,
  DaybreakChoice,
  daybreakChoiceOf,
  daybreakFor,
  effortFor,
  forkCommand,
  ModelChange,
  modelChange,
  ModelSection,
  modelSectionOf,
  modelLabel,
  permissionModesFor,
  setModelCommand,
} from "./modelSheet.ts";

const model = (fields: Partial<Model> = {}) =>
  new Model({
    id: ModelId.make("opus"),
    name: "Opus 5",
    description: null,
    efforts: ["low", "medium", "high"],
    defaultEffort: null,
    isDefault: true,
    ...fields,
  });

const both: ReadonlyArray<Capability> = ["session.set-model", "session.fork"];

describe("picking a model in a session", () => {
  test.each<[string, boolean, ReadonlyArray<Capability>, boolean, boolean, ModelChange["_tag"]]>([
    ["switches between turns", true, both, false, true, "Set"],
    ["waits for the turn in flight", true, both, true, true, "Blocked"],
    ["forks where the harness can't switch", false, both, false, true, "Fork"],
    ["can't fork before a turn has ended", false, both, false, false, "Blocked"],
    ["forks on a Host without set-model", true, ["session.fork"], false, true, "Fork"],
  ])("%s", (_, switchesModel, capabilities, turnInFlight, hasFinishedTurn, tag) => {
    expect(modelChange({ switchesModel, capabilities, turnInFlight, hasFinishedTurn })._tag).toBe(
      tag
    );
  });
});

describe("effort", () => {
  test("a pick the model doesn't take falls back to its default, else medium", () => {
    expect(effortFor(model(), "max")).toBe("medium");
    expect(effortFor(model({ defaultEffort: "high" }), null)).toBe("high");
    expect(effortFor(model(), "low")).toBe("low");
    expect(effortFor(model({ efforts: [] }), "low")).toBeNull();
    expect(effortFor(model({ efforts: ["low"], defaultEffort: "high" }), null)).toBe("low");
  });

  test("a fork onto another harness keeps that harness's defaults", () => {
    const command = forkCommand({
      sessionId: SessionId.make("s-2"),
      fromSessionId: SessionId.make("s-1"),
      fromTurnId: TurnId.make("t-1"),
      harness: "codex",
      model: null,
      effort: "high",
    });

    expect(command).toEqual(
      Command.cases.ForkSession.make({
        sessionId: SessionId.make("s-2"),
        fromSessionId: SessionId.make("s-1"),
        fromTurnId: TurnId.make("t-1"),
        harness: "codex",
        model: null,
        effort: null,
      })
    );
  });
});

describe("permission modes", () => {
  test("Plan is offered only where the Host has plan mode", () => {
    expect(permissionModesFor([]).map((p) => p.mode)).not.toContain("plan");
    expect(permissionModesFor(["session.plan-mode"]).map((p) => p.mode)).toContain("plan");
    // Cursor CLI keeps no supervised (ENG-1052): the picker never offers it.
    expect(
      permissionModesFor(["session.plan-mode"], ["plan", "auto-edits", "auto", "full-access"]).map(
        (p) => p.mode
      )
    ).toEqual(["plan", "auto-edits", "auto", "full-access"]);
  });
});

describe("the session's model", () => {
  const opus = model({ id: ModelId.make("claude-opus-5-5"), name: "Opus 5.5" });
  const sonnet = model({ id: ModelId.make("sonnet"), name: "Sonnet 5.5", isDefault: false });
  const listed = [opus, sonnet];

  const shown = (id: string | null) => {
    const found = currentModel(listed, id === null ? null : ModelId.make(id));

    return { model: found?.name ?? null, label: modelLabel(found, id) };
  };

  test.each<[string, string | null, { model: string | null; label: string }]>([
    ["its own", "sonnet", { model: "Sonnet 5.5", label: "Sonnet 5.5" }],
    ["none named: the default", null, { model: "Opus 5.5", label: "Opus 5.5" }],
    [
      "a bracketed variant of a listed model",
      "claude-opus-5-5[1m]",
      { model: "Opus 5.5", label: "Opus 5.5 · 1M" },
    ],
    [
      "unlisted: its id, never the default's name",
      "gpt-6-codex",
      { model: null, label: "gpt-6-codex" },
    ],
  ])("%s", (_, id, expected) => {
    expect(shown(id)).toEqual(expected);
  });
});

describe("the sheet's Model section", () => {
  const CHECKING = "Checking this harness's models…";
  const UNLISTED = "Opus 5 · this harness doesn't list its models";

  const CHANGES = {
    set: ModelChange.Set(),
    fork: ModelChange.Fork(),
    blocked: ModelChange.Blocked({ reason: "Switch model once this turn ends" }),
    unchecked: ModelChange.Unchecked({ reason: CHECKING }),
  };

  const linesOf = (section: ModelSection): ReadonlyArray<string> =>
    ModelSection.$match(section, {
      Models: ({ line }) => (line === null ? [] : [line]),
      Unlisted: ({ line }) => [line],
      Unchecked: ({ line }) => [line],
    });

  test("it says one thing: never that the harness lists no models beside that it's still checking", () => {
    forEveryCombination(
      {
        listed: [false, true],
        change: ["set", "fork", "blocked", "unchecked"],
        note: [null, "Applies from the next turn"],
      },
      (c) => {
        const section = modelSectionOf({
          models: c.listed ? [model()] : [],
          change: CHANGES[c.change],
          note: c.note,
          label: "Opus 5",
        });

        const lines = linesOf(section);

        expect(lines.length).toBeLessThanOrEqual(1);
        expect(lines.includes(UNLISTED) && lines.includes(CHECKING)).toBe(false);

        if (c.listed) expect(section._tag).toBe("Models");
        else if (c.change === "unchecked")
          expect(section).toEqual(ModelSection.Unchecked({ line: CHECKING }));
        else expect(section).toEqual(ModelSection.Unlisted({ line: UNLISTED }));
      }
    );
  });

  test("listed Models lock while no pick goes through", () => {
    for (const [name, change] of Object.entries(CHANGES)) {
      const section = modelSectionOf({ models: [model()], change, note: null, label: "Opus 5" });

      expect([name, ModelSection.$is("Models")(section) && section.locked]).toEqual([
        name,
        name === "blocked" || name === "unchecked",
      ]);
    }
  });
});

describe("Daybreak (ADR 0147)", () => {
  const sol = model({ id: ModelId.make("gpt-6-sol"), daybreak: "available" });
  const astra = model({ id: ModelId.make("gpt-6.3-astra"), daybreak: "unavailable" });
  const daybreak: ReadonlyArray<Capability> = ["session.daybreak"];

  test("offered on Codex, on a Host that takes it, for a Model that reports it", () => {
    forEveryCombination(
      {
        harness: ["codex", "claude"],
        capable: [true, false],
        row: ["available", "enrollmentRequired", "unavailable", null, "unlisted"],
      },
      ({ harness, capable, row }) => {
        const choice = daybreakChoiceOf({
          harness,
          capabilities: capable ? daybreak : [],
          model: row === "unlisted" ? null : model({ daybreak: row }),
          on: true,
        });

        const shown =
          harness === "codex" && capable && (row === "available" || row === "enrollmentRequired");

        expect(DaybreakChoice.$is("Hidden")(choice)).toBe(!shown);
        expect(DaybreakChoice.$is("Offered")(choice)).toBe(shown && row === "available");
      }
    );
  });

  test("off with the Daemon's words on a Model that needs enrolment", () => {
    expect(
      daybreakChoiceOf({
        harness: "codex",
        capabilities: daybreak,
        model: model({ daybreak: "enrollmentRequired" }),
        on: false,
      })
    ).toEqual(
      DaybreakChoice.Refused({ reason: "Daybreak access isn't granted for this ChatGPT account" })
    );
  });

  test("a switch sends Daybreak only onto a Model that takes it, and none to an older Host", () => {
    expect(daybreakFor(daybreak, sol, true)).toBe(true);
    expect(daybreakFor(daybreak, astra, true)).toBe(false);
    expect(daybreakFor([], sol, true)).toBeUndefined();
    expect(setModelCommand(SessionId.make("s1"), astra, null, false)).toMatchObject({
      model: "gpt-6.3-astra",
      daybreak: false,
    });
    expect("daybreak" in setModelCommand(SessionId.make("s1"), sol, null)).toBe(false);
  });
});
