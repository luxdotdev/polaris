/**
 * Vulnerabilities over IPC (ENG-1086): a Workspace's feed, and the user's own changes. Each
 * forwards the Daemon RPC of the same name; dismissing is the user's alone, so only this
 * Client's connection sends it (capability `vulnerabilities`).
 */
import {
  DismissVulnerability,
  ListVulnerabilityBooks,
  ReopenVulnerability,
  type Vulnerability,
  type VulnerabilityBooks,
  type VulnerabilityFeedItem,
  WatchVulnerabilities,
} from "@polaris/protocol";
import { Schema } from "effect";

const OnHost = { hostKey: Schema.String.check(Schema.isMinLength(1)) };

export const VulnerabilitiesRequestInputs = {
  "vulnerabilities.dismiss": Schema.Struct({
    ...OnHost,
    ...DismissVulnerability.payloadSchema.fields,
  }),
  "vulnerabilities.reopen": Schema.Struct({
    ...OnHost,
    ...ReopenVulnerability.payloadSchema.fields,
  }),
  "vulnerabilities.books": Schema.Struct({
    ...OnHost,
    ...ListVulnerabilityBooks.payloadSchema.fields,
  }),
} as const;

export interface VulnerabilitiesRequestOutputs {
  readonly "vulnerabilities.dismiss": Vulnerability;
  readonly "vulnerabilities.reopen": Vulnerability;
  readonly "vulnerabilities.books": VulnerabilityBooks;
}

export const VulnerabilitiesSubscriptionInputs = {
  /** The Workspace's list, then each changed record (`vulnerabilities.watch`). */
  "vulnerabilities.watch": Schema.Struct({
    ...OnHost,
    ...WatchVulnerabilities.payloadSchema.fields,
  }),
} as const;

export interface VulnerabilitiesSubscriptionItems {
  readonly "vulnerabilities.watch": VulnerabilityFeedItem;
}
