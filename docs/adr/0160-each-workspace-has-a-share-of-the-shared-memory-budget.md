---
status: accepted (ENG-1806), amended by ENG-1835 (a retry window, and a share per Agent Session)
---

# Each Workspace has a share of the shared memory budget

## Context

Shared Memory keeps one store per Host, and the store has fixed totals: 1,024 live lessons, 16,384
guard hashes and 16,384 request rows. Guards and receipts outlive the lesson they came from, because
they are what stops a forgotten lesson from returning and a retried request from running twice. The
totals are shared by every agent on the Host. A guard is needed for good; a request row only for as
long as a retry can still come.

## Decision

**A quarter each.** Agents in one Workspace can use up to a quarter of each total: 256 live lessons,
4,096 guard hashes and 4,096 request rows. The Host totals stay as they were and are still checked.
The share is a fixed number, so what one Workspace writes never changes what another may write.

**Lessons and guards by Workspace, not by Agent Session.** Lessons belong to a Workspace and outlast the session that
wrote them, and a new session is free to start. An Agent Session writes from one Workspace, so a
Workspace's share also bounds each of its sessions.

**Requests are remembered for 24 hours.** The tools ask an agent to reuse `requestId` on a retry, and
now say for how long. A day covers a Harness timeout, a restart and a night's sleep. Before
each write, the rows past their window are deleted in a transaction of their own, so a refused write
doesn't undo it and no timer wakes an idle Daemon. A later
retry is a new request: a revise or forget is refused by its `expectedRevision`, and a create saves
the lesson again.

**One Agent Session can use 1,024 request rows,** a quarter of its Workspace's. One that loops on
saving and forgetting runs out alone, and gets its room back as its rows age out.

**Charged to who asked.** A request row records the Workspace of the agent that asked, as the digest
guards already use. An owner's change to a Workspace lesson is charged to that Workspace and is
never refused. Host lessons each need an Approval and count only towards the Host's totals.

**Forgetting always works.** An agent's ordinary forget is checked against the Host's totals only, so
a session or Workspace over its share can come back under it.

## Consequences

- The v3 migration adds the Workspace to each request row. Older rows have none and count only
  towards the Host's totals. A Daemon from before v3 refuses the store.
- The v4 migration adds each row's time and a digest of the Agent Session that asked. Older rows start
  their 24 hours when the store is opened, by a read or a write, and count towards no session. A Daemon from before v4 refuses the
  store.
- Four Workspaces at their full share still use up the Host's totals: for a day in request rows, for
  good in guards, and until some are forgotten in lessons.
- The sessions of one Workspace can use up their shared part, and one session can fill its Workspace's
  live lessons. The owner, and any agent there, can still forget them.
- An abandoned Approval's reservation goes after a day too, so a Turn that runs longer can ask again.
- The window follows the Host's clock. Set back, it keeps rows a day longer; a jump forward drops them early.

## Alternatives

- **Reclaiming rows of forgotten lessons.** It would weaken the guards and exact retries.
- **Dropping a session's oldest rows at its share.** A looping session could then push out a request
  that is still being retried.
- **A five-minute window,** as for calls without a `requestId`. A restart or a sleeping computer
  outlasts it.
- **A timer that prunes.** It would wake an idle Daemon for rows that only matter at the next write.
- **A share of what is left.** Each write would shrink every other Workspace's room.

`apps/daemon/src/sharedMemory/README.md`, "Pilot write budget", has the full rules.
