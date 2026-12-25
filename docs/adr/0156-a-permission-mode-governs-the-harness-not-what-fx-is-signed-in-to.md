---
status: accepted (ENG-1806)
relates: ADR 0011
---

# In Auto and Full access, an fx worker may call the user's signed-in MCP servers

## Context

A Permission Mode decides which actions a Harness takes without asking. For most Harnesses,
Polaris sees each request and answers it by the mode. fx asks Polaris only in Supervised.

Polaris opts fx Workers into the MCP servers of the user's own fx profile (ENG-1303, ADR 0011), so
that a Worker has the tools the user has in fx. Those servers are signed in as the user. Together,
the two mean that a call to one of them can run with no Polaris approval (V-104).

## Decision

**We accept this. In Auto or Full access, an fx Worker can call the MCP servers the user is signed
in to in fx, with the user's access, and Polaris does not ask first.**

| Mode | Who decides a call to a profile server |
|---|---|
| Supervised | The user: fx sends calls its own rules don't settle to Polaris as approvals. |
| Auto | fx: its permission rules and its safety reviewer. Polaris is not asked. |
| Full access | Nobody. The call runs. |

This covers fx Agent Sessions that are Workers. Other fx sessions are not opted in.

The reason is that both modes mean this. The user picks Auto to let the Harness judge, and Full
access to have nothing asked; the user signed in to those servers for fx to use. An approval for
these calls alone would stop unattended Workers and make the same mode mean different things.

A user who wants to be asked runs the Worker in Supervised. A user who wants a server out of reach
removes it from fx, or signs out of it there. Polaris reads neither the profile nor its sign-ins.

## Consequences

- The user docs say it where the modes are explained, and so does the ACP driver's README.
- A change to what fx forwards in Auto, or a way to choose profile servers per session, reopens
  this decision.
