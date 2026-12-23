import { expect, test } from "bun:test";
import {
  LayerRun,
  ReviewSubject,
  RiskSummary,
  RiskSummaryLayers,
  RiskSummaryRef,
  SessionId,
  type Turn,
} from "@polaris/protocol";
import { Effect } from "effect";
import { summary } from "../review/review.testing.ts";
import { turn } from "../thread/daemon.testing.ts";
import { isReviewed, turnSummary } from "./turnSummary.ts";

const ended = turn(1, {
  checkpointAfter: "refs/polaris/checkpoints/s/t/after",
  checkpointAfterCommit: "84d3a0e",
});

const other = turn(0);

const done = summary("completed");

const { id, key, workspaceId, checkoutId, status, layers, reviewer, cost, note } = done;

const { findings, startedAt, endedAt } = done;

const fields = {
  id,
  key,
  workspaceId,
  checkoutId,
  status,
  layers,
  reviewer,
  cost,
  note,
  findings,
  startedAt,
  endedAt,
};

const about = (subject: ReviewSubject) => new RiskSummary({ ...fields, subject });

const turns = (first: Turn | null, last: Turn, sessionId = last.sessionId) =>
  about(
    ReviewSubject.cases.SessionTurns.make({
      sessionId,
      firstTurnId: first?.id ?? null,
      lastTurnId: last.id,
    })
  );

const ask = (held: RiskSummary | null, asked: Array<RiskSummaryRef> = []) => ({
  asked,
  ask: (ref: RiskSummaryRef) =>
    Effect.sync(() => {
      asked.push(ref);

      return held;
    }),
});

test("a Turn's summary is asked for by its checkpoint's commit, not its ref (ENG-1680)", () => {
  const held = turns(ended, ended);
  const host = ask(held);

  expect(Effect.runSync(turnSummary(host.ask, "/repo", ended))).toBe(held);
  expect(host.asked).toEqual([
    RiskSummaryRef.cases.LatestAt.make({ repo: "/repo", head: "84d3a0e" }),
  ]);
});

test("a summary at the same commit about anything but this Turn is not its review", () => {
  const strangers = {
    "another agent session in the folder": turns(ended, ended, SessionId.make("s-other")),
    "another Turn that ended there": turns(other, other),
    "every Turn up to this one": turns(null, ended),
    "a pull request": about(
      ReviewSubject.cases.PullRequest.make({
        pullRequest: { repo: { host: "github.com", owner: "Acme", name: "App" }, number: 42 },
        baseRef: "main",
      })
    ),
  };

  for (const [name, held] of Object.entries(strangers))
    expect(Effect.runSync(turnSummary(ask(held).ask, "/repo", ended)), name).toBeNull();
});

test("a Turn with no recorded commit has no summary to ask for", () => {
  const host = ask(turns(other, other));

  expect(Effect.runSync(turnSummary(host.ask, "/repo", other))).toBeNull();
  expect(host.asked).toEqual([]);
});

test("the rules that run after every Turn don't count as its review", () => {
  const ran = (agent: LayerRun["status"]) =>
    isReviewed(
      new RiskSummary({
        ...fields,
        subject: done.subject,
        layers: new RiskSummaryLayers({
          rules: new LayerRun({ status: "completed", note: null }),
          agent: new LayerRun({ status: agent, note: null }),
        }),
      })
    );

  expect(ran("skipped")).toBe(false);
  expect(ran("running")).toBe(true);
  expect(ran("completed")).toBe(true);
  expect(ran("failed")).toBe(true);
});
