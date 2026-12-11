import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Option, type Types } from "effect";
import { HOSTS, withSetupFailure } from "../../sessions/preview/fixtures.ts";
import { asPlain } from "../../../store/plain.ts";
import { buildConstellationInbox, type ConstellationItem, PRIORITY } from "./constellation.ts";
import { cardOf, ConstellationCard } from "./constellationCard.ts";
import { request } from "./inbox.testing.ts";

/** C1's items: B1's question, B5's unclaimed worker and B6's failed setup. */
const items = (() => {
  const { models, view } = withSetupFailure();

  const found = buildConstellationInbox({ hosts: HOSTS, models, views: { local: [view] } })
    .groups[0]?.items;

  const byKind = (kind: ConstellationItem["kind"]) => {
    const item = found?.find((i) => i.kind === kind);

    if (item === undefined) throw new Error(`C1 has no ${kind} item`);

    return item;
  };

  return { question: byKind("question"), worker: byKind("unclaimed"), setup: byKind("setup") };
})();

const REQUESTS = {
  none: undefined,
  command: asPlain(request("r1", "b5", "2026-10-01T12:00:00Z")),
  question: asPlain(request("r2", "b5", "2026-10-01T12:00:00Z", "question")),
  secret: asPlain(request("r3", "b5", "2026-10-01T12:00:00Z", "secret")),
};

const DOMAINS = {
  kind: PRIORITY,
  hostKnown: [true, false],
  entry: [true, false],
  request: ["none", "command", "question", "secret"] as const,
  question: [true, false],
  worker: [true, false],
  setup: [true, false],
};

type Combination = {
  readonly [K in keyof typeof DOMAINS]: (typeof DOMAINS)[K][number];
};

/** An item of `kind` with each optional part present or not. */
const itemOf = (c: Combination): ConstellationItem => {
  const { worker, setup, question } = items;

  const item: Types.Mutable<ConstellationItem> = {
    key: "k",
    kind: c.kind,
    hostKey: c.hostKnown ? "local" : null,
    entry: c.entry ? worker.entry : null,
    taskId: worker.taskId,
    since: worker.since,
    context: 0.25,
  };

  const asked = REQUESTS[c.request];

  if (asked !== undefined) item.request = asked;

  if (c.question && question.question !== undefined && question.questionAttemptId !== undefined) {
    item.question = question.question;
    item.questionAttemptId = question.questionAttemptId;
  }

  if (c.worker && worker.worker !== undefined) item.worker = worker.worker;

  if (c.setup && setup.setup !== undefined) item.setup = setup.setup;

  return item;
};

const OWN = new Set(["worker-approval", "lead", "navigator"]);

test("07-6: Approve is offered exactly for an own approval on a session this Client reaches", () => {
  forEveryCombination(DOMAINS, (c) => {
    const card = cardOf(itemOf(c));
    const reachable = c.hostKnown && c.entry;
    const approval = c.request === "command" && OWN.has(c.kind);

    expect(ConstellationCard.$is("Approval")(card)).toBe(approval && reachable);
    expect(ConstellationCard.$is("Secret")(card)).toBe(
      c.request === "secret" && OWN.has(c.kind) && reachable
    );
  });
});

test("07-6: Review and Start are offered exactly when the worker's Host and Attempt are known", () => {
  forEveryCombination(DOMAINS, (c) => {
    const card = cardOf(itemOf(c));
    const known = c.hostKnown && c.worker;

    if (c.kind === "claim")
      expect(ConstellationCard.$is("Claim")(card) && Option.isSome(card.review)).toBe(known);

    if (c.kind === "stalled")
      expect(ConstellationCard.$is("Stalled")(card) && Option.isSome(card.start)).toBe(known);
  });
});

test("07-6: a question is answered in place exactly when it is the Constellation's own", () => {
  forEveryCombination(DOMAINS, (c) => {
    const card = cardOf(itemOf(c));
    const inPlace = ConstellationCard.$is("Question")(card) && Option.isSome(card.answer);

    expect(inPlace).toBe(c.kind === "question" && c.question);
  });
});

test("07-6: an item nothing here can act on still shows a card that opens the lead", () => {
  forEveryCombination(DOMAINS, (c) => {
    const card = cardOf(itemOf(c));

    const unreachableRequest =
      OWN.has(c.kind) &&
      (c.request === "command" || c.request === "secret") &&
      !(c.hostKnown && c.entry);

    const missing =
      (c.kind === "setup" && !c.setup) ||
      (OWN.has(c.kind) && c.request === "none" && c.kind !== "navigator") ||
      (c.kind === "worker-approval" && c.request === "question");

    expect(ConstellationCard.$is("OpenOnly")(card)).toBe(unreachableRequest || missing);
  });
});

type Tag = ConstellationCard["_tag"];

/** An own request's card: a Harness question (not a worker's), else what this Client reaches. */
const ownCard = (c: Combination, none: Tag): Tag => {
  const reachable = c.hostKnown && c.entry;

  if (c.request === "none") return none;

  if (c.request === "question") return c.kind === "worker-approval" ? "OpenOnly" : "Question";

  if (!reachable) return "OpenOnly";

  return c.request === "secret" ? "Secret" : "Approval";
};

/** The card each kind shows (07-6): written out per kind, so a card swapped for another shows. */
const EXPECTED: Record<ConstellationItem["kind"], (c: Combination) => Tag> = {
  "worker-approval": (c) => ownCard(c, "OpenOnly"),
  lead: (c) => ownCard(c, "OpenOnly"),
  navigator: (c) => ownCard(c, "NavigatorDecision"),
  question: () => "Question",
  claim: () => "Claim",
  unclaimed: () => "Unclaimed",
  setup: (c) => (c.setup ? "SetupFailed" : "OpenOnly"),
  stale: () => "Stale",
  stalled: () => "Stalled",
  "worker-context": () => "WorkerContext",
  "lead-context": () => "LeadContext",
};

test("07-6: every kind shows its own card, over every combination of what is known", () => {
  const shown = new Set<Tag>();

  forEveryCombination(DOMAINS, (c) => {
    const card = cardOf(itemOf(c));

    shown.add(card._tag);
    expect(card._tag).toBe(EXPECTED[c.kind](c));
  });

  // Every card is reachable from some item.
  const every: ReadonlyArray<Tag> = [
    "Approval",
    "Claim",
    "LeadContext",
    "NavigatorDecision",
    "OpenOnly",
    "Question",
    "Secret",
    "SetupFailed",
    "Stale",
    "Stalled",
    "Unclaimed",
    "WorkerContext",
  ];

  expect([...shown].toSorted()).toEqual(every.toSorted());
});

test("07-6: each card carries exactly what its action needs", () => {
  const attempt = items.worker.worker?.attempt;

  if (attempt === undefined || attempt === null)
    throw new Error("the worker fixture has an Attempt");

  forEveryCombination(DOMAINS, (c) => {
    const card = cardOf(itemOf(c));
    const known = c.hostKnown && c.worker;

    ConstellationCard.$match(card, {
      Approval: (a) => expect(a.request.id).toBe(REQUESTS.command.id),
      Secret: (a) => expect(a.request.id).toBe(REQUESTS.secret.id),
      Question: (q) =>
        expect(q.text).toBe(
          c.kind === "question" && c.question
            ? (items.question.question?.text ?? "")
            : (REQUESTS[c.request]?.title ?? "")
        ),
      NavigatorDecision: () => undefined,
      Claim: ({ review }) =>
        expect(Option.getOrNull(review)).toEqual(
          known ? { hostKey: "local", sessionId: attempt.sessionId } : null
        ),
      Unclaimed: ({ restart }) =>
        expect(Option.getOrNull(Option.map(restart, (a) => a.id))).toBe(
          c.worker ? attempt.id : null
        ),
      SetupFailed: ({ setup }) => expect<unknown>(setup).toEqual(items.setup.setup),
      Stale: () => undefined,
      Stalled: ({ start }) =>
        expect(Option.getOrNull(start)).toEqual(
          known ? { hostKey: "local", attemptId: attempt.id } : null
        ),
      WorkerContext: (w) => {
        expect(w.share).toBe(0.25);
        expect(Option.getOrNull(Option.map(w.attempt, (a) => a.id))).toBe(
          c.worker ? attempt.id : null
        );
      },
      LeadContext: (l) => expect(l.share).toBe(0.25),
      OpenOnly: () => undefined,
    });
  });
});
