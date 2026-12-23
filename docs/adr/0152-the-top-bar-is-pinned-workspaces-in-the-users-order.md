---
status: accepted
---

# The top bar is pinned Workspaces in the user's order

Supersedes the machine bar and the listing order in [ADR 0037](0037-hidden-workspaces.md);
its rule that hiding never hides a Needs You stands (ENG-1736).

## Context

The top bar showed a chip per Workspace up to 10, then turned into one tab per Host at 11 and
back only at 9. The owner reported three problems with it:

- Reaching a Workspace past the switch took a Host tab and then a sidebar group.
- The way to avoid the switch was to hide Workspaces, so hiding meant both "I don't need this" and
  "keep me under the limit". Hidden ones were then listed only in a right-click menu, Settings and
  the palette.
- Chips were ordered by registration date, with no way to change it.

## Decision

- **Pins.** `Workspace.hidden` stays on the wire and now reads as "not pinned". The bar shows every
  pinned Workspace, however many, and scrolls sideways. The first ten take ⌃1 to ⌃0.
- **All.** A list fixed at the bar's right edge holds every Workspace under its Host, with search,
  a pin per row and a drag handle per Workspace and Host. The machine bar, its threshold and the
  sidebar that grouped a whole Host's sessions are gone: the sidebar always shows one Workspace.
- **One order per Host, whether pinned or not.** An unpinned Workspace has its own place, and its
  chip appears there while it is open or a session in it needs you. It takes no ⌃N, so its coming
  and going never shifts the others' shortcuts.
- **The Workspaces' order lives on their Host**, as `Workspace.position`, so every Client of the
  Host agrees, as they do about pins. `MoveWorkspace { workspaceId, before }` names the neighbour
  rather than an index: two Clients with different views of the list still mean the same place.
- **The Hosts' order lives on each Client** (`hostOrder`, beside the collapsed Hosts): no Host
  knows of the others.
- **A Workspace moves only within its Host.** Mixing Hosts would need a Host label on every chip.

`MoveWorkspace` commits a `WorkspaceUpdated` for each Workspace whose position changes. Positions
are absent until the first move, which numbers that Host's whole list; a Workspace added later has
none and sorts last. Code that copies a Workspace goes through `withWorkspace`, which keeps the
position: the hand-written copies before it dropped any field they didn't name.

A Client shows its own move at once and drops it if the Host refuses. Only Hosts that announce
`workspace.order` take one; on an older or unreachable Host the handles are off.

## Considered

- **Chips that fit, the rest behind "+N".** What shows would depend on the window's width.
- **Named sets of Workspaces.** They scale further, but the user has to maintain them, and Hosts
  already do much of that job.
- **Unpinned Workspaces after the pinned ones, with no order.** The owner wants a related Workspace
  to keep its place between two pinned ones.
