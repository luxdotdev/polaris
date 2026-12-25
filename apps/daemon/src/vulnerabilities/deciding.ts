/** What every Vulnerability decision is made against, and the refusals they share (ADR 0123). */
import {
  type SessionId,
  type Sweep,
  type Vulnerability,
  VulnerabilityRefused,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { PairedSweeps } from "../constellation/sweeps/index.ts";
import type { SweepCheckout, VulnerabilityBook } from "../store/vulnerabilities.ts";
import type { VulnerabilityCaller } from "./commands.ts";
import type { PairBook } from "./pairBook.ts";
import { runningReviews } from "./storedGate.ts";

/** What a decision is made against: the book as the commit lock holds it, and when. */
export interface Deciding extends SweepCheckout {
  readonly book: VulnerabilityBook;
  readonly projection?: PairBook | undefined;
  readonly loopOrigin?: Sweep["loopOrigin"];
  readonly workspaceId: WorkspaceId;
  readonly numbers?: { readonly sweep: number; readonly vulnerability: number };
  readonly preExisting?: ((locations: Vulnerability["locations"]) => boolean) | undefined;
  readonly caller: VulnerabilityCaller;
  readonly at: string;
  /** The caller's place in paired Sweeps, from the graphs the same lock holds (ENG-1102). */
  readonly paired: PairedSweeps;
  /** Whether two sessions act for one another, so neither confirms the other's fix (`sameChain`). */
  readonly sameChain: (fixer: SessionId, sweeper: SessionId) => boolean;
}

export const refuse = (code: string, message: string, fix: string) =>
  Effect.fail(new VulnerabilityRefused({ code, message, fix }));

/** The book the caller may see: its projection when a running Round hides anything, else `d.book`. */
export const visibleBook = (d: Deciding) => d.projection?.book ?? d.book;

const statusName = (v: Vulnerability) => v.status[0]?.toUpperCase() + v.status.slice(1);

export const mustBeOpen = (v: Vulnerability, doing: string) =>
  v.status === "open"
    ? Effect.void
    : refuse(
        "E-NOT-OPEN",
        `${v.id} is ${statusName(v)}; ${doing} needs an Open Vulnerability`,
        v.status === "fixed"
          ? "A Fixed Vulnerability reopens when a later Sweep finds it again: record it in a Sweep."
          : "A Dismissed Vulnerability stays Dismissed until the user reopens it."
      );

/** What an agent may not do to a record a running review Task's pairs are still finding. */
export const stillSweeping = (
  d: Deciding,
  v: Vulnerability,
  rule: string,
  book: VulnerabilityBook
) => {
  const reviews = runningReviews(d, v, book).join(", ");

  return refuse(
    "E-SWEEP-INDEPENDENT",
    `${v.id} was found by ${reviews}'s paired Sweeps, which are still running; ${rule} until ${reviews} settles`,
    `Leave ${v.id} as it is and say what you would change; the user, or anyone once ${reviews} settles, can do it.`
  );
};
