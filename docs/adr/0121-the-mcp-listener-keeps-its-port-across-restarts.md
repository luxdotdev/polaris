---
status: accepted (ENG-1078)
---

# The Host's MCP listener keeps its port across Daemon restarts

## Context

A worker's Polaris tools reach the Daemon at `http://127.0.0.1:<port>/mcp/<token>`. Tokens
live in `mcp.sqlite` and survive a restart, but the listener bound port 0, so each Daemon got
a new port. Codex's app-server outlives the Daemon (see the Codex README) and its thread stays
loaded: a running Turn keeps going, and `thread/resume` on a loaded thread rejoins it without
applying the new `mcp_servers` config. Such a worker kept calling the old port and its `claim`,
`ask` and `block` failed. Claude and OpenCode serve the tools in-process, and ACP agents are
the Daemon's children reopened with fresh bridge files, so they already get the current URL.

## Decision

The Host's listener binds the port it last bound, recorded in `mcp.sqlite`, and binds a new
one only when another process holds it, recording that instead. Nothing re-attaches servers
to a loaded Codex thread: app-server has no request for it.

## Consequences

- Every URL issued before a restart keeps working after it, for any Harness, with no timer
  or polling.
- If another process takes the port while the Daemon is down, threads still loaded on the old
  URL lose their tools until app-server unloads them; sessions opened later get the new URL.
