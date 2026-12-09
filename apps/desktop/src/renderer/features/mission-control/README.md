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
| `model/sections.ts` | S (ENG-1357) | The empty query's fixed sections and the stable-rows merge |
| `model/frecency.ts` | S | Intentional visits (~5 s) and Frequent's scores, per device |
| `model/ranking.ts` | S | Query ranking inside each kind, Needs You first, dead ends |
| `model/focus.ts` | S | Hover takes focus only after the pointer moves |
| `model/lead.ts` | L | Lead rows, nested needs-you workers, IN PLAY and GROUPS, the Loop line |
| `constellation/` | L | Behind `model/lead.ts`: the Lead row, the Lead summary, the drill-in tree, their words, and the 120-Task `fixture.ts` for P, V and the final gate |
| `ui/`, `index.ts` | K (ENG-1358) | The card, the TUI well, the rocket header, ⌘K and the title-bar field; deletes `features/jump` |
| `ui/prompt*`, `ui/drillIn*` | P (ENG-1359), after K | Prefixes, number keys, the Lead drill-in |
| `ui/preview*` | V (ENG-1360), after K | The preview pane, the Lead preview, approving in place |

Outside this folder:

| Path | Owner | What |
|---|---|---|
| `packages/protocol/src/unseen.ts`, `SessionSummary.unseenSince` | C0, frozen | Wire shapes for Unseen: `MarkSessionSeen`, `SessionSeenChanged` |
| `packages/protocol` (unions, capability), `apps/daemon`, `packages/spec`, `store/hostModel.ts` | U (ENG-1356) | Adds the command and event to the unions, the decider, the fold, the spec, and carries `unseenSince` onto `SessionEntry` |
| `DESIGN.md`, `docs/adr/0140-*`, `docs/adr/0141-*` | D | The Mission Control section and the ADR follow-through |

Sending `MarkSessionSeen` on an intentional visit is wired by K from S's visit signal once U lands.
