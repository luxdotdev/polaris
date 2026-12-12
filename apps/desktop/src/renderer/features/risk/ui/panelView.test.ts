import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { RiskState } from "../data/riskStore.ts";
import { pullSummary } from "../preview/fixtures.ts";
import { RiskPanel, riskPanelOf, waitCauseOf } from "./panelView.ts";

const summary = pullSummary([]);

const STATES: ReadonlyArray<RiskState> = [
  { kind: "waiting" },
  { kind: "starting" },
  { kind: "ready", hostKey: "local", summary },
  { kind: "failed", message: "no reviewer" },
];

const DOMAINS = {
  state: STATES,
  capable: [true, false],
  wait: ["turn", "checkout", "fetch", "github"] as const,
  chatting: [true, false],
  asked: [true, false],
};

test("the daemon note shows exactly when the Host can't run one and nothing came back", () => {
  forEveryCombination(DOMAINS, (input) => {
    const outdated = RiskPanel.$is("Outdated")(riskPanelOf(input));

    expect(outdated).toBe(!input.capable && input.state.kind !== "ready");
  });
});

test("the conversation shows exactly when a summary is ready, opened and asked", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = riskPanelOf(input);
    const ready = input.state.kind === "ready";

    expect(RiskPanel.$is("Chatting")(view)).toBe(ready && input.chatting && input.asked);
    expect(RiskPanel.$is("Findings")(view)).toBe(ready && !(input.chatting && input.asked));
  });
});

test("a wait or a failure shows only on a capable Host, a wait with its own cause", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = riskPanelOf(input);

    expect(RiskPanel.$is("Failed")(view)).toBe(input.capable && input.state.kind === "failed");
    expect(RiskPanel.$is("Waiting")(view)).toBe(input.capable && input.state.kind === "waiting");

    if (RiskPanel.$is("Waiting")(view)) expect(view.cause).toBe(input.wait);
  });
});

test("a session waits on a Turn, a pull request on its checkout, its fetch, then GitHub", () => {
  forEveryCombination(
    {
      subject: ["pull", "session"] as const,
      checkout: [null, { head: null }, { head: "4f2c1a9" }],
    },
    ({ subject, checkout }) => {
      const cause = waitCauseOf(subject, checkout);

      expect(cause === "turn").toBe(subject === "session");
      expect(cause === "checkout").toBe(subject === "pull" && checkout === null);
      expect(cause === "github").toBe(subject === "pull" && checkout?.head != null);
    }
  );
});
