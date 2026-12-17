import "../../../test/dom.testing.ts";
import { SessionId, TaskDefinition, TaskId } from "@polaris/protocol";
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { asPlain } from "../../../store/plain.ts";
import { buildRail, NO_FACTS, plainFacts, type SetupFact } from "../model/index.ts";
import { c1Record, STUDIO } from "../preview/graph.ts";
import { largeRecord } from "../preview/large.ts";
import { setupRun } from "../preview/setup.ts";
import { type RowHandlers, RowView } from "./rows.tsx";
import { ViewerContext } from "./viewer.ts";
import { standInBridge } from "../../bridge.ts";
import { actAs, CLIENTS } from "../../../test/client.testing.ts";

afterEach(cleanup);

afterEach(() => standInBridge(null));

const noop = () => undefined;

const HANDLERS: RowHandlers = {
  onToggleGroup: noop,
  onFocus: noop,
  onReview: noop,
  onApprove: noop,
  onRetrySetup: noop,
  onStartWorker: noop,
  onProposal: noop,
  onHandover: noop,
  onRound: noop,
  onLoop: noop,
  endConfirm: null,
  onConfirmEnd: noop,
  menu: () => null,
};

const failedSetup = (taskId: string, minutesAgo = 1): SetupFact => ({
  run: asPlain(setupRun(taskId, "failed", minutesAgo, 1)),
  hostKey: "local",
  hostId: STUDIO,
  sessionId: SessionId.make(`worker-${taskId}`),
  remoteHost: null,
  failed: true,
});

const buttonLabels = (container: HTMLElement) =>
  within(container)
    .queryAllByRole("button")
    .map((b) => b.textContent ?? "");

// Retrying a setup and starting a worker are Desktop App only (ENG-1705).
describe.each(CLIENTS)("02-3 · Task row actions in the %s", (client) => {
  const web = client === "Web App";

  test("in a 100+ task Constellation (oneLine), a Task whose setup failed still shows Retry (Desktop App) and Open the log", () => {
    actAs(client);
    const record = largeRecord();

    // X1 is a waiting task with no Attempt in largeRecord (132 tasks >= LARGE=100).
    const facts = plainFacts({
      setup: (taskId) => (taskId === "X1" ? failedSetup("X1") : null),
    });

    const rail = buildRail(record, facts);
    const row = rail.tasks.find((t) => t.task.id === "X1");

    expect(rail.large).toBe(true);
    expect(row?.line).toBeNull();
    expect(row?.setup?.failed).toBe(true);

    if (row === undefined) throw new Error("X1 exists in largeRecord");
    const { container } = render(<RowView row={row} on={HANDLERS} large step={16} />);

    expect(buttonLabels(container)).toEqual(web ? ["Open the log"] : ["Retry", "Open the log"]);
  });

  test("in a 100+ task Constellation (oneLine), a stalled worker still shows Start (Desktop App)", () => {
    actAs(client);
    const record = largeRecord();
    const stalledSince = new Date(Date.now() - 12 * 60_000).toISOString();

    const facts = plainFacts({
      worker: (a) =>
        a.taskId === "B1"
          ? { ...NO_FACTS, activeTurn: false, firstTurn: false, slotHeldSince: stalledSince }
          : NO_FACTS,
    });

    const rail = buildRail(record, facts);
    const row = rail.tasks.find((t) => t.task.id === "B1");

    expect(rail.large).toBe(true);
    expect(row?.line).toBeNull();
    expect(row?.look.attention?.kind).toBe("stalled");

    if (row === undefined) throw new Error("B1 exists in largeRecord");
    const { container } = render(<RowView row={row} on={HANDLERS} large step={16} />);

    expect(buttonLabels(container)).toEqual(web ? [] : ["Start"]);
  });

  test("a worker's proposal offers Accept and Decline only in the Desktop App", () => {
    actAs(client);
    const base = c1Record();
    const by = base.constellation.attempts[0]?.id;

    if (by === undefined) throw new Error("C1 has an Attempt");

    const record = {
      ...base,
      proposals: [
        {
          proposalId: "p-1",
          by,
          task: asPlain(
            new TaskDefinition({
              id: TaskId.make("N9"),
              title: "Cache the feed",
              kind: "task",
              brief: "",
            })
          ),
          at: "2026-12-01T12:00:00Z",
        },
      ],
    };

    const row = buildRail(record, plainFacts()).rows.find((r) => r.kind === "proposal");

    if (row === undefined) throw new Error("the proposal has a row");
    const { container } = render(<RowView row={row} on={HANDLERS} large={false} step={16} />);

    expect(buttonLabels(container)).toEqual(web ? [] : ["Accept", "Decline"]);
  });
});

describe("02-3 · Task row second line and actions", () => {
  test("a failed setup newer than a promoted Claim shows only Retry and Open the log, not Accept/Send back too", () => {
    const record = c1Record({ state: "paused" });

    // B1's Attempt started 41m ago and is in review (promoted because paused); setup failed 1m ago.
    const facts = plainFacts({
      setup: (taskId) => (taskId === "B1" ? failedSetup("B1", 1) : null),
    });

    const rail = buildRail(record, facts);
    const row = rail.tasks.find((t) => t.task.id === "B1");

    expect(row?.setup?.failed).toBe(true);
    expect(row?.promoted).toBe(true);

    if (row === undefined) throw new Error("B1 exists in c1Record");
    const { container } = render(<RowView row={row} on={HANDLERS} large={false} step={16} />);

    expect(buttonLabels(container)).toEqual(["Retry", "Open the log"]);
  });

  test("a Navigator never sees Open the log (or Retry) on a failed setup row", () => {
    const record = c1Record();

    const facts = plainFacts({
      setup: (taskId) => (taskId === "C1" ? failedSetup("C1", 1) : null),
    });

    const rail = buildRail(record, facts);
    const row = rail.tasks.find((t) => t.task.id === "C1");

    if (row === undefined) throw new Error("C1 exists in c1Record");

    const { container } = render(
      <ViewerContext.Provider value={{ role: "navigator", sessionId: "nav-1" }}>
        <RowView row={row} on={HANDLERS} large={false} step={16} />
      </ViewerContext.Provider>
    );

    expect(buttonLabels(container)).toEqual([]);
  });
});
