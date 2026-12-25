import { hostApprovalKey } from "../../../shared/approvalKey.ts";
import "../../test/dom.testing.ts";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ApprovalRequest } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { Decisions } from "../../commands.ts";
import { isApprovalOnScreen } from "../../shell/approvalInView.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { FIXTURE_SOURCES } from "../data/preview/fixtures.ts";
import { fixtureWriteApproval } from "../data/preview/writeFixtures.ts";
import { answers } from "../data/write/answer.ts";
import type { DataWrite } from "../data/write/model.ts";
import { WriteApprovalCard } from "../data/write/WriteApprovalCard.tsx";
import { onNeedsYouEvent } from "./bridge.ts";
import { approve } from "./respond.ts";
import { drained } from "../session/drain.testing.ts";

/** What the window and the page say about being seen; each test sets it, teardown restores it. */
interface Seen {
  visible: boolean;
  focused: boolean;
  /** Something else (a popover, a dialog) sits over the card. */
  covered: boolean;
}

let seen: Seen;

const COVER = document.createElement("div");

const OWN = ["visibilityState", "hasFocus", "elementFromPoint", "elementsFromPoint"] as const;

let saved: ReadonlyArray<readonly [string, PropertyDescriptor | undefined]> = [];

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  seen = { visible: true, focused: true, covered: false };
  saved = OWN.map((name) => [name, Object.getOwnPropertyDescriptor(document, name)] as const);
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (seen.visible ? "visible" : "hidden"),
  });
  Object.defineProperty(document, "hasFocus", { configurable: true, value: () => seen.focused });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => (seen.covered ? COVER : (screen.queryByTestId("data-write-run") ?? document.body)),
  });
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => (seen.covered ? [COVER] : [screen.getByTestId("data-write-run")]),
  });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  answers.clear();

  for (const [name, descriptor] of saved)
    if (descriptor === undefined) Reflect.deleteProperty(document, name);
    else Object.defineProperty(document, name, descriptor);
});

/** The write's card in the conversation, its SQL and Run row wholly inside a 600 px viewport. */
const shownInView = (request: ApprovalRequest, inView = true) => {
  render(
    <div data-approval-viewport="">
      <WriteApprovalCard
        hostKey="local"
        request={request}
        // SAFETY: fixtureWriteApproval always carries a dataWrite.
        write={request.dataWrite as DataWrite}
        who="Backfill currency"
        source={FIXTURE_SOURCES[0]}
        outcome={null}
        entry={undefined}
      />
    </div>
  );

  const rect = (top: number, bottom: number) => () => new DOMRect(0, top, 600, bottom - top);
  const viewport = document.querySelector<HTMLElement>("[data-approval-viewport]");

  if (viewport === null) throw new Error("no viewport");
  viewport.getBoundingClientRect = rect(0, 600);
  const card = screen.getByTestId("data-write");

  card.getBoundingClientRect = rect(20, 560);

  for (const part of card.querySelectorAll<HTMLElement>("[data-approval-part]"))
    part.getBoundingClientRect =
      part.dataset.approvalPart === "run"
        ? rect(500, inView ? 548 : 640)
        : rect(inView ? 40 : -200, 260);
};

const decisions = () =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "RespondToApproval") ? [command.decision] : []
    );

describe("a write runs from outside its card only while the user sees it (V-381, V-384)", () => {
  test("enumerated: on screen iff the window is shown and focused, and the card is in view and uncovered", () => {
    const request = fixtureWriteApproval();
    const key = hostApprovalKey("local", request);

    forEveryCombination(
      {
        visible: [true, false],
        focused: [true, false],
        inView: [true, false],
        covered: [true, false],
      },
      ({ visible, focused, inView, covered }) => {
        cleanup();
        seen = { visible, focused, covered };
        shownInView(request, inView);

        expect(isApprovalOnScreen(key)).toBe(visible && focused && inView && !covered);
      }
    );
  });

  test.each<[string, Partial<Seen>]>([
    ["the window hidden or minimized", { visible: false }],
    ["the window behind another app", { focused: false }],
    ["the Inbox popover over the card", { covered: true }],
  ])(
    "a notification's Approve with %s runs nothing, opens the session and reveals the card",
    async (_case, change) => {
      const request = fixtureWriteApproval();
      let opened = false;

      shownInView(request);
      seen = { ...seen, ...change };
      act(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });

      onNeedsYouEvent(
        {
          kind: "needs-you",
          action: "approve",
          hostKey: "local",
          sessionId: request.sessionId,
          ownerSessionId: request.sessionId,
          requestId: request.id,
        },
        {
          selectSession: () => {
            opened = true;
          },
          showSidebar: () => undefined,
        },
        () => [request]
      );
      await act(() => drained());

      expect(decisions()).toEqual([]);
      expect(opened).toBe(true);
      expect(document.activeElement).toBe(screen.getByTestId("data-write"));
    }
  );

  test("seen in full, Approve from elsewhere runs it once, never remembered", async () => {
    const request = fixtureWriteApproval();

    shownInView(request);

    expect(
      await act(() => approve({ hostKey: "local", sessionId: request.sessionId, request }, true))
    ).toBe(true);
    expect(decisions()).toEqual([Decisions.Allow({ remember: false })]);
  });
});
