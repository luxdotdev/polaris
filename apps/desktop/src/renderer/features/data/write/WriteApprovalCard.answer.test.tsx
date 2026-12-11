/** 04-1: one answer per write approval, whatever remounts, refusals or rejections come between. */
import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ApprovalRequest } from "@polaris/protocol";
import { Predicate } from "effect";
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { Decisions } from "../../../commands.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { WriteOutcome } from "../../../store/sessionModel.ts";
import { FIXTURE_SOURCES } from "../preview/fixtures.ts";
import { fixtureWriteApproval } from "../preview/writeFixtures.ts";
import { answers } from "./answer.ts";
import { denyStore, openDeny } from "./deny.ts";
import type { DataWrite } from "./model.ts";
import { WriteApprovalCard } from "./WriteApprovalCard.tsx";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  answers.clear();
  denyStore.setState({}, true);
});

const [APP] = FIXTURE_SOURCES;

const card = (request: ApprovalRequest, outcome: WriteOutcome | null = null) => (
  <WriteApprovalCard
    hostKey="local"
    request={request}
    // SAFETY: fixtureWriteApproval always carries a dataWrite.
    write={request.dataWrite as DataWrite}
    who="Backfill currency"
    source={APP}
    outcome={outcome}
    entry={undefined}
  />
);

const decisions = () =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "RespondToApproval") ? [command.decision] : []
    );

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
              ? { ok: true, value: { sequence: null } }
              : { ok: false, error: { code: "Refused", message: "no" } }
          )
        );
      })
  );

  return (ok: boolean) => act(async () => waiting.shift()?.(ok));
};

test("a card remounted while its Run is in flight stays sending and sends nothing more", async () => {
  holdDispatch();
  const request = fixtureWriteApproval();
  const first = render(card(request));

  fireEvent.click(screen.getByTestId("data-write-run"));
  await waitFor(() => expect(decisions()).toHaveLength(1));
  first.unmount();

  render(card(request));
  const run = screen.getByTestId("data-write-run");

  expect(run.hasAttribute("disabled")).toBe(true);
  fireEvent.click(run);
  fireEvent.keyDown(screen.getByTestId("data-write"), { key: "Enter", metaKey: true });
  expect(decisions()).toEqual([Decisions.Allow({ remember: false })]);
});

test("Run shows sending until the Daemon accepts, then settles; a refusal reopens Run and Deny", async () => {
  const release = holdDispatch();

  render(card(fixtureWriteApproval()));
  fireEvent.click(screen.getByTestId("data-write-run"));

  await waitFor(() => expect(decisions()).toHaveLength(1));
  expect(screen.queryByTestId("data-write-settled")).toBeNull();
  expect(screen.getByTestId("data-write-run").textContent).toContain("Running");

  await release(false);
  expect(screen.getByTestId("data-write-run").hasAttribute("disabled")).toBe(false);
  expect(screen.getByTestId("data-write-deny-open").hasAttribute("disabled")).toBe(false);

  fireEvent.click(screen.getByTestId("data-write-run"));
  await waitFor(() => expect(decisions()).toHaveLength(2));
  await release(true);
  expect(screen.getByTestId("data-write-settled").textContent).toBe("Allowed 214-row update");
});

test("a send that rejects never shows the write as settled", async () => {
  bridge.answer("dispatch", () => Promise.reject(new Error("bridge gone")));
  render(card(fixtureWriteApproval()));

  fireEvent.click(screen.getByTestId("data-write-run"));
  await waitFor(() => expect(decisions()).toHaveLength(1));
  await act(async () => undefined);

  expect(screen.queryByTestId("data-write-settled")).toBeNull();
  expect(screen.getByTestId("data-write-run").hasAttribute("disabled")).toBe(false);
});

test("an outcome from elsewhere closes the Deny field and drops its draft", async () => {
  const request = fixtureWriteApproval();
  const key = hostApprovalKey("local", request);
  const deny = () => denyStore.getState()[key] ?? { open: false, draft: "" };

  openDeny(key);
  const view = render(card(request));

  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Use EUR" } });
  expect(deny()).toMatchObject({ open: true, draft: "Use EUR" });

  view.rerender(card(request, { kind: "denied", reason: "answered in the inbox" }));

  await waitFor(() => expect(deny()).toMatchObject({ open: false, draft: "" }));
});
