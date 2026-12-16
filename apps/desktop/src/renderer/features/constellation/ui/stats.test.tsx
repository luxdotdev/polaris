import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { ConstellationStatsView, Result } from "../../../../shared/api.ts";
import { asPlain } from "../../../store/plain.ts";
import { standInBridge } from "../../bridge.ts";
import type { ConstellationRecord } from "../model/index.ts";
import { c1Record } from "../preview/graph.ts";
import { statsFixture } from "../preview/stats.ts";
import { StatsPopover } from "./stats.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

let hosts = 0;

/** A Lead's Host whose `constellation.stats` answers only when the test says so. */
const heldStats = () => {
  const replies: Array<(result: Result<ConstellationStatsView>) => void> = [];

  standInBridge({
    request: () =>
      // SAFETY: only constellation.stats is asked here, and it resolves with its own output.
      new Promise((resolve) => replies.push(resolve)) as never,
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  });

  hosts += 1;

  return { replies, hostKey: `stats-host-${hosts}` };
};

const at = (revision: number): ConstellationRecord => {
  const record = c1Record();

  return { ...record, constellation: { ...asPlain(record.constellation), revision } };
};

const popover = (hostKey: string, record: ConstellationRecord) => (
  <TooltipProvider>
    <StatsPopover hostKey={hostKey} record={record} open onOpenChange={() => undefined} />
  </TooltipProvider>
);

const WAITING = "Reading the constellation's history…";

test("a new revision while open keeps the last stats on show until its own arrive (02-9)", async () => {
  const { replies, hostKey } = heldStats();
  const view = render(popover(hostKey, at(10)));

  await waitFor(() => expect(replies).toHaveLength(1));
  await act(async () => {
    replies[0]?.({ ok: true, value: statsFixture(10) });
  });
  await waitFor(() => expect(screen.queryByText(WAITING)).toBeNull());

  view.rerender(popover(hostKey, at(11)));
  await waitFor(() => expect(replies).toHaveLength(2));

  expect(screen.queryByText(WAITING)).toBeNull();
  expect(screen.getByText(/^As of/)).not.toBeNull();
});

test("a failed refresh keeps the last stats and offers Retry, which asks again (02-9)", async () => {
  const { replies, hostKey } = heldStats();
  const view = render(popover(hostKey, at(20)));

  await waitFor(() => expect(replies).toHaveLength(1));
  await act(async () => {
    replies[0]?.({ ok: true, value: statsFixture(20) });
  });
  await waitFor(() => expect(screen.queryByText(WAITING)).toBeNull());
  view.rerender(popover(hostKey, at(21)));
  await waitFor(() => expect(replies).toHaveLength(2));
  await act(async () => {
    replies[1]?.({ ok: false, error: { code: "Unknown", message: "Host busy" } });
  });

  await waitFor(() => expect(screen.getByText(/Couldn't refresh stats/)).not.toBeNull());
  expect(screen.queryByText(WAITING)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(replies).toHaveLength(3));
});

test("closed and opened again at the same revision, the stats show at once (02-9)", async () => {
  const { replies, hostKey } = heldStats();

  const closed = (open: boolean) => (
    <TooltipProvider>
      <StatsPopover hostKey={hostKey} record={at(30)} open={open} onOpenChange={() => undefined} />
    </TooltipProvider>
  );

  const view = render(closed(true));

  await waitFor(() => expect(replies).toHaveLength(1));
  await act(async () => {
    replies[0]?.({ ok: true, value: statsFixture(30) });
  });
  await waitFor(() => expect(screen.queryByText(WAITING)).toBeNull());
  view.rerender(closed(false));
  view.rerender(closed(true));

  expect(screen.queryByText(WAITING)).toBeNull();
  expect(replies).toHaveLength(1);
});
