/** 03-10: the Data Source Approval card says what was sent, what the Host did with it, and why. */
import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type ApprovalRequest, TurnId, Sequence } from "@polaris/protocol";
import { Predicate } from "effect";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { FIXTURE_SESSIONS, fixtureDataApproval } from "../preview/fixtures.ts";
import type { SourcesView } from "../data/hooks.tsx";
import { DataSourceApprovalCard } from "./DataSourceApprovalCard.tsx";
import { APPROVED, NOT_APPROVED } from "./listed.testing.ts";
import { deny } from "../../needs-you/respond.ts";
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

const fresh = (): ApprovalRequest =>
  fixtureDataApproval(FIXTURE_SESSIONS.backfill.id, TurnId.make("turn-5"), undefined, {
    id: `r-answer-${++next}`,
  });

const card = (request: ApprovalRequest, sources: SourcesView = NOT_APPROVED) => {
  const target = dataSourceTarget(request);

  if (target === null) throw new Error("the fixture is a Data Source Approval");

  return (
    <DataSourceApprovalCard
      hostKey="local"
      request={request}
      target={target}
      who="Backfill currency"
      hostLabel="Mac Studio"
      sources={sources}
    />
  );
};

const sentCount = () =>
  bridge.sent("dispatch").filter(({ command }) => Predicate.isTagged(command, "RespondToApproval"))
    .length;

/** Holds every dispatch until `release` answers it. */
const holdDispatch = () => {
  const waiting: Array<(ok: boolean) => void> = [];

  bridge.answer(
    "dispatch",
    () =>
      new Promise((resolve) => {
        waiting.push((ok) =>
          resolve(
            ok
              ? { ok: true, value: { sequence: Sequence.make(1) } }
              : { ok: false, error: { code: "CommandRejected", message: "no such request" } }
          )
        );
      })
  );

  return (ok: boolean) => act(async () => waiting.shift()?.(ok));
};

const line = () => screen.getByTestId("data-approval-settled").textContent;

test("Approve says Approving until the Host accepts it, then Approved", async () => {
  const release = holdDispatch();

  render(card(fresh()));
  fireEvent.click(screen.getByTestId("data-approval-approve"));

  expect(line()).toBe("Approving…");
  expect(screen.queryByTestId("data-approval-approve")).toBeNull();

  await release(true);
  await waitFor(() => expect(line()).toBe("Approved. Agents can read it now."));
});

test("a refused Approve never said Approved, and opens again saying it didn't go through", async () => {
  const release = holdDispatch();

  render(card(fresh()));
  fireEvent.click(screen.getByTestId("data-approval-approve"));

  expect(line()).not.toBe("Approved. Agents can read it now.");

  await release(false);
  await waitFor(() => expect(screen.queryByTestId("data-approval-approve")).not.toBeNull());
  expect(screen.getByTestId("data-approval-problem").textContent).toBe(
    "Couldn't approve it. Try again."
  );
});

test("a refused automatic answer for an approved target says it was tried, and isn't sent again", async () => {
  const release = holdDispatch();
  const request = fresh();
  const view = render(card(request));

  view.rerender(card(request, APPROVED));
  await waitFor(() => expect(sentCount()).toBe(1));
  await release(false);

  await waitFor(() =>
    expect(screen.getByTestId("data-approval-problem").textContent).toBe(
      "Approved already, but the answer didn't reach the host. Approve to let the agent go on."
    )
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(sentCount()).toBe(1);
});

test("a Deny here beside a target approved on another device never says Denied", async () => {
  const release = holdDispatch();
  const request = fresh();
  const view = render(card(request));

  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  await release(true);
  await waitFor(() => expect(line()).toBe("Denied. No agent can reach it."));

  view.rerender(card(request, APPROVED));

  expect(line()).toBe("Approved already. Agents can read it now.");
});

test("one answer at a time: a second view's Approve while one is in flight sends nothing", async () => {
  const release = holdDispatch();
  const request = fresh();

  render(
    <>
      {card(request)}
      {card(request)}
    </>
  );
  const [first] = screen.getAllByTestId("data-approval-approve");

  if (first === undefined) throw new Error("no Approve");
  fireEvent.click(first);

  expect(screen.getAllByTestId("data-approval-settled").map((s) => s.textContent)).toEqual([
    "Approving…",
    "Approving…",
  ]);
  await release(true);
  await waitFor(() => expect(sentCount()).toBe(1));
});

test("the inbox's Deny while the card's Approve is in flight sends nothing, and the card shows what the Host took", async () => {
  const release = holdDispatch();
  const request = fresh();

  render(card(request));
  fireEvent.click(screen.getByTestId("data-approval-approve"));

  const inbox = deny({ hostKey: "local", sessionId: request.sessionId, request });

  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(sentCount()).toBe(1);
  await release(true);
  expect(await inbox).toBe(false);
  await waitFor(() => expect(line()).toBe("Approved. Agents can read it now."));
});

test("a dispatch that throws opens the card again, saying it didn't go through", async () => {
  bridge.answer("dispatch", () => Promise.reject(new Error("the bridge closed")));

  render(card(fresh()));
  fireEvent.click(screen.getByTestId("data-approval-approve"));

  await waitFor(() =>
    expect(screen.getByTestId("data-approval-problem").textContent).toBe(
      "Couldn't approve it. Try again."
    )
  );
  expect(screen.queryByTestId("data-approval-approve")).not.toBeNull();
});

test("the scope can't change while the answer is in flight, and can again once it's refused", async () => {
  const release = holdDispatch();

  const scopes = () =>
    screen
      .getAllByRole<HTMLInputElement>("radio")
      .map((radio) => radio.closest("fieldset")?.disabled);

  render(card(fresh()));
  fireEvent.click(screen.getByTestId("data-approval-approve"));

  expect(new Set(scopes())).toEqual(new Set([true]));

  await release(false);
  await waitFor(() => expect(new Set(scopes())).toEqual(new Set([false])));
});
