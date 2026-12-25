---
status: proposed (ENG-1821)
amends: ADR 0145
---

# The phone keeps Home's last rows, and connects quietly

## Context

A cold start knew nothing of a Host until its first Snapshot, and every screen said Reconnecting
or Offline once 5 seconds had passed, though the first attempt was still under way. Opening the app
looked broken when nothing was.

What Home shows is private: agent session titles and Workspace names. A Host may be unlinked, or
its unlink cut short by the app quitting, while a write of its rows is on its way.

## Decision

- **One file per linked Host** (`src/home/cache`), written through the widgets' Expo module under
  complete data protection and out of backups. It holds only what a row draws: no request, reply,
  error, path or Model, only the kind of request a row waits on, so its card keeps its size. It is parsed with a versioned Schema; anything else reads as nothing known.
  A file is at most 200,000 characters, is written at most every 10 seconds and when the app
  leaves the front, and expires after 7 days. A Host shared by a Teammate is never kept.
- **Forgetting wins.** An unlink ends the Host's open handles as it leaves the list, before any
  Keychain write, and deletes after whatever write was running. A launch deletes the files of Hosts
  no longer linked. A new link deletes what an earlier one left before it is saved.
  `homeCache.tear.ts` checks this over the real cache and the real linked Hosts.
- **Kept rows are drawn, never counted or acted on.** They reach only the screens
  (`shownHostsOf`). The widgets and the Live Activity read the live feeds (`homeHostsOf`), and the
  badges count what a Host has confirmed since the launch.
- **A quiet state above the Connection State** (`src/home/feed/quiet.ts`). The machine is unchanged;
  `shownConnectionOf` decides what is said of it. A first attempt after a launch or a resume reads
  "Updating" until an attempt fails or 10 seconds pass; a resume says nothing for its first second.
  A drop while the app is in front stays unsaid for 5 seconds, as before. Needs Attention, and a
  Host that goes Offline while in front, are named at once. A resume is the connection's own
  `frontAt` (ADR 0167). A link found dead just after one is only known to be the resume's by time, so
  a drop within 8 seconds of it counts as such.

## Consequences

- A Host that revoked this iPhone from its own side can't tell it so. Its rows stay, named as away,
  until the user unlinks it or 7 days pass.
- A kept Needs You card holds one line for a command. One that asked something longer grows when
  the request arrives.
- While Updating after a resume, rows the phone has seen this launch keep their actions. One tapped
  before the link is back fails and says so.
- An app launched while the iPhone is locked can't read the files, and shows Home loading.
