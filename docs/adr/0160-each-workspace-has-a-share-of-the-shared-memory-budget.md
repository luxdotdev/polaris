---
status: accepted (ENG-1806)
---

# Each Workspace has a share of the shared memory budget

## Context

Shared Memory keeps one store per Host, and the store has fixed totals: 1,024 live lessons, 16,384
guard hashes and 16,384 request rows. Guards and receipts outlive the lesson they came from, because
they are what stops a forgotten lesson from returning and a retried request from running twice. So
those rows are never reclaimed, and the totals are shared by every agent on the Host.

## Decision

**A quarter each.** Agents in one Workspace can use up to a quarter of each total: 256 live lessons,
4,096 guard hashes and 4,096 request rows. The Host totals stay as they were and are still checked.
The share is a fixed number, so what one Workspace writes never changes what another may write.

**By Workspace, not by Agent Session.** Lessons belong to a Workspace and outlast the session that
wrote them, and a new session is free to start. An Agent Session writes from one Workspace, so a
Workspace's share also bounds each of its sessions.

**Charged to who asked.** A request row records the Workspace of the agent that asked, as the digest
guards already use. An owner's change to a Workspace lesson is charged to that Workspace and is
never refused. Host lessons each need an Approval and count only towards the Host's totals.

**Forgetting always works.** An agent's ordinary forget is checked against the Host's totals only, so
a Workspace over its share can come back under it.

## Consequences

- The v3 migration adds the Workspace to each request row. Older rows have none and count only
  towards the Host's totals. A Daemon from before v3 refuses the store.
- Four Workspaces at their full share still use up the Host's totals.
- The sessions of one Workspace can use up their shared part. The owner can still edit and forget.

## Alternatives

- **Reclaiming rows of forgotten lessons.** It would weaken the guards and exact retries.
- **A share of what is left.** Each write would shrink every other Workspace's room.

`apps/daemon/src/sharedMemory/README.md`, "Pilot write budget", has the full rules.
