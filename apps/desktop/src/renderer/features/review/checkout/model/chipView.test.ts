import {
  ReviewCheckout,
  ReviewCheckoutBlock,
  ReviewCheckoutBlocker,
  ReviewCheckoutId,
  type ReviewSubject,
  WorkspaceId,
} from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Data } from "effect";
import { CheckoutView } from "../../model/checkoutView.ts";
import { chipAction, type ChipInput, chipView, runRowOf } from "./chip.ts";

const Subjects = Data.taggedEnum<ReviewSubject>();

const CHECKOUTS = {
  none: null,
  first: { state: "fetching", head: null },
  updating: { state: "fetching", head: "a1" },
  ready: { state: "ready", head: "a1" },
  stale: { state: "stale", head: "a1" },
  blocked: { state: "blocked", head: "a1" },
  removing: { state: "removing", head: "a1" },
} as const;

type CheckoutKind = keyof typeof CHECKOUTS;

const checkoutOf = (kind: CheckoutKind) => {
  const facts = CHECKOUTS[kind];

  if (facts === null) return null;

  return new ReviewCheckout({
    id: ReviewCheckoutId.make("c1"),
    workspaceId: WorkspaceId.make("w1"),
    subject: Subjects.PullRequest({
      pullRequest: { repo: { host: "github.com", owner: "acme", name: "atlas" }, number: 7 },
      baseRef: "main",
    }),
    path: "/code/atlas.worktrees/.review/pr-7",
    state: facts.state,
    blocked:
      facts.state === "blocked"
        ? new ReviewCheckoutBlock({
            during: "update",
            blocker: ReviewCheckoutBlocker.cases.ShallowClone.make({}),
          })
        : null,
    head: facts.head,
    mergeBase: null,
    latestHead: "b2",
    latestBase: "base",
    reviewedHead: null,
    reviewedMergeBase: null,
    openedAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  });
};

const COMMANDS = {
  reading: { kind: "reading" },
  none: { kind: "none" },
  found: { kind: "found", command: "bun run dev" },
} as const;

const DOMAINS = {
  checkout: ["none", "first", "updating", "ready", "stale", "blocked", "removing"],
  host: ["connected", "reconnecting", "offline", "missing"],
  run: [false, true],
  command: ["reading", "none", "found"],
  canCheckOut: [false, true],
  clone: ["none", "cloning", "registering", "added", "failed"],
  removed: [false, true],
  places: [0, 1],
  noCheckout: ["NoWorkspace", "WaitingForHost"],
} as const;

type Combination = {
  readonly [K in keyof typeof DOMAINS]: (typeof DOMAINS)[K][number];
};

const inputOf = (c: Combination): ChipInput => {
  const checkout = checkoutOf(c.checkout);

  return {
    checkout,
    host: checkout === null ? null : { label: "Linux VM", state: c.host, since: 0 },
    canCheckOut: c.canCheckOut,
    places: c.places,
    firstConnected: "Vega Studio",
    noCheckout:
      c.noCheckout === "NoWorkspace"
        ? CheckoutView.NoWorkspace()
        : CheckoutView.WaitingForHost({ hostKey: "studio" }),
    labelOf: (key) => key,
    removed: c.removed ? { host: "Linux VM", reason: "user" } : null,
    now: 0,
    command: COMMANDS[c.command],
    run: c.run ? { command: "bun run dev", startedAt: 0 } : null,
    newCommits: null,
    fetchingCommits: null,
    clone:
      c.clone === "none"
        ? null
        : { host: "Linux VM", status: c.clone, message: c.clone === "failed" ? "exit 128" : null },
  };
};

const held = (c: Combination) => c.checkout !== "none";

const atRest = (c: Combination) => c.checkout === "ready" || c.checkout === "stale";

const connected = (c: Combination) => held(c) && c.host === "connected";

test("Stop shows exactly when a run goes in a checkout on a connected Host, whatever its state", () => {
  forEveryCombination(DOMAINS, (c) => {
    expect(runRowOf(inputOf(c)).kind === "stop").toBe(connected(c) && c.run);
  });
});

test("Run can be pressed exactly when a checkout at rest has a command and nothing running", () => {
  forEveryCombination(DOMAINS, (c) => {
    const row = runRowOf(inputOf(c));

    expect(row.kind === "run").toBe(connected(c) && atRest(c) && !c.run && c.command === "found");

    // package.json is spoken of only where it is read: a checkout at rest.
    const caption = row.kind === "unavailable" ? row.caption : null;

    expect(caption !== null).toBe(connected(c) && atRest(c) && !c.run && c.command !== "found");
  });
});

test("the clone section (none, clone-failed) never shows over a checkout", () => {
  forEveryCombination(DOMAINS, (c) => {
    const { kind } = chipView(inputOf(c));

    if (kind === "none" || kind === "clone-failed") expect(held(c)).toBe(false);
  });
});

test("a checkout whose Host is gone or away reads as offline", () => {
  forEveryCombination(DOMAINS, (c) => {
    const { kind } = chipView(inputOf(c));
    const away = held(c) && (c.host === "offline" || c.host === "missing");

    expect(kind === "offline").toBe(away);
  });
});

test("another Host is offered exactly when the checkout's Host is away and the detail is read", () => {
  forEveryCombination(DOMAINS, (c) => {
    const action = chipAction(chipView(inputOf(c)));
    const away = held(c) && (c.host === "offline" || c.host === "missing");

    expect(action?.kind === "move").toBe(away && c.canCheckOut);

    if (action?.kind === "move") expect(action.label).toBe("Check out on Vega Studio");
  });
});

test("a clone speaks for the chip exactly while no checkout or Workspace holds the repository", () => {
  forEveryCombination(DOMAINS, (c) => {
    const { kind } = chipView(inputOf(c));
    const cloneShown = kind === "cloning" || kind === "clone-failed";

    expect(cloneShown).toBe(!held(c) && c.places === 0 && c.clone !== "none");

    if (cloneShown) expect(kind === "clone-failed").toBe(c.clone === "failed");
  });
});
