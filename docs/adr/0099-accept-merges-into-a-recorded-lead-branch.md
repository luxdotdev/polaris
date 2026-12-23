---
status: accepted
fixes: Accepting a Claim merges into whatever branch the Lead's shared checkout has (ENG-610)
amended: 2026-12-05, a Lead can retarget its lead branch or checkout after start (ENG-1147)
---

# Accept merges into a recorded lead branch

## Context

Accept merged the claimed head into the Lead's checkout's current branch (`constellation/merge.ts`).
The Lead's checkout is usually the Workspace root, which other Agent Sessions share and switch
between branches. On 2026-10-30 an Accept landed on another session's feature branch, which was
then merged into local `main`; the next Accept was refused only because that checkout happened
to be dirty. Gates ran in the same checkout, and new worker branches started from its `HEAD`,
so they verified and built on whatever branch it had too.

## Decision

A Constellation records its lead branch (`Constellation.leadBranch`): the branch the Lead's
checkout is on when a Plan starts the graph, read in the runtime's preparation and passed to the
pure decider through its context. Only a retarget changes it afterwards (see Retarget).

Accept merges the claimed head into the checkout that holds the lead branch
(`constellation/leadCheckout.ts`):

- the Lead's own checkout when it is on the lead branch, because git checks a branch out in
  one worktree only and moving the ref under it would corrupt its index;
- otherwise a Daemon-owned worktree at `<Lead checkout>.worktrees/<Constellation>/@lead`, added
  on the lead branch when missing and switched back to it if it was moved.

The merge's checks are unchanged (no hooks, refuses on a dirty, detached or mid-merge checkout
or a conflict, ADR 0068 for signing). Another checkout holding the lead branch, such as another
session's worktree, refuses with `E-LEAD-BRANCH-BUSY` rather than merging under it. A deleted
lead branch refuses with `E-LEAD-BRANCH`, a directory git doesn't know at the lead worktree's
path with `E-LEAD-WORKTREE`.

The same checkout hosts a Gate's session, a worker's default base is the lead branch, and
worktree cleanup checks that work is merged into the lead branch rather than the Lead's `HEAD`.

A graph started before the lead branch was recorded, or whose Lead checkout was detached at
start, keeps the earlier behaviour: its Lead's checkout and current branch.

## Default integration worktree (amended 2026-12-08, ENG-1299)

A new Constellation in a Git checkout with a commit reserves its own lead branch,
`polaris/integration/<Constellation>/lead`, and checks it out at
`<repo>.worktrees/<Constellation>/integration`. Plan validates the start before creating it
from the Lead's starting commit, even if the source checkout has uncommitted changes or is
detached. Git normally checks a branch out in one worktree only, so the integration branch is
separate from the branch the Lead's session is on. Neither that branch nor its working copy
moves when Polaris accepts work. The Lead can publish or merge the integration branch later.

Accepts and Gates use this worktree, and new workers base their branches on its ref. Gates run
the configured worktree setup there before their first Turn, deferring it if the Lead is mid-Turn. The location
and ref are reserved for integration, not worker placement. Already-started graphs and explicit
retargets keep their earlier behavior. A branch-only retarget back to the default branch finds the
same integration worktree. A missing git checkout or an unborn HEAD provisions no target.

A Dispatch or SendBack that names a base asks for that exact commit. It will not borrow another
Task's tracked worktree. Polaris fast-forwards an existing clean, managed worker checkout, but
refuses a dirty or divergent checkout, or a move that would overwrite an ignored file. The refusal names how to start in a
separate worktree and branch. This lets a review Task launch at a Claim's head without sharing the
author's worktree. Formal Inspections have their own detached checkouts (ADR 0119).

A Dispatch without a base that starts a Task on a new Loop Round asks for the lead branch's head in
the same way, on this Host or a worker Host (ENG-1634): the Round reads the work with the last
Round's fixes in it, and a dirty or divergent worktree is refused with the reason, never reset. A
retry within a Round, and a SendBack, keep the worker's own head. The final Task's first Dispatch is
refused in a named checkout or an existing Agent Session whose HEAD lacks the lead branch's head.

## Retarget (amended 2026-12-05, ENG-1147)

Fixing the lead branch at start left no way out when the start was wrong. A Lead on a devbox
started from a checkout that was on another Constellation's branch, so its Accepts merged
there; and when that checkout was dirty, `E-LEAD-DIRTY`'s fix said "commit or stash", and the
Lead stashed the owner's edit.

The Lead or the user can now retarget (`ConstellationCommand.Retarget`, the Lead's `retarget`
tool): a `branch`, a `checkout`, or both. No Desktop App control sends it for the user yet.

- `branch` must exist. It becomes the lead branch; Accept finds its checkout as before.
- `checkout` must be a worktree of the Lead's repository, given by absolute path. It is
  recorded as `Constellation.leadCheckout` and stands in for the Lead session's own directory
  wherever the Lead's checkout is read: Accept's merge, a Gate, a Loop's check, a worker's base
  and worktree cleanup. Alone, it takes the branch it is on (`E-RETARGET-DETACHED` when none).
  A worktree Polaris manages (`<checkout>.worktrees/<Constellation>/…`: a Task's, or any
  Constellation's lead worktree) is refused as a checkout (`E-RETARGET-CHECKOUT`).
- **Authority.** The Lead may retarget the branch freely: Polaris then merges in its own
  worktree for that branch. The Lead may retarget the checkout only to its own session's, the
  one it started in. Any other checkout needs the user's binding; the Lead is refused with
  `E-RETARGET-CHECKOUT`, whose fix is to retarget the branch instead or ask the user. The
  incident was a Lead merging into a working copy that wasn't its own, so a Lead alone never
  points Accepts at one.
- A branch held by a checkout other than the target is refused at the retarget
  (`E-LEAD-BRANCH-BUSY`), so the refusal doesn't wait for the next Accept. Its fix offers that
  checkout only to the user or to the Lead that started in it; a Polaris-managed holder gets
  no such offer.

- **Repository identity.** The Lead session's own checkout is the anchor for its repository;
  a recorded checkout is never trusted as one. At the retarget, and again before every merge
  and before new work is based on it, the checkout's git common directory (resolved through
  symlinks) must be the anchor's, and the anchor's own worktree list must hold it
  (`foreignCheckout` in `constellation/leadCheckout.ts`). A path that merely resolves to the
  same place, such as a symlink swapped in for another clone, is refused: `E-RETARGET-CHECKOUT`
  at the retarget, `E-LEAD-CHECKOUT` at Accept, with the fix of retargeting back to the Lead's
  own checkout. Reads and cleanup fall back to the Lead's own checkout instead of refusing.
  The same check covers the checkout Accept finally selects: the Daemon-owned lead worktree
  is validated before it is switched back to the lead branch or merged into, so its
  registration alone is never trusted. A retarget that names only a branch validates the
  recorded checkout it keeps.
- **One step at a time.** A retarget is a review step (`inspection/fence.ts`, ADR 0119): it
  waits for an Accept or a verdict that is preparing its merge, and they wait for it, so a
  merge and its record always name the same target.

The runtime's preparation reads git (`constellation/transfers/retarget.ts`) and the pure
decider records `LeadTargetChanged` (capability `constellation.retarget`); the same target
again records nothing. A retarget moves no commits. Work accepted earlier stays on the old
branch: the event and the tool's result name the accepted Tasks the new branch lacks, and the
Lead merges them over itself.

Polaris never stashes, resets or discards what a lead checkout holds, and no longer tells a
Lead to. `E-LEAD-DIRTY` names up to ten changed files and gives the ways out: commit them if
they are the Lead's, ask the user, or leave the checkout as it is by branching from the lead
branch and retargeting to the new branch, which Accept merges in the Daemon-owned worktree.

## Consequences

- An Accept never moves the Workspace root's branch by default. An explicit retarget or a legacy
  graph can still use the branch checked out there.
- The lead worktree stays until the user removes it; Polaris doesn't clean it up yet.
- The Quint spec leaves git out of Accept (the merge is runtime preparation), so it is
  unchanged; its README's mapping names where the merge lands. `LeadTargetChanged` maps to no
  spec action for the same reason.
- An older Client is not sent `LeadTargetChanged` and keeps showing the earlier lead branch
  until it reconnects.
- After a retarget that names a checkout, new Task worktrees are added next to that checkout
  (`<checkout>.worktrees/<Constellation>/`); existing ones stay where they are.
