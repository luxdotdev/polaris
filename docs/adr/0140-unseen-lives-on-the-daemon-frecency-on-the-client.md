---
status: accepted (owner, 2026-12-09; ENG-1356)
---

# Unseen lives on the Daemon; frecency lives on the Client

## Context

Mission Control (CONTEXT.md) puts the places that need the user first before anything is typed.
One of those is an Agent Session whose Turn ended since the user last looked at it: Unseen.
Polaris has no such concept today. The nearest is the Needs You dismissal, kept in one Mac's
localStorage (`features/needs-you/dismissed.ts`), and the jump menu's `nav.recent`, an ordered
list of eight places kept per window.

Mission Control also ranks a Frequent section from how often the user opens a place
(frecency, as Vercel's Find does).

Both could live on the device or on the Daemon. A user moves between the Desktop App, the
Mobile App and Extensions, and the Daemon has to stay light on a Raspberry Pi.

## Decision

**Unseen is Daemon state.** A session becomes Unseen when a Turn ends in Idle, Failed or Limited
and becomes seen when any Client reports the user looked at it (an intentional visit: the
session stayed in view about 5 seconds). The mark is an event in the session's log, folded like
any other, so every Client agrees and a session read on the phone stops shouting on the Mac.
Mission Control drops an Unseen session from its Finished section after 12 hours; that is
presentation, not state.

**Frecency is Client state.** Each Client device records its own intentional visits locally and
ranks Frequent from them. Nothing is sent to the Daemon.

## Considered

- **Both on the device.** Simplest, but a session seen on the phone stays Unseen on the Mac, the
  exact noise Mission Control exists to remove.
- **Both on the Daemon.** Frecency is a personal habit per device (a phone opens different places
  than a desk), changes on every navigation, and would wake the Daemon for no shared benefit.

## Consequences

- A new command (mark seen) and event change how commands are decided and folded: the protocol,
  the Quint spec and the model-based tests change with it (AGENTS.md, Verification).
- Unseen is not a Session State: a session is Idle and Unseen at once, so the Agent Session
  machine is unchanged.
- The Needs You dismissal stays per device for now; moving it to the Daemon is a follow-up.
- Clearing frecency is per device; there is no cross-device "Frequent".
