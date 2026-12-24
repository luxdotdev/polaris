---
status: accepted (owner, 2026-12-09; ENG-1355, ENG-1357)
---

# Mission Control ranks in fixed sections over one registry of places

## Context

Mission Control (⌘K) replaces the jump menu as the one place to go anywhere in Polaris. Two
choices shape it, both taken from Vercel's Find and adapted.

**What it can reach.** Vercel keeps a single schema of every page and setting, and its tabs,
sidebars and search all read it, so search never goes stale. Polaris has no such source: the
eight views (`shared/views.ts`), nineteen Settings sections (`routes/selection.ts`), panes,
deep links (`routes/deepLink.ts`) and commands are each defined separately.

**How it orders the empty query.** A single blended score (urgency, recency, frequency, state)
can feel magical, but nobody can say why a row is where it is, and it reorders unpredictably.

## Decision

1. **One registry of places** in the Desktop App: each place has an id, a name, aliases, when it
   is visible and how it is opened. Mission Control, the sidebar's Settings list and deep links
   all read it. Commands stay in the Command Palette's registry; `>` in Mission Control hands the
   query to it. What Review holds (pull requests, and the open Review's files and findings) is one
   of its kinds, `review`, built from Review's own stores as they change (ENG-1365): listing it
   asks no Host or GitHub, so a pull request shows only once Review has read it.
2. **Fixed sections, in a fixed order**, before anything is typed: Needs you, Finished (Unseen
   sessions, ADR 0140), Recent, Frequent, Working. Each is capped and hidden when empty; the
   order never blends. With a query, fuzzy ranking applies inside each kind, Needs You first.
3. **Stable rows.** Results that arrive late never move the focused row or any row still present;
   only rows that left are replaced. Hover takes focus only after the pointer moves.
4. **Tab looks inside** a Lead, a session (its Turns and changed files) and a Workspace (its
   sessions and Worktrees), one level at a time (ENG-1370). A session's Turns come over its
   ordinary feed, open only while inside it. There is no prefix for sessions or files.

## Considered

- **Blended score.** Rejected: unexplainable, and its reordering fights muscle memory.
- **Hard-coding Settings into Mission Control.** Faster now, stale with the first new page.

## Consequences

- Building the registry comes first and touches the sidebar and deep links.
- Section words are plain ("Frequent", not "frecent") and are product copy.
- A dead end always offers "New session: ‹query›" and "Search history for ‹query›"; an LLM
  navigation assistant is a later, separate decision.
- The header's "MISSION CONTROL" banner is a pixel SVG
  (`design/assets/mission-control/banner-{dark,light}.svg`), not ASCII text: ASCII depends on the
  font's block glyphs and line height, while the SVG keeps crisp 4px cells in both themes.
  `banner.txt` is only its source. The header and its rocket are specified in DESIGN.md, Mission
  Control.
