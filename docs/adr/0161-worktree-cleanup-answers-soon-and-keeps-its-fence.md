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
- **Who is in a worktree is read three times** for each candidate, from the model afresh each time.
  Paths are resolved once per run, missing ones too, since most past worker sessions' directories are
  gone. The last read, inside the fence and right before the removal, lists each directory a missing
  path would be in and looks up only the paths now there. A symlink made anywhere may lead into the
  worktree, so no missing path is ruled out by its name. It sees a session whose directory appeared
  meanwhile, and the lookups grow with candidates plus paths, not their product (ENG-1835, ENG-1845).
- **A worktree deleted by hand ends its placement** when git calls it prunable, its branch is nowhere
  else and its parent directory changed after the Attempt started. Git says prunable for an
  unmounted volume too, but there the parent is gone, or is a mount point older than the work. A
  parent deleted with it, or a filesystem that doesn't date directories, leaves the placement open.
  Polaris never prunes the user's registry (ENG-1845).
- **What a cleanup is at is on disk.** Its placement is marked before git may delete the worktree,
  in the same database as the placement. When the mark can't be written, the worktree is kept.
- **A restart puts the fence up again** for each marked worktree, before any service can start a
  Turn. It comes down when the git that was removing it is gone. A git past the removal's limit
  is ended. Where the Host can't list processes (Windows), the fence stands until the directory
  is gone or the limit has passed.
- **A restart finishes what was left**: every cleanup that hadn't settled runs again from the start,
  with every check.
- **Git-ignored files go with the worktree, and the report names them.** A worktree whose only
  extra files are ignored ones, such as `.env`, is removed. The report lists up to 10 of their
  paths and the total, leaving out dependency folders such as `node_modules`. Uncommitted changes
  and untracked files that aren't ignored still keep a worktree. The owner decided this in ENG-1254
  (option B).

## Considered options

- **Keep the Accept waiting for the whole cleanup.** Rejected: a hung git holds the Lead's Turn for
  minutes, for work the Accept doesn't depend on.
- **Interrupt git at 3 s.** Rejected: a stopped removal leaves a half-deleted worktree.
- **Rely on the Daemon's shutdown to end git.** Rejected: a crash runs no shutdown.
- **Keep a worktree that holds ignored files.** Rejected by the owner (ENG-1254). Builds and checks leave
  ignored output in most worktrees, so most would stay.
- **Put the outcome in the Logbook.** Not needed: `status` already carries the last cleanup, and the
  Lead reads it there.

## Consequences

- An Accept's result may be incomplete, and says so. A Lead that needs the outcome reads `status`.
- An ignored file a worker wrote is gone after cleanup; one that matters is copied out before the Accept.
- The last report is in memory, so a restart shows only the cleanups it finishes.
