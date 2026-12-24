# Mission Control

The ⌘K place to go anywhere in Polaris (CONTEXT.md, Mission Control; ADRs 0140 and 0141). It
replaces `features/jump`.

C0 froze the contracts below so the slices of ENG-1353 run in parallel. Each task owns its files
and edits no one else's. A change to a frozen contract goes through the Lead.

## Who owns which file

| Path | Owner | What |
|---|---|---|
| `model/types.ts` | C0, frozen | `MissionItem`, `Section`, section order and caps, the Lead summary shape |
| `places/index.ts` | R (ENG-1355) | The `Place` type and the registry: lookup by id, list by kind, deep-link resolve, visibility |
| `places/review.ts` | ENG-1365 | The Review kind: the pull requests, files and findings Review already holds, as places |
| `model/sections.ts` | S (ENG-1357) | `buildSections` (the empty query's fixed sections), `stableMerge` and `stableMergeSections` (stable rows), `isNeedsYou`, `isFinished`, `isWorking` |
| `model/frecency.ts` | S | `recordVisit`, `frecencyScores` (Frequent, per device), `encodeVisitLog`/`decodeVisitLog`, and the dwell signal: `nextDwell`, `dwellDeadline`, `INITIAL_DWELL` |
| `model/ranking.ts` | S | `rankQuery` (inside each kind, Needs You first), `deadEnds`, `matchSpans` for highlighting, `itemScore`, `wordScore` |
| `model/focus.ts` | S | `nextFocus`: hover takes focus only after the pointer moves |
| `model/lead.ts` | L | Lead rows, nested needs-you workers, IN PLAY and GROUPS, the Loop line |
| `constellation/` | L | Behind `model/lead.ts`: the Lead row, the Lead summary, the drill-in tree, their words, and the 120-Task `fixture.ts` for P, V and the final gate |
| `ui/`, `index.ts` | K (ENG-1358) | The card, the TUI well, the rocket header, ⌘K and the title-bar field; deletes `features/jump` |
| `ui/MissionControl.tsx` | K | The slot: the card, focus, stable rows, keys, opening |
| `ui/items.ts`, `ui/open.ts` | K | Rows from the store (sessions, Leads, Workspaces, Hosts, places, what Review holds) and carrying one out |
| `ui/rows.ts`, `ui/list.tsx` | K | The list's rows (a Lead's workers nested) and their rendering |
| `ui/chrome.tsx`, `ui/rocket.tsx`, `ui/mission-control.css`, `ui/status.ts` | K | Header, flight lane and its motion, status line, key-hint footer |
| `ui/visits.ts` | K | The visit log and Recent in localStorage, the dwell timer, `markSessionSeen` |
| `ui/prompt/` | P (ENG-1359), after K | The prompt line and its chips, prefixes (`prefix.ts`), ⌘1–9 and ⌃N/⌃P (`keys.ts`), Tab into a Lead (`state.ts`, `drill.ts`, `DrillList.tsx`), a session or a Workspace (`inside.ts`, `useInside.ts`, ENG-1370), and `control.ts`, which runs the card's keys; `#constellation/mission-control` previews it on the 120-Task fixture |
| `ui/preview*` | V (ENG-1360), after K | The preview pane, the Lead preview, approving in place |

Outside this folder:

| Path | Owner | What |
|---|---|---|
| `packages/protocol/src/unseen.ts`, `SessionSummary.unseenSince` | C0, frozen | Wire shapes for Unseen: `MarkSessionSeen`, `SessionSeenChanged` |
| `packages/protocol` (unions, capability), `apps/daemon`, `packages/spec`, `store/hostModel.ts` | U (ENG-1356) | Adds the command and event to the unions, the decider, the fold, the spec, and carries `unseenSince` onto `SessionEntry` |
| `DESIGN.md`, `docs/adr/0140-*`, `docs/adr/0141-*` | D | The Mission Control section and the ADR follow-through |

The dwell timer (`ui/visits.ts`) records each intentional visit and calls `markSessionSeen`, which builds `MarkSessionSeen` and sends nothing until U adds it to the `Command` union; U then dispatches it there.
