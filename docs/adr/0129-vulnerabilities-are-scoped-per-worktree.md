---
status: accepted (ENG-1292)
---

# Vulnerabilities are scoped per Worktree

## Context

ADR 0123 originally put every Sweep in a Workspace into one book. That made a Loop count unrelated
Vulnerabilities and a later Round hide a sibling pair's earlier records as though they were new.
A Worktree needs its own history, while a participating worker needs to confirm fixes across Rounds.

## Decision

A Sweep belongs to the checkout in which it ran, even when it imports a report. Legacy Sweeps without
a Worktree id belong to the Workspace directory. A Worktree does not inherit another checkout's
history. The event log and SQL rows keep their existing Workspace keys and numbering: `V-` and `S-`
ids stay stable and unique within a Workspace, and gaps in a Worktree's list are normal. The Daemon
selects the checkout book before ranking, deduplicating, reading or mutating it. Client RPCs select a
Worktree by id; omitting it selects the Workspace directory. Agent tools infer the checkout from the
Agent Session and do not accept it as input. A session in a subdirectory uses the containing Worktree.
The Workspace book is available to Agent Sessions working in its directory. Review Checkouts and
unidentified checkouts are refused with `E-CHECKOUT-UNSUPPORTED`; neither falls back to that book.

The public Worktree id still names its path. A Sweep also records the checkout generation: zero
until the first recorded removal, then the sequence of the last `WorktreeRemoved` event. Removal
closes that generation, even when the next checkout has the same path, branch and HEAD. A watch
on that Worktree resets to a new snapshot. Unstamped Worktree Sweeps are not migrated into a live
checkout book. The numbered records stay in the Workspace's log and published paired review
history remains visible through the separately authorized review scope.

`preExisting: true` labels a record whose reported code was already there. At the first record, the
Daemon compares the Sweep's checkout (including staged and unstaged changes) with the first
Attempt's base in its Constellation, or the Worktree's first recorded HEAD outside a Constellation.
Using the first base means a later Round does not relabel code introduced earlier in the same
Constellation. For a file location, the file must be a tracked regular file, unchanged at the
recorded lines (or unchanged as a whole when no lines are known). Imports use whole-file comparison.
Without enough evidence, including a route-only record or missing Git history, the Daemon does
not label it. The label is attribution, not status or Severity; an explicit merge only keeps it
when both records are labelled. Older payloads can omit it.

Paired Sweeps share one review's history, and workers under a Loop can re-check the Loop's library
of records across Rounds. This is an exception to checkout scope, not a Workspace-wide merge.
Visibility opens per Round, not per record or as soon as an individual Sweep finishes. In the same
Round, the existing independent-review rule still holds: a sibling-only record is `E-UNKNOWN`, and
an independent fingerprint match can receive credit without exposing the sibling's work. When the
review settles, or the Loop advances, records from that Round are available for confirmation. A
Sweep and a fix both stamp the pair and Round they belong to. Fixes from a published Round remain
visible when their authors start another Sweep. Existing Sweeps infer their Round from the covering
Attempt; an existing fix with no Round is released during a later review when a published Sweep
of its author covers the fix. Unknown provenance does not release a sibling's in-flight work.
An accepted pair's Agent Session in the same Worktree keeps access to that published history,
including after a new Round starts and before its workers are dispatched.

A contribution to a shared record follows the same rule as a new record. A re-find names its
Sweep; an update or dismissal proposal stamps the deciding Attempt's pair and Round even before
its Sweep starts. Legacy writes use the fix's stamp or the covering Attempt, and a sibling's
write with unknown provenance stays held. The paired view replays the Workspace's record events
from the same store snapshot, skipping hidden inputs before the fold combines them. This keeps a
published suggestion when a sibling replaces it, and a sibling's proof and locations do not take
space in another pair's view. The ordinary Client view still uses the folded rows.

Commands use that same paired view under the commit lock, including prior events staged in a
group commit. Fixes and dismissal proposals are accepted against the caller's Open record and
recorded as intents. Each replay applies the intent only if the record was Open at that point in
its history. A held confirmation therefore cannot reject the write or hide it from its author, but
keeps the authoritative record Fixed and discards the superseded intent when the confirmation
becomes visible. Other fields in the same update still apply. Fingerprints from held re-finds
cannot redirect matches. A pair can still independently match an entirely held record's first
report, receiving credit without its sibling's draft. A Sweep keeps an observation even when it
cannot confirm a fix; confirmation needs a visible fix and must also satisfy the stored rules.

The paired command checks the projected list against the snapshot byte budget before checking the
stored list. Neither is an upper bound on the other: a held Sweep can grow the stored list, while
an Open-only fix can grow just the projected list. Either overflow returns the same refusal,
without saying which list exceeded the budget or how large it was.

For a record published in an earlier Round of the review, confirmation updates the shared Fixed
status without exposing the confirming sibling's Sweep. A second Sweep can still record that it
no longer finds the Vulnerability, but it does not replace the original confirmation. History and
status tools keep the independent-review rules of ADR 0123.

A count Loop reads its own workers' records and the Lead's checkout history (not other paired
reviews). It counts only Open Vulnerabilities at or above the chosen Severity without the label.
The exit report still lists Open Lows and Open pre-existing Vulnerabilities, with a total if the
list is cut. Labelled records remain Open and can be fixed, dismissed or confirmed as before.

## Considered options

- One Workspace-wide book with a label only: would still share unrelated history and a fix or
  dismissal between Worktrees.
- Publish each record once its Sweep finishes: a faster pair would influence its sibling in the
  same Round. Publication follows the Round instead.
- Start numbering again in each Worktree: a later Round would need compound ids or to renumber
  records, breaking existing fix references and links.
