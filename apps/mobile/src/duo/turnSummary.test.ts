import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import {
  type Capability,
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

const OLDER: ReadonlyArray<Capability> = ["review.latest-summary"];

const NEWER: ReadonlyArray<Capability> = ["review.latest-summary", "review.turn-summary"];

/** A Host holding `held` at the Turn's commit, newest last, answering as the Daemon does. */
const host = (capabilities: ReadonlyArray<Capability>, held: ReadonlyArray<RiskSummary>) => {
  const asked: Array<RiskSummaryRef> = [];

  const at = (head: string, wanted: (summary: RiskSummary) => boolean) =>
    head === "84d3a0e" ? (held.findLast(wanted) ?? null) : null;

  const ask = ({ ref }: { readonly ref: RiskSummaryRef }) =>
    Effect.sync(() => {
      asked.push(ref);

      return RiskSummaryRef.match(ref, {
        ById: () => null,
        ByKey: () => null,
        LatestAt: ({ head }) => at(head, () => true),
        OfTurn: ({ head, sessionId, turnId }) =>
          at(
            head,
            ({ subject }) =>
              ReviewSubject.guards.SessionTurns(subject) &&
              subject.sessionId === sessionId &&
              subject.firstTurnId === turnId &&
              subject.lastTurnId === turnId
          ),
      });
    });

  // SAFETY: a stand-in for the one RPC the read makes, answering as its caller reads it.
  const only = { "review.riskSummary": ask as DaemonClient["review.riskSummary"] };

  // SAFETY: the read calls nothing else of the client.
  return { asked, capabilities, client: only as DaemonClient };
};

const read = (on: ReturnType<typeof host>, of: Turn = ended) =>
  Effect.runSync(turnSummary(on, "/repo", of));

const strangers = {
  "another agent session in the folder": turns(ended, ended, SessionId.make("s-other")),
  "another Turn that ended there": turns(other, other),
  "every Turn up to this one": turns(null, ended),
  "a range of Turns that ends with it": turns(other, ended),
  "a pull request": about(
    ReviewSubject.cases.PullRequest.make({
      pullRequest: { repo: { host: "github.com", owner: "Acme", name: "App" }, number: 42 },
      baseRef: "main",
    })
  ),
};

test("a Turn's review is found behind newer summaries at its commit (ENG-1790)", () => {
  const held = turns(ended, ended);

  for (const [name, newer] of Object.entries(strangers))
    expect(read(host(NEWER, [held, newer])), name).toBe(held);
});

test("an older Host is asked only for the newest at the Turn's commit, not its ref (ENG-1680)", () => {
  const held = turns(ended, ended);
  const older = host(OLDER, [held]);

  expect(read(older)).toBe(held);
  expect(older.asked).toEqual([
    RiskSummaryRef.cases.LatestAt.make({ repo: "/repo", head: "84d3a0e" }),
  ]);
});

test("a summary at the same commit about anything but this Turn is not its review", () => {
  for (const [name, held] of Object.entries(strangers))
    expect(read(host(OLDER, [held])), name).toBeNull();
});

test("a Host that can't look one up, or a Turn with no recorded commit, is asked nothing", () => {
  const oldest = host([], [turns(ended, ended)]);
  const uncommitted = host(NEWER, [turns(other, other)]);

  expect(read(oldest)).toBeNull();
  expect(oldest.asked).toEqual([]);
  expect(read(uncommitted, other)).toBeNull();
  expect(uncommitted.asked).toEqual([]);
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
