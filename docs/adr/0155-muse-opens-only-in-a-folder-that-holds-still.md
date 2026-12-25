---
status: accepted (ENG-1806)
---

# Muse Code opens only in a folder that holds still

## Context

Muse Code loads Polaris's tool servers only in a folder it trusts, and there it also starts the
servers of a project's `.mcp.json`. Polaris therefore refuses a Workspace with a `.mcp.json` in it
or in an ancestor. Muse reads the file itself later, as it answers `session/new`,
`session/resume` or `session/load`, and nothing covered the time between the two reads (V-145).

The better fix is an option that turns project servers off. Muse 1.5.5 has none: not in
`muse --help`, `muse acp --help` or `muse mcp list --help`, not in its documentation, and the
likely `-c` settings are refused as unknown. Without trust it starts no servers at all, Polaris's
included.

## Decision

**Polaris watches the folder while Muse opens a session, and any change is fatal.**
`harness/acp/museGuard.ts` wraps every open, new or resumed:

1. It records which folders the Workspace path goes through, as given and resolved, and watches
   each one the Host user can write.
2. Once the watches are live it checks again for a `.mcp.json` and for Muse's trust. Only then does
   Muse start.
3. While Muse starts and opens the session, a change to a `.mcp.json` in any of those folders, or a
   path that leads to another folder, ends the open. Muse is stopped and the user is told why.
4. After Muse answers, Polaris waits 100 ms for late reports and repeats both checks before the
   session is used. No Turn is sent before that.

A folder that can't be watched or read ends the open too. Other files may change freely.

## What remains

This detects a change; it does not prevent one. Exactly:

- Muse may already have started a server from a file that appeared during the open. Polaris stops
  Muse and never uses the session, but can't undo what that server did in the meantime.
- A change that is reversed before the last check is caught only by its watch report. If the
  operating system drops or delays that report past the 100 ms, the change is missed.
- A folder the Host user can't write is not watched, only checked before and after.
- The guard ends when the session is open. Muse reads the file only during the open (measured on
  1.5.5), so a later `.mcp.json` matters at the next open, which checks again.

All of these need another process already running as the user, or one with more rights, in a folder
the user told Muse to trust. Such a process is outside what Polaris defends against. The guard is
for the ordinary case: a checkout or a tool that writes the file at the wrong moment.

If Muse gains an option that ignores project servers, Polaris should pass it and drop the watches.

## Alternatives

- **Refuse Muse entirely**: closes the window, and removes the Harness for a case that needs a
  second process.
- **Start Muse without trust**: Muse then loads none of Polaris's servers.
- **Open Muse in a private copy of the folder**: the session would edit the copy.
