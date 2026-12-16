import { ReviewCheckout, ReviewCheckoutId, WorkspaceId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Subjects } from "../../../commands.ts";
import type { CheckoutWait } from "../data/source.ts";
import { chipView } from "../checkout/model/chip.ts";
import {
  type CheckoutAsk,
  type CheckoutInput,
  CheckoutView,
  checkoutViewOf,
} from "./checkoutView.ts";

const checkout = (state: "fetching" | "blocked") =>
  new ReviewCheckout({
    id: ReviewCheckoutId.make("c1"),
    workspaceId: WorkspaceId.make("w1"),
    subject: Subjects.PullRequest({
      pullRequest: { repo: { host: "github.com", owner: "acme", name: "atlas" }, number: 7 },
      baseRef: "main",
    }),
    path: "/code/atlas.worktrees/.review/pr-7",
    state,
    blocked: null,
    head: null,
    mergeBase: null,
    latestHead: "head1",
    latestBase: "base1",
    reviewedHead: null,
    reviewedMergeBase: null,
    openedAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  });

const north = { hostKey: "north", workspaceId: "w1" };

const south = { hostKey: "south", workspaceId: "w2" };

const held: CheckoutWait = { kind: "none", hosts: [north, south] };

const nowhere: CheckoutWait = { kind: "none", hosts: [] };

const waits: ReadonlyArray<CheckoutWait> = [
  nowhere,
  held,
  { kind: "fetching", hostKey: "north", checkout: checkout("fetching") },
  { kind: "failed", hostKey: "north", checkout: checkout("blocked") },
];

const domains = {
  wait: waits,
  detail: ["loading", "open", "closed", "merged", "failed"],
  place: [null, north, south],
  lastHost: [null, "south"],
  ask: [
    { kind: "none" },
    { kind: "sent", hostKey: "south" },
    { kind: "seen" },
    { kind: "refused" },
  ] satisfies ReadonlyArray<CheckoutAsk>,
} as const;

test("only an open, unasked pull request with a connected Host checks out on its own", () => {
  forEveryCombination(domains, (input) => {
    const view = checkoutViewOf(input);

    const auto =
      input.wait.kind === "none" &&
      input.wait.hosts.length > 0 &&
      input.detail === "open" &&
      input.place !== null &&
      input.ask.kind === "none";

    expect(CheckoutView.$is("AutoCheckout")(view)).toBe(auto);
  });
});

test("it waits for a Host only when an open pull request has nowhere connected to check out", () => {
  forEveryCombination(domains, (input) => {
    const view = checkoutViewOf(input);

    if (!CheckoutView.$is("WaitingForHost")(view)) return;
    expect([input.detail, input.place]).toEqual(["open", null]);
    // It names the Host it would check out on first: the last used, else the first listed.
    expect(view.hostKey).toBe(input.lastHost ?? "north");
  });
});

test("an ask the Host hasn't answered checks out on the asked Host, never says it was removed", () => {
  forEveryCombination(domains, (input) => {
    const view = checkoutViewOf(input);
    const removed = CheckoutView.$is("NotCheckedOut")(view) && view.reason === "removed";

    // Only a checkout the Host once showed can have been removed.
    if (removed) expect(input.ask.kind).toBe("seen");

    if (
      input.ask.kind !== "sent" ||
      !CheckoutView.$is("AutoCheckout")(checkoutViewOf({ ...input, ask: { kind: "none" } }))
    )
      return;

    expect(view).toEqual(CheckoutView.CheckingOut({ hostKey: input.ask.hostKey }));
  });
});

test("a closed or merged pull request with no checkout says so, never that it waits", () => {
  forEveryCombination({ ...domains, wait: [held], detail: ["closed", "merged"] }, (input) => {
    expect(checkoutViewOf(input)).toEqual(CheckoutView.NotCheckedOut({ reason: input.detail }));
  });
});

const LABELS = new Map([
  ["north", "North VM"],
  ["south", "South VM"],
]);

const chipWithoutCheckout = (input: CheckoutInput) =>
  chipView({
    checkout: null,
    host: null,
    canCheckOut: true,
    places: input.wait.kind === "none" ? input.wait.hosts.length : 0,
    firstConnected: input.place === null ? null : (LABELS.get(input.place.hostKey) ?? null),
    noCheckout: checkoutViewOf(input),
    labelOf: (key) => LABELS.get(key) ?? key,
    removed: null,
    now: 0,
    command: { kind: "none" },
    run: null,
    newCommits: null,
    fetchingCommits: null,
    clone: null,
  });

test("the chip and the placeholder never contradict each other without a checkout", () => {
  forEveryCombination({ ...domains, wait: [nowhere, held] }, (input) => {
    const view = checkoutViewOf(input);
    const chip = chipWithoutCheckout(input);

    expect(chip.kind === "waiting").toBe(CheckoutView.$is("WaitingForHost")(view));
    expect(chip.kind === "checking-out").toBe(
      CheckoutView.$is("AutoCheckout")(view) || CheckoutView.$is("CheckingOut")(view)
    );
    expect(chip.kind === "none").toBe(CheckoutView.$is("NoWorkspace")(view));

    if (chip.kind === "waiting" && CheckoutView.$is("WaitingForHost")(view))
      expect(chip.host).toBe(LABELS.get(view.hostKey) ?? "");
  });
});
