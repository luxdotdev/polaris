import { expect, test } from "bun:test";
import { WorkspaceId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { CardPhase, InlineRequest } from "./card.ts";
import { CardView, cardViewOf } from "./view.ts";

const request: InlineRequest = {
  workspaceId: WorkspaceId.make("ws-inline"),
  path: "/repo/a.ts",
  content: "const a = 1;\n",
  selection: { from: 0, to: 12 },
  prompt: "add a retry",
  harness: "claude",
  model: null,
  effort: null,
};

const change = { summary: "a is 2", replacements: [{ from: 10, to: 11, text: "2" }] };

const PHASES: ReadonlyArray<CardPhase> = [
  { kind: "draft" },
  { kind: "running", request, version: 0, startedAt: 0, text: "" },
  { kind: "proposed", request, patch: change, thoughtMs: 1, version: 0 },
  {
    kind: "proposed",
    request,
    patch: { summary: "It retries", replacements: [] },
    thoughtMs: 1,
    version: 0,
  },
  { kind: "failed", message: "The Harness stopped", request },
  { kind: "stale", request },
];

const DOMAINS = {
  phase: PHASES,
  harness: ["claude", "codex", "antigravity"],
  unsupported: [null, "This host's daemon is too old to edit inline."],
  version: [null, 0, 1],
} as const;

test("Accept is offered only while the editor's card is at the proposal's version (04-5)", () => {
  forEveryCombination(DOMAINS, (input) => {
    const accepts = CardView.$is("Proposed")(cardViewOf(input));

    const applies =
      input.phase.kind === "proposed" &&
      input.phase.patch.replacements.length > 0 &&
      input.version === input.phase.version;

    expect(accepts).toBe(applies);
  });
});

test("the card asks only in a Harness that edits inline on a Host that can propose (04-5)", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = cardViewOf(input);

    if (CardView.$is("Draft")(view) || CardView.$is("Retry")(view)) {
      expect(input.unsupported).toBeNull();
      expect(input.harness).not.toBe("antigravity");
    }
  });
});

test("a failure, a stale request or an outdated proposal never reads as a blank draft", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { phase } = input;

    const outdated =
      phase.kind === "proposed" &&
      phase.patch.replacements.length > 0 &&
      input.version !== phase.version;

    if (phase.kind === "failed" || phase.kind === "stale" || outdated)
      expect(["Retry", "Elsewhere", "Unsupported"]).toContain(cardViewOf(input)._tag);
  });
});
