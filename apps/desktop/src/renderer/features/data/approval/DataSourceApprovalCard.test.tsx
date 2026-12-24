import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type ApprovalRequest, TurnId } from "@polaris/protocol";
import { Predicate } from "effect";
import { Decisions } from "../../../commands.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { drained } from "../../session/drain.testing.ts";
import { FIXTURE_SESSIONS, fixtureDataApproval } from "../preview/fixtures.ts";
import type { SourcesView } from "../data/hooks.tsx";
import { DataSourceApprovalCard } from "./DataSourceApprovalCard.tsx";
import {
  APPROVED,
  APPROVED_BEFORE,
  APPROVED_UNNUMBERED,
  FAILED_APPROVED,
  NOT_APPROVED,
} from "./listed.testing.ts";
import { clearDecisions } from "./decide.ts";
import { dataSourceTarget } from "./model.ts";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  clearDecisions();
});

let next = 0;

/** A fresh request each test: what one decided stays decided in every view. */
const fresh = (): ApprovalRequest =>
  fixtureDataApproval(FIXTURE_SESSIONS.backfill.id, TurnId.make("turn-5"), undefined, {
    id: `r-card-${++next}`,
  });

const card = (
  request: ApprovalRequest,
  sources: SourcesView = NOT_APPROVED,
  revokeWins = true,
  theirs = false
) => {
  const target = dataSourceTarget(request);

  if (target === null) throw new Error("the fixture is a Data Source Approval");

  return (
    <DataSourceApprovalCard
      hostKey="local"
      request={request}
      target={target}
      who="Backfill currency"
      hostLabel="Vega Studio"
      theirs={theirs}
      sources={sources}
      revokeWins={revokeWins}
    />
  );
};

const decisions = () =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "RespondToApproval") ? [command.decision] : []
    );

test("it names the target, who asks in glossary words, and the Host that remembers it", () => {
  render(card(fresh()));

  expect(screen.getByRole("heading").textContent).toBe("Let agents read analytics?");
  expect(screen.getByTestId("data-approval").textContent).toContain(
    "Backfill currency wants to read analytics. No agent can reach it until you approve it."
  );
  expect(screen.getByTestId("data-approval-target").textContent).toContain("backfill-currency");
  expect(screen.getByTestId("data-approval").textContent).toContain("Remembered on Vega Studio");
});

// ENG-1283: the footer line is a sentence-case caption; the well inside the bordered card is flat.
test("its footer reads as a caption and its target well has no hairline inside the card", () => {
  render(card(fresh()));

  const remembered = screen.getByTestId("data-approval-remembered");

  expect(remembered.textContent).toBe("Remembered on Vega Studio");
  expect(remembered.className).not.toMatch(/uppercase|font-mono/);
  expect(screen.getByTestId("data-approval").className).toMatch(/(^|\s)border(\s|$)/);
  expect(screen.getByTestId("data-approval-target").className).not.toMatch(/(^|\s)border(\s|$)/);
});

test("Approve sends the scope chosen, remembered", async () => {
  render(card(fresh()));

  fireEvent.click(screen.getByRole("radio", { name: /Every database on this server/ }));
  fireEvent.click(screen.getByTestId("data-approval-approve"));

  await waitFor(() =>
    expect(decisions()).toEqual([Decisions.Allow({ remember: true, dataScope: "server" })])
  );
});

// The Host refuses a Teammate's Allow that carries a scope (ENG-1628).
test("on a Host shared with you it allows once, with no scope to pick", async () => {
  render(card(fresh(), NOT_APPROVED, true, true));

  expect(screen.queryAllByRole("radio")).toEqual([]);
  expect(screen.getByTestId("data-approval").textContent).not.toContain("Remembered on");
  fireEvent.click(screen.getByRole("button", { name: "Allow once" }));

  await waitFor(() => expect(decisions()).toEqual([Decisions.Allow({ remember: false })]));
  await waitFor(() =>
    expect(screen.getByTestId("data-approval-settled").textContent).toBe(
      "Allowed once. The next read asks again."
    )
  );
});

test("Deny denies", async () => {
  render(card(fresh()));

  fireEvent.click(screen.getByRole("button", { name: "Deny" }));

  await waitFor(() => expect(decisions()).toEqual([Decisions.Deny({ reason: null })]));
});

test("two views of one request share the scope, and a decision in one settles both (F3)", async () => {
  const request = fresh();

  render(
    <>
      {card(request)}
      {card(request)}
    </>
  );
  const [first] = screen.getAllByRole("radio", { name: /Every database on this server/ });

  if (first === undefined) throw new Error("no scope");
  fireEvent.click(first);

  expect(
    screen
      .getAllByRole<HTMLInputElement>("radio", { name: /Every database on this server/ })
      .map((r) => r.checked)
  ).toEqual([true, true]);

  const [approve] = screen.getAllByTestId("data-approval-approve");

  if (approve === undefined) throw new Error("no Approve");
  fireEvent.click(approve);

  expect(screen.queryAllByTestId("data-approval-approve")).toHaveLength(0);
  await waitFor(() =>
    expect(screen.getAllByTestId("data-approval-settled").map((s) => s.textContent)).toEqual([
      "Approved. Agents can read it now.",
      "Approved. Agents can read it now.",
    ])
  );
  expect(decisions()).toHaveLength(1);
});

test("a request whose target is approved while it waits settles itself, once (F3)", async () => {
  const request = fresh();
  const view = render(card(request));

  view.rerender(card(request, APPROVED));

  expect(screen.getByTestId("data-approval-settled").textContent).toBe(
    "Approved already. Letting the agent go on…"
  );
  await waitFor(() =>
    expect(screen.getByTestId("data-approval-settled").textContent).toBe(
      "Approved. Agents can read it now."
    )
  );
  // Sent for the user, it lets this request go on and leaves no rule on the Host.
  expect(decisions()).toEqual([Decisions.Allow({ remember: false })]);
});

test.each([
  ["read before the card showed the request", APPROVED],
  ["kept through a failed feed", FAILED_APPROVED],
] as const)(
  "a list that says approved %s never answers for the user (V-387)",
  async (_case, sources) => {
    render(card(fresh(), sources));
    await act(drained);

    expect(decisions()).toEqual([]);
    expect(screen.queryByTestId("data-approval-approve")).not.toBeNull();
  }
);

test("a list from before the revoke, arriving after the new request, never answers it (V-496)", async () => {
  const request = fresh();
  const view = render(card(request, NOT_APPROVED));

  view.rerender(card(request, APPROVED_BEFORE));
  await act(drained);
  expect(decisions()).toEqual([]);
  expect(screen.queryByTestId("data-approval-approve")).not.toBeNull();

  // The Host's own approval of it, recorded after the request, still settles it.
  view.rerender(card(request, APPROVED));
  await waitFor(() => expect(decisions()).toEqual([Decisions.Allow({ remember: false })]));
});

test.each([
  ["the approval isn't numbered", {}, APPROVED_UNNUMBERED],
  ["the request isn't numbered", { afterSequence: null }, APPROVED],
] as const)(
  "from an older Daemon, where %s, the card asks (V-496)",
  async (_case, change, listed) => {
    const request = fixtureDataApproval(
      FIXTURE_SESSIONS.backfill.id,
      TurnId.make("turn-5"),
      undefined,
      {
        id: "r-older-daemon",
        ...change,
      }
    );

    const view = render(card(request, NOT_APPROVED));

    view.rerender(card(request, listed));
    await act(drained);
    expect(decisions()).toEqual([]);
    expect(screen.queryByTestId("data-approval-approve")).not.toBeNull();
  }
);

test("on a Host where a revoke can't beat a late answer, a target approved while it waits still asks (ENG-1754)", async () => {
  const request = fresh();
  const view = render(card(request, NOT_APPROVED, false));

  view.rerender(card(request, APPROVED, false));
  await act(drained);

  expect(decisions()).toEqual([]);
  expect(screen.queryByTestId("data-approval-settled")).toBeNull();

  // Its Daemon upgraded, the list kept from before may hide a revoke the old one took.
  view.rerender(card(request, APPROVED, true));
  await act(drained);
  expect(decisions()).toEqual([]);

  // The user's own Deny still says what the list shows: agents can read it already.
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  await waitFor(() =>
    expect(screen.getByTestId("data-approval-settled").textContent).toBe(
      "Approved already. Agents can read it now."
    )
  );
});
