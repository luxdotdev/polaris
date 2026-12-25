---
status: accepted (ENG-1292, ENG-1345)
---

# Vulnerabilities are scoped per Worktree

Amended by ADR 0146: Clients and agent tools list the books and choose a checkout; removed books stay listed.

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

The public Worktree id still names its path. A Sweep also records the checkout generation and the
identity of the linked Worktree, in two parts: its working tree's directory, by inode, and git's
administrative directory for it, by name and inode, each with its creation time on Linux. The
Sweep stays in the book while either part still matches (ENG-1806). `git worktree remove` and `add`
make both directories again, so that starts a new book, while a Worktree that was never removed keeps
its book when only git's directory is renamed, copied to another name or replaced by a copy, when
its `.git` file names no directory, or when only the working tree's directory is replaced. Linux
file systems reuse a removed directory's inode at once but never let a write move a creation time;
on macOS a `touch` to an earlier time moves the creation time, and APFS and NTFS don't reuse inodes. A
file system without creation times (ext4 with 128-byte inodes) can't tell a working tree's directory
from the next one given its inode, so there the identity is git's directory alone, with the
modification time of its `commondir` file, and a `touch` still changes it. Restoring a
repository from a backup makes new directories, so it starts new books and lists the old ones as
replaced.

When both directories are new and no removal was recorded, the Daemon can't tell a restored or
hand-made Worktree from the one before it. The book starts empty, but not silently: the listing
shows the earlier book as `replaced`, and `sweep_start` and `vulnerabilities` name it to the agent
working there, with the call that reads it (`vulnerabilities/earlierBooks.ts`). After a recorded
removal they name none. Emptying a Worktree's directory and adding a Worktree in it again, before
the Daemon records the removal, keeps the book, since the directory is the same one.

(Until ENG-1806 the identity was git's directory alone. Until ENG-1764 the identity was the `.git` file's device, inode and creation time, which
copying that file over itself or remounting its volume changed; V-107. Until ENG-1643 it was the
name and `commondir`'s modification time, which any `touch` changed; V-549.) The generation is zero until the first recorded
removal, then the sequence of the last `WorktreeRemoved` event. A manual removal and recreation
changes both parts even when the path, branch and HEAD stay the same. A book's key carries the
identity observed when it was listed; a key from before a rewrite still opens the live book. Changing
branch or HEAD in place does not reset the book. A watch resets to a new snapshot on the next
relevant journal event. An older Sweep with a recorded generation but no identity, or one that
doesn't name the working tree's directory, stays in the book when the current Worktree's creation
time (the earlier of its two directories'; on Windows, when git wrote `commondir`) predates its start, or when it carries the identity the current Worktree had under the
ENG-1764 rule. If it cannot establish this
continuity, it keeps only its numbered place in the Workspace's log and any independently
authorized published paired review history.

`preExisting: true` labels a record only when the Daemon can establish attribution to the review
base. A Loop uses the change dependency's accepted Claim commit and recorded Attempt base, not
its Sweep's dispatch base. It also pins every accepted change inside the Loop, including fix Tasks
and accepted Attempts from earlier Rounds, using each accepted Claim head and its own Attempt
base. `AttemptAccepted` records the Loop and Round together, from the Attempt's dispatch. Legacy
replay recovers both from the graph at dispatch. A Plan cannot move a Task with an active Attempt
into, out of, or between Loops, even when the Plan declares or cancels a Loop. Later edits cannot
remove an accepted change from its Loop. A Claim at its unchanged Attempt base adds no pin. The
Count journals the dependency's head and these additional base/head pairs with the reading.

A follow-up's Attempt base already holds the change it follows, so the base alone would present
that change as pre-existing. The Loop therefore also pins the accepted changes its dependencies
rest on (ENG-1348): those of their own dependencies (a parent's included) and child Tasks, earlier accepted Attempts of
the same Tasks, and any accepted Attempt whose merged commit one of these started from. They join
the additional pairs the Count journals. A follow-up that starts from a later commit and does not
declare the dependency is not recognized; its Lead should declare it. If dependencies
do not establish one review base and commit, or any pinned commit is unavailable or outside a scanned
HEAD's ancestry, the label cannot exempt the Vulnerability. A non-Loop worker may use its own
recorded Attempt base.
Outside a Constellation the Daemon has no trusted review base and does not use the Worktree's reflog.

Attribution is per Vulnerability, not per checkout. Each Code location must cite a tracked regular
file that is unchanged, with a range inside that file when lines are given. The changed set includes
changes between each pinned Attempt base and its accepted commit, changes at the observed HEAD,
working-tree edits relative to that HEAD, and paths marked assume-unchanged or skip-worktree. A
restoration to base in a later commit or working tree does not hide an earlier accepted change.
The Daemon reads committed sources from Git objects and staged sources from the index. It checks
working copies separately, including flagged JS/TS files. Snapshot entries retain modes:
resolution through a tracked symlink withholds attribution rather than following the link.
Every relative string literal is a candidate dependency, regardless of use. Resolution includes
emitted `.js`, `.mjs` and `.cjs` names for TypeScript sources and tracked relative JSON targets.
The scan follows relative references through unchanged modules as well as changed ones. It also
runs the other way (ENG-1348): from each cited file through what it imports, and a cited file that
leads to a changed module counts, so a weakened check in one module keeps its unchanged callers in
the count. This direction reads at most 96 files and 2 MiB. A cited file whose own dependencies
cannot be bounded (a package or alias import, a computed loader, a file kind other than JS/TS,
Markdown or plain text, such as JSON or `CMakeLists.txt`, which may run commands) counts, while the other cited files keep their labels. One case is not covered:
an unchanged module can pass a changed module's result to a cited file that imports neither. If the
Daemon cannot prove a cited location unreachable from the changes, the record counts. This
includes unresolved aliases and loaders, missing or unreadable dependencies, unsupported changed
file kinds, and exhausted scan budgets. Unresolved reach withholds the label even on unchanged
non-JS/TS files. Route locations without verifiable code also withhold the label. A later Sweep
or import finding the record without establishing attribution clears the label, whether it
matched by id or fingerprint. A repeat never
promotes an unlabelled record, and an explicit merge keeps the label only when both records have
it. Older payloads can omit it.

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
including after a new Round starts and before its workers are dispatched. This applies when the
session runs in a subdirectory of the Worktree, as it does at the Worktree root. By-id reads,
recording fixes and `sweep_finish` resolve through the same projected book.

A contribution to a shared record follows the same rule as a new record. A re-find names its
Sweep; a Sweep start, update, dismissal proposal or merge stamps the session's worker Task and
its review's open Round, even after its Attempt is accepted. A replacement session takes over
running Sweeps; the earlier session's updates still belong to the pair. Legacy writes with no
stamp use the fix's stamp or the covering Attempt, and a sibling's write with unknown provenance
stays held. The paired view replays record and Sweep events from the same store snapshot, skipping
hidden inputs before the fold combines them. This keeps the last published suggestion, and leaves
both record ids and the original Sweep references intact until a sibling's merge publishes. The
ordinary Client view still uses the folded rows.

A later find, update or Sweep observation keeps its visible record id in the event. Each fold
uses the merge aliases visible to it, so a hidden merge does not redirect the caller's own
observation before publication. If two merges conflict, each pair sees its own intent until
publication; the journal applies merges in order, ignoring any whose endpoints no longer stand
or whose statuses do not allow it.

Commands use that same paired view under the commit lock, including prior events staged in a
group commit. Fixes and dismissal proposals are accepted against the caller's Open record and
recorded as intents. Each replay applies the intent only if the record was Open at that point in
its history. A held confirmation therefore cannot reject the write or hide it from its author, but
keeps the authoritative record Fixed and discards the superseded intent when the confirmation
becomes visible. Other fields in the same update still apply. Fingerprints from held re-finds
cannot redirect matches. A pair can still independently match an entirely held record's first
report, receiving credit without its sibling's draft. A Sweep finish answers with the author's
observations and confirmations from its projected book until the Round publishes. Only a
confirmation that also satisfies the stored rules makes a durable change to status. If a stored
merge maps a Sweep's found and no-longer-found observations to the same id, the stored Sweep
keeps it once, as found. This holds whether the merge came before or after the finish.

The paired command checks the projected list against the snapshot byte budget before checking the
stored list. Neither is an upper bound on the other: a held Sweep can grow the stored list, while
an Open-only fix can grow just the projected list. Either overflow returns the same refusal,
without saying which list exceeded the budget or how large it was.

For a record published in an earlier Round of the review, confirmation updates the shared Fixed
status without exposing the confirming sibling's Sweep. A second Sweep can still record that it
no longer finds the Vulnerability, but it does not replace the original confirmation. History and
status tools keep the independent-review rules of ADR 0123.

A count Loop reads its own workers' records and the Lead's checkout history (not other paired
reviews). An unpaired Sweep stamps its Constellation, Loop and Round while the journal decides the
start or import. It can stamp the original Worktree after the Attempt ends, and
after the Worktree was removed: the stamp follows the Attempt, not the checkout generation (V-106). A Loop worker outside its
Attempt's checkout, whose Sweep could carry no stamp, is refused `E-CHECKOUT-UNSUPPORTED` instead of
being recorded uncounted; the Lead carrying a Gate from its own checkout is not. The Count uses this
stamp even after the Worktree is cleaned up, without publishing the Sweep to sibling pairs. Older
Sweeps use the checkout generation at the Attempt's dispatch, not its current generation. The
Loop counts Open Vulnerabilities
at or above its chosen Severity unless it can verify the label on the Lead's and the credited
Sweeps' checkouts against this Loop's baseline. Every recorded observation must also carry
verification: an older label can still be displayed, but legacy rows and unverified observations
count even if their retained locations are unchanged. The journal checks that the book used to
read the count is still current when it decides the exit. A newer observation makes it retry. The exit report still lists Open Lows and verified Open pre-existing
Vulnerabilities, with a total if the list is cut. The label never changes status or Severity.

### A second party agrees (ENG-1806)

The Daemon checks that the reported code is unchanged. Leaving a record out of a Loop's count is
also a judgement, so it takes two parties: a verified label leaves the count only once a second
one agrees (`vulnerabilities/labelAgreement.ts`):

- **Another session** found the record in a Round of this Loop in which its recorder found it too.
  It is not the recorder, nor in its chain of Forks, Subagents and Starters (`sameChain`,
  ADR 0146); a chain that cannot be followed does not agree. The Rounds come from the Sweeps'
  stamps. An imported report does not agree, nor does a credit that only came with a merge.
- **The Constellation's Lead** says so with `vulnerability_dismiss { id, agreePreExisting: true,
  note }`, under the authority of its dismissals (ADR 0146). It cannot agree with a record that it,
  or a Subagent or Fork of it, recorded. The agreement holds for that Constellation's Loops only.

Until then the record counts. The agreement is stored on the record (`labelAgreement`), leaves it
Open, and is voided by a find that clears the label or adds a location, by a merge, and by the
user reopening the record. When records were merged, each needs its own second party.

A reading stores who agreed for each labelled record (`agreedBy`: `session`, `lead` or null), so
`status`, the Round and cap notices and the exit report say why each counts or doesn't. The
records nobody agreed with come first, with how each leaves the count.

**Records labelled before this** load unchanged and keep their label. No event is rewritten: their
Sweeps' stamps are read by the same rule, so one that a second session found in its recorder's
Round stays out of the count, and every other one counts from the Loop's next reading. Readings
already stored keep their count and show the label with no agreement.

A record found by one pair alone while its review runs can cost a Round: the Lead cannot decide on
it until the Round settles.

## Considered options

- Let a verified label leave the count without a second party: the judgement would be one
  session's.
- A new Lead tool for the agreement: the same authority, refusals and Harness checks as a
  dismissal, for one more tool in every Lead's catalog.
- One Workspace-wide book with a label only: would still share unrelated history and a fix or
  dismissal between Worktrees.
- Publish each record once its Sweep finishes: a faster pair would influence its sibling in the
  same Round. Publication follows the Round instead.
- Record the first identity seen for a Worktree and follow each change with an event: a read would
  have to write, and it still could not tell two new directories from another Worktree.
- Start numbering again in each Worktree: a later Round would need compound ids or to renumber
  records, breaking existing fix references and links.
