---
status: proposed (ENG-1806)
---

# Worktree cleanup answers soon and keeps its fence

## Context

Once a Constellation is archived, a Gate is accepted or its final Task is accepted, Polaris removes
the worker worktrees it created (ENG-1250). Leads read in the Accept's result which went and which
were kept, and why. The work is git's, and its time has no useful bound: a status can wait on a slow
disk, and a removal deletes every file. Each call has a limit (15 s for a look, 2 min for a removal),
but one Accept can start several.

While git deletes a worktree, no Turn or Agent Session may start in it. An in-memory fence in the
event store holds such commits until git is done. A git child leads its own process group, so it
can outlive the Daemon that ran it, which that fence can't.

## Decision

- **An Accept waits 3 s at most** for its cleanup. The cleanup then goes on in the Daemon, with the
  worktree's lock and fence. The result lists what isn't settled as "still being cleaned", and
  `status` shows how each ends. A cleanup reports every candidate before its first git call, so
  the result never omits one.
- **What a cleanup is at is on disk.** Its placement is marked before git may delete the worktree,
  in the same database as the placement. When the mark can't be written, the worktree is kept.
- **A restart puts the fence up again** for each marked worktree, before any service can start a
  Turn. It comes down when the git that was removing it is gone. A git past the removal's limit
  is ended. Where the Host can't list processes (Windows), the fence stands until the directory
  is gone or the limit has passed.
- **A restart finishes what was left**: every cleanup that hadn't settled runs again from the start,
  with every check.

## Considered options

- **Keep the Accept waiting for the whole cleanup.** Rejected: a hung git holds the Lead's Turn for
  minutes, for work the Accept doesn't depend on.
- **Interrupt git at 3 s.** Rejected: a stopped removal leaves a half-deleted worktree.
- **Rely on the Daemon's shutdown to end git.** Rejected: a crash runs no shutdown.
- **Put the outcome in the Logbook.** Not needed: `status` already carries the last cleanup, and the
  Lead reads it there.

## Consequences

- An Accept's result may be incomplete, and says so. A Lead that needs the outcome reads `status`.
- The last report is in memory, so a restart shows only the cleanups it finishes.
