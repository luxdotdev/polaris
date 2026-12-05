---
status: accepted (ENG-1128)
---

# Trust gates language tooling only

## Context

Trust is the user's per-Host choice that lets Polaris run a Workspace's own code. It began with
Language Integrations (the Editor's tooling, plugins and formatters) and was then extended
elsewhere: dispatch refused a worker with `E-SETUP-TRUST` until the Workspace was trusted, worktree
setup rechecked Trust before spawning, a Loop's command check read as not run in an untrusted
Workspace (ADR 0067, ADR 0122), a Review fetch in a trusted Workspace ran the repository's own ssh
command, proxy and credential helpers (ADR 0056), and trace auto-instrumentation and profiling were
refused in an untrusted one.

In practice the user works in Workspaces they registered on purpose, whose agents already run
arbitrary commands under their permission mode. The Trust prompt sat in the Editor, far from
dispatch, Review and traces, and blocked work without protecting anything the agents could not
already do. The owner decided on 2026-12-05 that these gates go.

## Decision

Trust gates language tooling only; nothing else in Polaris reads it.

- Constellations, worktree creation and worktree setup never require it: dispatch has no Trust
  refusal, setup runs whenever a command is configured or detected, and a Loop's command check is
  gated only by the Lead's permission mode (auto or full-access). Setup keeps its allowlisted
  environment without credentials (ADR 0054).
- A Review fetch never requires it and is always safe without it: it runs as all automatic git does
  (ADR 0056), so nothing the repository's own config names runs (its ssh command, credential
  helpers, proxy, hooks, fsmonitor, upload-pack). The user's own ssh command and credential helpers
  come from the Host's config (global and system), never the repository's. The `trusted-fetch` git
  mode is gone; a repository that only fetches with its own deploy-key ssh command must get that
  from the user's own config.
- Trace auto-instrumentation and profiling never ask for it; read-only sessions are still refused.

`WorktreeSetupTrust`, `WorkspaceTrust`, `E-SETUP-TRUST` and `trusted-fetch` are removed with no
migration (the user base is small and known).

## Workspaces Polaris creates or clones

A Workspace Polaris creates (Open folder's new folder) or clones (Review's "Clone on…") for the
user starts trusted on that Host (ENG-1129). The user just made it, so asking them to trust it
protects nothing.

- `RegisterWorkspace` carries an optional `origin`: `created`, `cloned` or `existing` (the default).
  The Client that made the directory says so; the Daemon cannot tell on its own.
- The Daemon records Trust at registration, before the ack, only when the origin is `created` or
  `cloned` and the command comes from the user's own Client (a Client with user access, not an
  Agent Session). An Agent Session, an Extension, a Linked Device or a Teammate claiming either
  origin registers the directory normally, untrusted, without failing.
- A directory the user registers as it is (`existing`) stays undecided, so the Editor asks.
- The trade-off: a pull request's repository cloned with "Clone on…" may not be the user's, and
  the Editor runs its language tooling (plugins, formatters, project TypeScript) without asking.
- The record is the one the Editor's Trust prompt writes, through the language services' one
  repository (one serialized writer), so an automatic grant never overwrites a concurrent decline.
- Automatic Trust never overrides a decision: when any record already names the directory (by
  its real path, under any Workspace id, as with an alias path or a removed and re-registered
  Workspace), it stands and nothing is granted. A record that can't be read or decoded may hold
  a decision, so it blocks the grant too; the Workspace stays undecided and the Daemon logs it.
- A retried registration (the same command id) runs the grant again, so a failed write is repaired;
  until then the Workspace is undecided and the Editor asks.
- Older Daemons drop the unknown key and register the directory untrusted, so no capability gates it.

## Consequences

- A newly registered, untrusted Workspace can be dispatched to, reviewed and traced at once.
- The Editor's Trust prompt is the only place a user meets Trust, and never for a Workspace
  Polaris created or cloned for them.
- The Trust requirements in ADR 0056 (Review fetch), ADR 0067 (setup and checks) and ADR 0122 (Loop
  checks) are superseded.
