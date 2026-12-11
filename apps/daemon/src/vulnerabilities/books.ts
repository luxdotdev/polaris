/**
 * The Workspace's books (ADR 0146): the listing, what a selector covers, each record's home,
 * and the parts of a snapshot over several books. Stubs: ENG-1416 fills them in.
 */
import type {
  VulnerabilityBookKey,
  VulnerabilityBooks,
  VulnerabilityCheckout,
  VulnerabilityId,
  VulnerabilityList,
  VulnerabilityPlacement,
  VulnerabilityRefused,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { ReadModel } from "../store/model.ts";
import type { VulnerabilityBook } from "../store/vulnerabilities.ts";
import type { VulnerabilityCommand } from "./commands.ts";
import { notYetAvailable } from "./refusals.ts";

/** Stored rows a selector covers, with each record's placement. */
export interface SelectedBooks {
  readonly book: VulnerabilityBook;
  readonly placements: ReadonlyArray<VulnerabilityPlacement>;
}

type Refused<A> = Effect.Effect<A, VulnerabilityRefused>;

/** Every book and Loop of the Workspace, from the Sweeps' own stamps. */
export const listBooks = (
  _model: ReadModel,
  _workspaceId: WorkspaceId
): Refused<VulnerabilityBooks> =>
  Effect.fail(notYetAvailable("Listing a Workspace's Vulnerability books"));

/** The stored rows `checkout` covers; `E-CHECKOUT-UNKNOWN` when it names no book. */
export const selectBooks = (
  _model: ReadModel,
  _workspaceId: WorkspaceId,
  _checkout: VulnerabilityCheckout
): Refused<SelectedBooks> => Effect.fail(notYetAvailable("Choosing a checkout's Vulnerabilities"));

/** The home book of a record anywhere in the Workspace; null when no book holds the id. */
export const homeOf = (
  _model: ReadModel,
  _workspaceId: WorkspaceId,
  _id: VulnerabilityId
): Refused<VulnerabilityBookKey | null> =>
  Effect.fail(notYetAvailable("Finding a Vulnerability in another checkout"));

/** A selection as snapshot parts, each within the list budget (`listSize.ts`). */
export const snapshotParts = (
  _selected: SelectedBooks
): Refused<ReadonlyArray<VulnerabilityList>> =>
  Effect.fail(notYetAvailable("Watching several checkouts' Vulnerabilities"));

/** Whether an agent may send `command` to a record whose home is another book: a fix or a proposal alone. */
export const crossBookWrite = (_command: VulnerabilityCommand): Refused<void> =>
  Effect.fail(notYetAvailable("Writing to a Vulnerability in another checkout"));
