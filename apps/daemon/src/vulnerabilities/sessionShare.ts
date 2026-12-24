/**
 * How much of one book a single agent session may fill (V-402, ADR 0146): half, so no session
 * working alone can stop everyone else's Sweeps. The user's and the Daemon's writes have no share.
 */
import {
  type SessionId,
  type SweepId,
  type Vulnerability,
  VulnerabilityRefused,
} from "@polaris/protocol";
import { listed, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import { LIST_BUDGET_BYTES, measureItemBytes } from "./listSize.ts";
import { VulnerabilityCaller } from "./commands.ts";

export const SESSION_SHARE_BYTES = LIST_BUDGET_BYTES / 2;

const SHARE_MIB = SESSION_SHARE_BYTES / (1024 * 1024);

const firstSweepOf = (record: Vulnerability): SweepId | undefined =>
  record.firstSweep ?? record.credits[0]?.sweepId;

/** Bytes of the session's Sweeps and of the records its Sweeps recorded first. */
export const sessionShare = (book: VulnerabilityBook, sessionId: SessionId): number => {
  const own = new Set<SweepId>();
  let bytes = 0;

  for (const sweep of book.sweeps.values())
    if (sweep.sessionId === sessionId) {
      own.add(sweep.id);
      bytes += measureItemBytes(sweep);
    }

  for (const record of listed(book)) {
    const first = firstSweepOf(record);

    if (first !== undefined && own.has(first)) bytes += measureItemBytes(record);
  }

  return bytes;
};

/** The refusal of a write that takes the calling session further past its share of the book. */
export const overShare = (
  before: VulnerabilityBook,
  after: VulnerabilityBook,
  caller: VulnerabilityCaller,
  code: string
): VulnerabilityRefused | null => {
  if (!VulnerabilityCaller.$is("Agent")(caller)) return null;
  const share = sessionShare(after, caller.sessionId);

  if (share <= SESSION_SHARE_BYTES || share <= sessionShare(before, caller.sessionId)) return null;

  return new VulnerabilityRefused({
    code,
    message: `This would make this session's Sweeps and records more than ${SHARE_MIB} MiB, its share of this checkout's Vulnerabilities`,
    fix: "Nothing was recorded. Write shorter texts or merge duplicates, or leave the rest to another Agent Session. A running Sweep still ends with sweep_finish and empty clean and notChecked.",
  });
};
