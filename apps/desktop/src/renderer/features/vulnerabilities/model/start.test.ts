import { expect, test } from "bun:test";
import { vulnerabilitiesAppState, HOST } from "../preview/appState.ts";
import { fixtureSweeps, PARCELBOX } from "../preview/records.ts";
import { defaultRunner, runnerChoices, sweepRunner } from "./start.ts";

const sessions = () =>
  [...(vulnerabilitiesAppState().hostModels[HOST]?.sessions.values() ?? [])].map((e) => e.session);

test("a new sweep defaults to a runner other than the last sweep's, so it can confirm that runner's fix", () => {
  const choices = runnerChoices(sessions(), PARCELBOX, new Set());
  const sweeps = fixtureSweeps(Date.now());

  expect(choices.map((c) => c.key).toSorted()).toEqual(["claude · opus-5.5", "codex · gpt-6.1"]);
  // S7, the last, ran on claude; S5 on codex.
  expect(defaultRunner(choices, sweeps)?.key).toBe("codex · gpt-6.1");
  expect(defaultRunner(choices, sweeps.slice(0, 5))?.key).toBe("claude · opus-5.5");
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

const runnerInput = () => ({
  choices: runnerChoices(sessions(), PARCELBOX, new Set()),
  sweeps: fixtureSweeps(Date.now()),
  picked: null,
  models: {},
  saved: {},
  fallback: null,
});

test("a sweep can run on any model the host offers, not only ones this workspace's sessions use", () => {
  const mythos = { model: "mythos-5.2", effort: "high" };
  const runner = sweepRunner({ ...runnerInput(), picked: "claude", models: { claude: mythos } });

  expect(runner?.harness).toBe("claude");
  expect(runner?.model).toEqual(mythos);
  // It still copies the newest claude session's permission mode.
  expect(runner?.template?.harness).toBe("claude");
});

test("a harness with no session here starts on its saved model, with no session to copy", () => {
  const saved = { model: "gemini-4-neon", effort: null };

  const runner = sweepRunner({
    ...runnerInput(),
    picked: "antigravity",
    saved: { antigravity: saved },
  });

  expect(runner).toEqual({ harness: "antigravity", model: saved, template: null });
});

test("with nothing picked, a sweep defaults to the runner other than the last sweep's, on its model", () => {
  const runner = sweepRunner(runnerInput());

  expect(runner?.harness).toBe("codex");
  expect(runner?.model?.model).toBe("gpt-6.1");
});

test("a workspace with no sessions yet sweeps on the host's default harness", () => {
  const runner = sweepRunner({ ...runnerInput(), choices: [], fallback: "codex" });

  expect(runner).toEqual({ harness: "codex", model: null, template: null });
});
