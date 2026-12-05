import { expect, test } from "bun:test";
import { vulnerabilitiesAppState, HOST } from "../preview/appState.ts";
import { fixtureSweeps, PARCELBOX } from "../preview/records.ts";
import { defaultRunner, runnerChoices } from "./start.ts";

const sessions = () =>
  [...(vulnerabilitiesAppState().hostModels[HOST]?.sessions.values() ?? [])].map((e) => e.session);

test("a new sweep defaults to a runner other than the last sweep's, so it can confirm that runner's fix", () => {
  const choices = runnerChoices(sessions(), PARCELBOX, new Set());
  const sweeps = fixtureSweeps(Date.now());

  expect(choices.map((c) => c.key).toSorted()).toEqual(["claude · opus-5.5", "codex · gpt-6.1"]);
  // S7, the last, ran on claude.
  expect(defaultRunner(choices, sweeps)?.key).toBe("codex · gpt-6.1");
});

test("the Reviewer's sessions in a Review Checkout never start a sweep", () => {
  // Claude's sessions in the Workspace, and codex only in the fix session's checkout.
  const all = sessions().filter((s) => s.harness === "claude" || s.worktreeId !== null);
  const checkout = all.find((s) => s.worktreeId !== null)?.cwd ?? "";

  expect(
    runnerChoices(all, PARCELBOX, new Set())
      .map((c) => c.key)
      .toSorted()
  ).toEqual(["claude · opus-5.5", "codex · gpt-6.1"]);
  expect(runnerChoices(all, PARCELBOX, new Set([checkout])).map((c) => c.key)).toEqual([
    "claude · opus-5.5",
  ]);
});
