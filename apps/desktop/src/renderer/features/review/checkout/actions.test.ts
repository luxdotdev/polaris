import { afterEach, beforeEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import type { RequestInput, RequestOutput, Result } from "../../../../shared/api.ts";
import { discardAndRemove, type Held, observeCheckout, updateCheckout } from "./actions.ts";
import { checkoutOf, liveRun, type Harness, setUp, tearDown } from "./harness.testing.tsx";

type Dispatched = Result<RequestOutput<"dispatch">>;

let h: Harness;

/** Updates the Host hasn't answered yet, in order. */
let updates: Array<(answer: Dispatched) => void>;

beforeEach(() => {
  h = setUp();
  updates = [];
  h.bridge.answer("dispatch", ({ command }: RequestInput<"dispatch">) =>
    Predicate.isTagged(command, "UpdateReviewCheckout")
      ? new Promise<Dispatched>((resolve) => updates.push(resolve))
      : { ok: true, value: { sequence: null } }
  );
  // SAFETY: a terminal id is a branded string the Host makes up.
  h.bridge.answerOk("terminal.open", { terminalId: "t-again" } as RequestOutput<"terminal.open">);
});

afterEach(tearDown);

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const OK: Dispatched = { ok: true, value: { sequence: null } };

const REFUSED: Dispatched = { ok: false, error: { code: "Rejected", message: "busy" } };

const commands = (tag: string) =>
  h.bridge.sent("dispatch").filter(({ command }) => Predicate.isTagged(command, tag)).length;

const restarts = () => h.bridge.sent("terminal.open").length;

type Fields = NonNullable<Parameters<typeof checkoutOf>[1]>;

const STALE: Fields = { state: "stale", latestHead: "head2" };

/** The Host folds the checkout again, with `patch` over what it last showed. */
const fold = (held: Held, before: Fields, patch: Fields) => {
  const fields = { ...before, ...patch };

  observeCheckout({ ...held, checkout: checkoutOf(h.pull, fields) });

  return fields;
};

const stale = (): Held => ({
  hostKey: "h1",
  hostLabel: "Vega Studio",
  checkout: checkoutOf(h.pull, STALE),
});

test("a stopped run waits for the update itself, not a newer head reported while still stale", async () => {
  const held = stale();

  liveRun("h1", held.checkout, "bun dev");
  void updateCheckout(held);
  await flush();
  updates.shift()?.(OK);
  await flush();

  // GitHub reports another head: still stale at the old head, with a newer updatedAt.
  const bumped = fold(held, STALE, { latestHead: "head3", updatedAt: "2026-10-01T00:01:00.000Z" });
  await flush();
  expect(restarts()).toBe(0);

  fold(held, bumped, { state: "ready", head: "head3", updatedAt: "2026-10-01T00:02:00.000Z" });
  await flush();
  expect(restarts()).toBe(1);
});

test("an earlier update's failure never drops a later discard's removal", async () => {
  const held = stale();

  liveRun("h1", held.checkout, "bun dev");
  void updateCheckout(held);
  await flush();
  void discardAndRemove(held);
  await flush();
  expect(updates).toHaveLength(2);

  updates[0]?.(REFUSED);
  await flush();
  updates[1]?.(OK);
  await flush();

  fold(held, STALE, { state: "ready", head: "head2", updatedAt: "2026-10-01T00:01:00.000Z" });
  await flush();
  expect(commands("RemoveReviewCheckout")).toBe(1);
  // The discard removes the checkout: the stopped run isn't started again.
  expect(restarts()).toBe(0);
});
