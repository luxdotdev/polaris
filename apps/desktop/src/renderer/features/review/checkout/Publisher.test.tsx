import { type ReviewCheckout, ReviewCheckoutBlocker, TerminalId } from "@polaris/protocol";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  blockedBy,
  checkoutOf,
  click,
  dirty,
  type Harness,
  hostOf,
  liveRun,
  modelWith,
  mount,
  settle,
  setUp,
  tearDown,
} from "./harness.testing.tsx";
import { loginShellArgv } from "./model/run.ts";
import { CheckoutPublisher } from "./Publisher.tsx";
import { CheckoutChip } from "./ui/CheckoutChip.tsx";

let h: Harness;

/** A checkout of another pull request on the same Host: its changes re-run the Publisher. */
let other: ReviewCheckout;

/** The other checkout, changed at `minute`. */
let otherAt: (minute: number) => ReadonlyArray<ReviewCheckout>;

beforeEach(() => {
  h = setUp();
  const otherPull = { ...h.pull, number: h.pull.number + 5000 };
  other = checkoutOf(otherPull);
  otherAt = (minute) => [checkoutOf(otherPull, { head: "x", updatedAt: at(minute) })];
});

afterEach(tearDown);

const at = (minute: number) => `2026-10-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

const show = async (mine: ReviewCheckout, others: ReadonlyArray<ReviewCheckout> = [other]) => {
  act(() => {
    h.app.setState({ hostModels: { h1: modelWith(mine, ...others) } });
  });
  await settle();
};

const both = () =>
  mount(
    h.app,
    <>
      <CheckoutPublisher />
      <CheckoutChip subject={{ kind: "pull", pull: h.pull }} checkout={null} />
    </>
  );

const dispatched = () => h.bridge.sent("dispatch").map(({ command }) => command._tag);

/** The run's argv as `startRun` opens it: the login shell running the command. */
const RUN_ARGV = loginShellArgv("bun dev").join(" ");

const runsOpened = () => h.bridge.sent("terminal.open").map(({ argv }) => argv?.join(" ") ?? "");

describe("'Discard edits and remove' (08-7)", () => {
  test("removes the checkout once the discard settles, whatever else changes meanwhile", async () => {
    const mine = checkoutOf(h.pull, {
      ...blockedBy("remove", dirty(["src/a.ts"])),
      updatedAt: at(0),
    });

    h.app.setState({ hosts: [hostOf("h1", "Studio")], hostModels: { h1: modelWith(mine, other) } });
    await both();

    await click("checkout-chip-action");
    await click("checkout-fix-confirm");
    expect(dispatched()).toEqual(["UpdateReviewCheckout"]);

    // Another checkout changes before the Host has folded the discard: this one still reads blocked.
    await show(mine, otherAt(1));
    await show(checkoutOf(h.pull, { state: "fetching", updatedAt: at(2) }));
    await show(checkoutOf(h.pull, { state: "ready", updatedAt: at(3) }));

    expect(dispatched()).toEqual(["UpdateReviewCheckout", "RemoveReviewCheckout"]);
  });

  test("a discard the Host blocks again keeps the checkout", async () => {
    const mine = checkoutOf(h.pull, {
      ...blockedBy("remove", dirty(["src/a.ts"])),
      updatedAt: at(0),
    });

    h.app.setState({ hosts: [hostOf("h1", "Studio")], hostModels: { h1: modelWith(mine, other) } });
    await both();

    await click("checkout-chip-action");
    await click("checkout-fix-confirm");
    await show(
      checkoutOf(h.pull, { ...blockedBy("update", dirty(["src/a.ts"])), updatedAt: at(1) })
    );
    await show(checkoutOf(h.pull, { state: "ready", updatedAt: at(2) }));

    expect(dispatched()).toEqual(["UpdateReviewCheckout"]);
  });
});

describe("a run stopped for an update (08-7)", () => {
  beforeEach(() => {
    h.bridge.answerOk("terminal.open", { terminalId: TerminalId.make("t-run-2") });
  });

  test("starts again when the update can't be sent", async () => {
    const mine = checkoutOf(h.pull, { state: "stale", latestHead: "head2", updatedAt: at(0) });
    h.app.setState({ hosts: [hostOf("h1", "Studio")], hostModels: { h1: modelWith(mine, other) } });
    liveRun("h1", mine, "bun dev");
    h.bridge.refuse("dispatch", { code: "CommandRejected", message: "host said no" });
    await both();

    await click("checkout-chip-action");

    expect(h.bridge.sent("terminal.close").length).toBeGreaterThan(0);
    expect(runsOpened()).toEqual([RUN_ARGV]);
  });

  test("a Retry from a blocker starts it again once the update lands, not before", async () => {
    const mine = checkoutOf(h.pull, {
      ...blockedBy(
        "update",
        ReviewCheckoutBlocker.cases.FetchFailed.make({ message: "fatal: no access" })
      ),
      updatedAt: at(0),
    });

    h.app.setState({ hosts: [hostOf("h1", "Studio")], hostModels: { h1: modelWith(mine, other) } });
    liveRun("h1", mine, "bun dev");
    await both();

    expect(screen.getByTestId("checkout-chip-action").textContent).toBe("Retry");
    await click("checkout-chip-action");
    expect(dispatched()).toEqual(["UpdateReviewCheckout"]);

    await show(mine, otherAt(1));
    await show(checkoutOf(h.pull, { state: "fetching", updatedAt: at(2) }));
    expect(runsOpened()).toEqual([]);

    await show(checkoutOf(h.pull, { state: "ready", head: "head2", updatedAt: at(3) }));
    expect(runsOpened()).toEqual([RUN_ARGV]);
  });
});
