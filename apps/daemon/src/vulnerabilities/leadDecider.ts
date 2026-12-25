/**
 * What a Constellation's Lead decides in its own name (ADR 0146): dismissing a record, and agreeing
 * that one is pre-existing (ADR 0129). Its seats were bound in the commit, never taken from input.
 */
import {
  Actor,
  BOOK_REFUSALS,
  Dismissal,
  DomainEvent,
  LabelAgreement,
  LeadDismissal,
  type Vulnerability,
  type VulnerabilityId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { resolveVulnerability } from "../store/vulnerabilities.ts";
import type { LeadSeat, VulnerabilityCommand } from "./commands.ts";
import { type Deciding, mustBeOpen, refuse, stillSweeping, visibleBook } from "./deciding.ts";
import {
  anotherPairsAlone,
  runningReviews,
  seatFor,
  sharedAcrossSeats,
  storedGate,
} from "./storedGate.ts";

type Of<T extends VulnerabilityCommand["_tag"]> = Extract<
  VulnerabilityCommand,
  { readonly _tag: T }
>;

/** How a refusal words what the Lead asked for. */
interface Act {
  /** "dismissing V-3 needs an Open Vulnerability". */
  readonly doing: string;
  /** "A Lead dismisses only …". */
  readonly does: string;
  /** "a dismissal can only be stamped with one". */
  readonly noun: string;
  /** What to do with the record instead. */
  readonly otherwise: string;
}

const DISMISSING: Act = {
  doing: "dismissing",
  does: "dismisses",
  noun: "dismissal",
  otherwise: "Leave it Open, fix it, or tell the user why it should be dismissed.",
};

const AGREEING: Act = {
  doing: "agreeing that it is pre-existing",
  does: "agrees with the label of",
  noun: "agreement",
  otherwise:
    "It counts until another session finds it in the Round it was recorded in. Fix it, or tell the user why it should be dismissed.",
};

/** A Lead decides across the Workspace's checkouts, so its unknown id points at all of them. */
const leadUnknown = (id: VulnerabilityId) =>
  refuse(
    "E-UNKNOWN",
    `${id} is not a Vulnerability of this Workspace that you can see`,
    'Call vulnerabilities { checkout: "all" } to list every checkout\'s records, then name one by its id.'
  );

/**
 * The record a Lead may decide on, its seat and its note: only one its Constellation's Sweeps first
 * found, Open, and never one the user reopened.
 */
const leadTarget = (
  d: Deciding,
  seats: ReadonlyArray<LeadSeat>,
  command: { readonly vulnerabilityId: VulnerabilityId; readonly note: string | null },
  act: Act
) =>
  Effect.gen(function* () {
    // Decided on what the Lead may see: a running Round's finds, proposals and merges are not there.
    const visible = visibleBook(d);
    const seen = resolveVulnerability(visible, command.vulnerabilityId);

    if (seen === undefined || anotherPairsAlone(d, seen, visible))
      return yield* leadUnknown(command.vulnerabilityId);
    const seat = seatFor(seats, seen, visible);

    if (seat === undefined)
      return yield* sharedAcrossSeats(seats, seen, visible)
        ? refuse(
            BOOK_REFUSALS.leadScope,
            `${seen.id} is credited to more than one open Constellation you lead; a Lead's ${act.noun} can only be stamped with one`,
            `Only the user can dismiss a record shared across multiple open Constellations you lead. ${act.otherwise}`
          )
        : refuse(
            BOOK_REFUSALS.leadScope,
            `${seen.id} was not first found by a Sweep of the Constellation you lead`,
            `A Lead ${act.does} only records its own Constellation's Sweeps first found; ${seen.id} is the user's. ${act.otherwise}`
          );

    if (seen.reopenedByUser === true)
      return yield* refuse(
        BOOK_REFUSALS.userReopened,
        `The user reopened ${seen.id}; only the user dismisses it now`,
        act.otherwise
      );

    yield* mustBeOpen(seen, act.doing);

    if (runningReviews(d, seen, visible).length > 0)
      return yield* stillSweeping(d, seen, `a Lead's ${act.noun} waits`, visible);
    const note = command.note?.trim() ?? "";

    if (note === "")
      return yield* refuse(
        "E-NOTE-REQUIRED",
        `A Lead's ${act.noun} on ${seen.id} needs a note`,
        "Say what you checked in the record and the code, then call it again."
      );

    // Consult stored rows only through the shared gate, naming nothing hidden on conflict.
    yield* storedGate(d, [
      {
        seen,
        requireSameId: true,
        requireSameStatus: true,
        requireNoHiddenMerge: true,
        requireNoRunningReviews: true,
        requireNotUserReopened: true,
        requireSeat: seat,
      },
    ]);

    return { seen, seat, note };
  });

export const dismissed = (d: Deciding, target: Vulnerability, dismissal: Dismissal) => [
  DomainEvent.cases.VulnerabilityDismissed.make({
    workspaceId: d.workspaceId,
    vulnerabilityId: target.id,
    dismissal,
  }),
];

/** Every book holding it is measured in the commit (`checkHoldingBookBudgets`), the Lead's own too. */
export const leadDismiss = (d: Deciding, seats: ReadonlyArray<LeadSeat>, command: Of<"Dismiss">) =>
  Effect.map(leadTarget(d, seats, command, DISMISSING), ({ seen, seat, note }) =>
    dismissed(
      d,
      seen,
      new Dismissal({
        reason: command.reason,
        note,
        // A stand-in for older Clients: `lead` says who dismissed it (`dismissedBy`).
        by: Actor.cases.Client.make({}),
        at: d.at,
        imported: null,
        lead: new LeadDismissal({
          lead: seat.lead,
          proposedBy: seen.proposedDismissal?.sessionId ?? null,
        }),
      })
    )
  );

/** The Lead is the label's second party (ADR 0129): the record stays Open and leaves its count. */
export const leadAgree = (
  d: Deciding,
  seats: ReadonlyArray<LeadSeat>,
  command: Of<"AgreePreExisting">
) =>
  Effect.gen(function* () {
    const { seen, seat, note } = yield* leadTarget(d, seats, command, AGREEING);

    if (seen.preExisting !== true)
      return yield* refuse(
        "E-NOT-PRE-EXISTING",
        `${seen.id} is not labelled pre-existing: Polaris did not find its code unchanged since before the work`,
        `There is no label to agree with, so it counts. Fix it, or dismiss it with { id: "${seen.id}", reason, note } if it is no flaw.`
      );

    return [
      DomainEvent.cases.VulnerabilityUpdated.make({
        workspaceId: d.workspaceId,
        vulnerabilityId: seen.id,
        sessionId: seat.lead.sessionId,
        // No pair wrote it, so no running Round withholds it.
        pairing: null,
        evidence: null,
        suggestedFix: null,
        fix: null,
        links: [],
        labelAgreement: new LabelAgreement({ lead: seat.lead, note, at: d.at }),
      }),
    ];
  });
