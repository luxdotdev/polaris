/** 04-1: one answer per write approval, whatever remounts, refusals or rejections come between. */
import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type ApprovalRequest, Sequence } from "@polaris/protocol";
import { Predicate } from "effect";
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { Decisions } from "../../../commands.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { WriteOutcome } from "../../../store/sessionModel.ts";
import { FIXTURE_SOURCES } from "../preview/fixtures.ts";
import { fixtureWriteApproval } from "../preview/writeFixtures.ts";
import { answers } from "./answer.ts";
import { askDenyReason, denyStore, openDeny } from "./deny.ts";
import type { DataWrite } from "./model.ts";
import { seeWrites } from "./seen.testing.tsx";
import { WriteApprovalCard } from "./WriteApprovalCard.tsx";

let bridge: FakeBridge;

let unsee: () => void;

beforeEach(() => {
  bridge = installFakeBridge();
  // Every card here is in front of the user, so Run may send (V-392).
  unsee = seeWrites();
});

afterEach(() => {
  unsee();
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
              ? { ok: true, value: { sequence: Sequence.make(1) } }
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

test("a Deny draft goes when the last view of its card closes, the request still pending (V-386)", async () => {
  const request = fixtureWriteApproval();
  const key = hostApprovalKey("local", request);

  openDeny(key);
  const first = render(card(request));
  const second = render(card(request));

  fireEvent.change(screen.getAllByRole("textbox")[0] ?? document.body, {
    target: { value: "sentinel: pasted by mistake" },
  });
  first.unmount();

  // The only view of another request, closed after: once its draft goes, this one's would have.
  const other = fixtureWriteApproval();
  const otherKey = hostApprovalKey("local", other);

  openDeny(otherKey);
  render(card(other)).unmount();
  await waitFor(() => expect(otherKey in denyStore.getState()).toBe(false));

  // Another view still shows it: the draft stays.
  expect(denyStore.getState()[key]?.draft).toBe("sentinel: pasted by mistake");

  second.unmount();
  await waitFor(() => expect(key in denyStore.getState()).toBe(false));
});

test("asking for a Deny reason while Run is in flight never shows Denying", async () => {
  const release = holdDispatch();
  const request = fixtureWriteApproval();

  render(card(request));
  fireEvent.click(screen.getByTestId("data-write-run"));
  await waitFor(() => expect(decisions()).toHaveLength(1));

  // The inbox, a notification or ⌘⇧D asks for the reason meanwhile.
  act(() => askDenyReason(hostApprovalKey("local", request)));

  expect(screen.getByTestId("data-write").textContent).not.toContain("Denying");
  expect(screen.getByTestId("data-write-run").textContent).toContain("Running");
  expect(screen.queryByRole("textbox")).toBeNull();

  // Refused, Run and Deny reopen, and the reason it asked for shows.
  await release(false);
  expect(screen.getByRole("textbox").hasAttribute("disabled")).toBe(false);
});

test("a Deny in flight shows Denying with its reason locked", async () => {
  holdDispatch();
  const request = fixtureWriteApproval();

  openDeny(hostApprovalKey("local", request));
  render(card(request));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Use EUR" } });
  fireEvent.click(screen.getByTestId("data-write-deny-send"));
  await waitFor(() => expect(decisions()).toHaveLength(1));

  expect(screen.getByTestId("data-write-deny-send").textContent).toBe("Denying…");
  expect(screen.getByRole("textbox").hasAttribute("disabled")).toBe(true);
});

test("once the Daemon's outcome lands, the answer's entry is forgotten", async () => {
  const release = holdDispatch();
  const request = fixtureWriteApproval();
  const key = hostApprovalKey("local", request);
  const view = render(card(request));

  fireEvent.click(screen.getByTestId("data-write-run"));
  await waitFor(() => expect(decisions()).toHaveLength(1));
  await release(true);
  expect(answers.get(key).value).toBe("done");

  view.rerender(card(request, { kind: "allowed" }));

  await waitFor(() => expect(answers.get(key).value).toBe("idle"));
  expect(screen.getByTestId("data-write-settled").textContent).toBe("Allowed 214-row update");
});
