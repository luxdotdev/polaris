import { describe, expect, test } from "bun:test";
import { type ConstellationState, SessionId, Starter } from "@polaris/protocol";
import { allowedFor, navigatedBy, type StarterOf } from "./navigating.ts";

const NAVIGATOR = "navigator";

/** A graph a Navigator's start created, as its `navigator` setting records. */
const graph = (
  id: string,
  state: ConstellationState,
  navigatorSessionId: string | null,
  leadSessionId = `${id}:lead`,
  navigator = true
) => ({
  id,
  state,
  createdAt: "2026-12-07T10:00:00.000Z",
  leadSessionId,
  navigatorSessionId,
  settings: { navigator },
});

/** Each Lead was started by the same agent session, as `plan start` under a Navigator does. */
const startedByNavigator: StarterOf = (id) =>
  id === "plain:lead"
    ? Starter.cases.User.make({})
    : Starter.cases.AgentSession.make({ sessionId: SessionId.make(NAVIGATOR) });

const ids = (list: ReadonlyArray<{ readonly id: string }>) => list.map((c) => c.id);

describe("navigatedBy (which Constellations a Navigator's tabs show)", () => {
  test("the live one it navigates, and none another session navigates", () => {
    const mine = graph("mine", "running", NAVIGATOR);
    const theirs = graph("theirs", "running", "someone-else");

    expect(ids(navigatedBy([theirs, mine], NAVIGATOR, startedByNavigator))).toEqual(["mine"]);
  });

  test("an ended one, released by the Daemon, through who started its Lead", () => {
    const ended = graph("ended", "completed", null);

    expect(ids(navigatedBy([ended], NAVIGATOR, startedByNavigator))).toEqual(["ended"]);
  });

  test("an ended one whose Lead the user started was never navigated", () => {
    const plain = graph("plain", "completed", null);

    expect(navigatedBy([plain], NAVIGATOR, startedByNavigator)).toEqual([]);
  });

  test("an ended one an agent started as its own Lead, with no Navigator, isn't navigated", () => {
    const agentLed = graph("agent-led", "completed", null, "agent-led:lead", false);

    expect(navigatedBy([agentLed], NAVIGATOR, startedByNavigator)).toEqual([]);
  });

  test("a live one without a Navigator isn't navigated, whoever started its Lead", () => {
    const live = graph("live", "running", null);

    expect(navigatedBy([live], NAVIGATOR, startedByNavigator)).toEqual([]);
  });

  test("one it also leads is left to the Lead's lookup", () => {
    const both = graph("both", "running", NAVIGATOR, NAVIGATOR);

    expect(navigatedBy([both], NAVIGATOR, startedByNavigator)).toEqual([]);
  });
});

describe("allowedFor (what a view may do)", () => {
  test.each([
    ["lead", "running", { lead: true, message: true }],
    ["lead", "completed", { lead: true, message: true }],
    ["navigator", "running", { lead: false, message: true }],
    ["navigator", "paused", { lead: false, message: true }],
    ["navigator", "completed", { lead: false, message: false }],
    ["navigator", "archived", { lead: false, message: false }],
  ] as const)("a %s on a %s Constellation", (role, state, allowed) => {
    expect(allowedFor(role, state)).toEqual(allowed);
  });
});
