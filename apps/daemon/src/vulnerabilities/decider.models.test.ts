import { expect, test } from "bun:test";
import { agent, draft, Scenario } from "./decider.testing.ts";

interface Case {
  readonly name: string;
  readonly fixer: readonly [harness: string, model: string | null];
  readonly sweeper: readonly [harness: string, model: string | null];
  readonly status: "open" | "fixed";
}

/** The fixer records V-1 and its fix; the sweeper's later Sweep no longer finds it. */
const CASES: ReadonlyArray<Case> = [
  {
    name: "the fix's Model is unknown",
    fixer: ["claude", null],
    sweeper: ["claude", "claude-opus-5-5"],
    status: "open",
  },
  {
    name: "the Sweep's Model is unknown",
    fixer: ["claude", "claude-opus-5-5"],
    sweeper: ["claude", null],
    status: "open",
  },
  {
    name: "both Models are unknown",
    fixer: ["claude", null],
    sweeper: ["claude", null],
    status: "open",
  },
  {
    name: "the fix ran on the Harness's `default`",
    fixer: ["claude", "default"],
    sweeper: ["claude", "claude-sonnet-5-5"],
    status: "open",
  },
  {
    name: "both are aliases, which the Harness may resolve to one Model",
    fixer: ["claude", "opus"],
    sweeper: ["claude", "sonnet"],
    status: "open",
  },
  {
    name: "an alias meets an id of another family",
    fixer: ["claude", "sonnet"],
    sweeper: ["claude", "claude-opus-5-5"],
    status: "open",
  },
  {
    name: "an alias meets an id of its own family",
    fixer: ["claude", "opus"],
    sweeper: ["claude", "claude-opus-5-5"],
    status: "open",
  },
  {
    name: "the ids differ only in case and a variant suffix",
    fixer: ["claude", "claude-opus-5-5"],
    sweeper: ["claude", "Claude-Opus-5-5[1m]"],
    status: "open",
  },
  {
    name: "one id is a dated build of the other",
    fixer: ["claude", "claude-opus-5-5"],
    sweeper: ["claude", "claude-opus-5-5-20261101"],
    status: "open",
  },
  {
    name: "two versioned ids name different Models",
    fixer: ["claude", "claude-opus-5-5"],
    sweeper: ["claude", "claude-sonnet-5-5"],
    status: "fixed",
  },
  {
    name: "the Harnesses differ, though neither Model is known",
    fixer: ["claude", null],
    sweeper: ["codex", null],
    status: "fixed",
  },
];

for (const { name, fixer, sweeper, status } of CASES)
  test(`on one Harness only a Model known to be distinct confirms a fix: ${name}`, () => {
    const s = new Scenario();
    const fixing = agent("fixer-session", ...fixer);

    s.start(fixing);
    s.record(fixing, draft("SQL injection in the search route"));
    s.finish(fixing);
    s.fix(fixing, 1);

    expect(s.sweep(agent("sweeper-session", ...sweeper), [1])).toBeNull();
    expect(s.at(1).status).toBe(status);
  });
