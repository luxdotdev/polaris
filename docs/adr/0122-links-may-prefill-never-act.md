---
status: accepted (ENG-1115)
---

# Links may prefill, never act

## Context

The Desktop App accepts `polaris://` links from other applications and websites.
Session and Workspace links navigate to an existing object. A reader of the docs
also needs a way to bring a page into a question without copying its title and URL.
Links are external input: their text cannot authorize work or choose permissions.

## Decision

`polaris://session/<hostId>/<sessionId>` and
`polaris://workspace/<hostId>/<workspaceId>` navigate as before.
`polaris://docs/<slug>` opens the new-session composer in the current connected
Host's home Workspace, falling back to the connected local Host, then the first
connected Host. The home folder is registered as `home` on first use, even when another Workspace is open.

The docs slug must exist in `@polaris/docs`' page catalogue, the same inventory
used to build the docs bundle. The app composes the prompt from that page's known
title and canonical Markdown URL. Unknown slugs, extra path segments, queries and
fragments are ignored. A quiet caption identifies the draft's docs source, and
the cursor lands at the end for the reader to add their question. The caption hides
when the draft no longer starts with that prefill.

A link fills an empty draft or replaces an untouched previous docs prefill only.
It preserves attachments and form choices. An edited or unrelated draft stays as
it is; a quiet composer message says the docs page was not added. External links
cannot discard typed work.

No link sends a Turn, approves a request or changes a permission mode. The docs
composer uses the normal default Harness and the user's default permission mode.
The user reviews the draft and presses Send. Registering or revealing the home
Workspace only prepares this composer; no Agent Session starts before Send.

## Consequences

- New link kinds must preserve this boundary: navigation or editable prefill,
  never an instruction to act.
- Links wait up to 15 seconds for a Host to connect. A timeout shows a visible
  message, including "Connect a host to ask about the docs" for docs links.
- A later link supersedes pending work; an asynchronous home lookup cannot
  replace navigation the user has made in the meantime.
- The docs catalogue is bundled with the app; this path needs no network request
  to the site and cannot inject a prompt or permission through URL parameters.

## Verification follow-ups

- [ENG-1122](https://linear.app/luxdev/issue/ENG-1122): packaged OS cold-launch links,
  signing, push and CI were not exercised in C1; the native composer was checked
  on fixtures. Complete these through the normal PR and release flow.
- [ENG-1123](https://linear.app/luxdev/issue/ENG-1123): Reduce Motion, the colourblind
  palette and complete keyboard traversal still need a manual audit. Both themes,
  all densities and native cursor placement were checked.
- [ENG-1124](https://linear.app/luxdev/issue/ENG-1124): improve shared smoke/test
  diagnostics for sandbox socket/process limits and lazy-render readiness. Initial
  restricted runs and intermediate screenshot checks failed; corrected unrestricted
  runs passed with strict CSP. This is a tooling follow-up, not a remaining link bug.

Ordinary new-session and docs home requests use one onboarding ensurer and its
pending map, so concurrent requests share the same home registration.
