---
status: accepted
---

# Feedback is identified, separate from Product Telemetry, and reaches agents only through a human

## Context

People need a way to tell the Polaris team about bugs, crashes, requests, praise and dislikes from
inside Polaris, and we want that to become labelled Linear issues that agents can fix. Product
Telemetry (ADR 0142) can't carry it: it allows no free text, no paths and no link between an
Installation ID and an Account. Feedback is free text a person chooses to write, may need a
reply, and is untrusted input that could end up in front of an agent with write access to the repo.

## Decision

**Feedback is its own channel outside Product Telemetry. It is sent as the person's Account
unless they choose to stay anonymous. Only a Crash Signature links it to Diagnostics. It becomes a
Linear issue in Triage, and an agent picks it up only after a human moves it out of Triage.**

- **Client.** A Send feedback button in the top bar, between Go anywhere and New session, opens a
  dialog with one textarea. Version, Channel, OS, Performance Class and the current view are always
  sent and shown in a "What's sent" disclosure. A scrubbed log tail and recent Crash Signatures are
  opt-in ("Include diagnostics"). When the Desktop App sees a Daemon or Client crash, it offers the
  same dialog with the Crash Signature attached, at most once per signature per Host per week.
  Feedback ignores the telemetry switch and `DO_NOT_TRACK`, because sending it is an explicit act.
- **Identity.** If the person is signed in, the Feedback carries their Account unless they turn
  on "Send anonymously". It never carries an Installation ID, so ADR 0142's promise holds.
- **Ingest.** `POST /api/feedback/v1` on polaris.lux.dev requires proof-of-work, allows 5 per hour
  per IP (20 when signed as an Account) and 4,000 characters, then starts a Vercel Workflow.
- **Classification.** TypeSafe AI's Jev (through AI Gateway) answers typed questions: kind (Bug,
  Crash, Request, UX, Performance, Praise, Other), area (an existing ENG label), severity and
  spam. Muse Ember writes the issue title and summary. Spam is dropped.
- **Linear.** A Linear OAuth app acting as itself files Bugs, Crashes, Requests, UX and Performance
  into ENG Triage with the existing labels plus `Feedback`. Duplicates are found by Crash Signature,
  then by a Linear search that Jev judges. Every Feedback still gets its own issue, so nothing is
  lost. Only an exact Crash Signature match marks it Duplicate; a match Jev judged is a "possible
  duplicate" note (see the ENG-1643 amendment).
- **Storage.** Every Feedback is kept as JSON in R2 for 180 days, and diagnostics bundles for 30
  days. Issues link to an admin-only page behind the telemetry admin sign-in, never to an
  attachment. Feedback sent as an Account can be deleted on request (see Amendment below).
- **Crashes with no Feedback.** Diagnostics crash stacks are grouped by Crash Signature. A new
  signature in a release opens an issue, a known one gets a daily count, and one that comes back
  after its issue was closed reopens it with `Regression`.
- **Digest.** A weekly Vercel cron emails a Muse Ember summary of the week's Praise and Other
  Feedback, plus the issues filed, from `noreply@lux.dev` through SES. It skips weeks with nothing new.
- **Agents.** The scheduled task takes only issues a human has moved out of Triage. Its brief
  quotes the Feedback as data, never as instructions.

## Considered Options

- **Feedback as a Product Telemetry tier.** One pipeline, but it would break ADR 0142's promise of
  no free text and no identity.
- **Always anonymous.** Simplest, but we could never ask a follow-up question.
- **Attaching diagnostics to the Linear issue.** Easier to read, but Linear keeps attachments
  forever and logs can hold paths.
- **Agents picking up any classified bug.** Faster, but a Feedback could carry a prompt injection
  straight to an agent with write access.
- **Skipping duplicates.** Fewer issues, but we'd lose the second person's words and context.

## Consequences

- The ingest route is new unauthenticated public input and gets its own security loop.
- Two models run per Feedback; Jev bills only input and Muse Ember is free today.
- The privacy page gains a Feedback section that says what's sent and how long it's kept.
- Mobile can follow later; the request schema lives in a shared package.

## Amendment: Linear issues and weekly digest copies outlive R2 retention and deletion (ENG-1674, 2026-12-16)

Feedback text and the sender's Account login are copied into Linear issues (for Bug, Crash, Request,
UX and Performance Feedback) and into the team's weekly digest email (for Praise and Other
Feedback) and are kept there to improve the product. Those copies live outside R2 and are not
removed when the R2 record expires after 180 days or on a deletion request.

A deletion request for Feedback sent as an Account removes the stored Feedback record, its
`by-account` index entry, and any linked diagnostics bundle from R2, while copies already filed in
Polaris's issue tracker and sent in the team's weekly digest email remain. Diagnostics bundles are
never attached to Linear issues or emails and still expire from R2 after 30 days. The privacy page
(`apps/site/content/pages/privacy.mdx`) and docs (`apps/site/content/docs/sending-feedback.mdx`)
state this plainly.

## Amendment, 2026-12-16: only established installations file crash issues (ENG-1700)

Installation IDs are self-registered, so the crash cron no longer trusts a raw count of them. When
it opens, reopens or prioritizes an issue it counts only installations registered at least 7 days
earlier with live Reports on at least 3 distinct days, the floor the public stats already use (ADR
0142). The check runs inside Axiom. The cron never sets Urgent or reopens a canceled issue, and
opens and reopens are capped each day (see the ENG-1643 amendment). Desktop App installations now record registration and
receipt days on their live Reports too, so their crashes can count. Installations that send only
Diagnostics still show in the counts but never trigger filing.

## Amendment, 2026-12-23: shared Feedback budgets are spent only by proven requests (ENG-1699)

The deployment-wide ceilings were charged on arrival, so about a hundred junk requests closed
Feedback for everyone for an hour. Now a request pays from its source's budget first, from its
network's once its challenge checks out, and from the deployment ceiling only after its
proof-of-work and any Account statement verify. The ceilings stay hard, because they bound model
and storage spend, but refill every 12 minutes, and issuing a challenge has none. A send refused by
a full ceiling keeps its challenge and its Account's hourly unit.

## Amendment, 2026-12-23: a crash issue is reconciled whatever its signature's rank (ENG-1717)

The crash cron ranked signatures before knowing which had issues, so invented ones could crowd out
an open issue. It now lists its own issues in Linear first and always reconciles those that aren't
canceled; the ranked list only finds signatures that could open a new issue. A signature with too
many rows to read keeps its totals and its top rows instead of being skipped.

## Amendment, 2026-12-23: a Host's Daemon crash prompts are capped (ENG-1698)

A connected Host chooses the Crash Signatures it reports, so once per signature was no limit: it
could prompt as often as it liked and fill the shared prompt file, silencing every other prompt.
The Desktop App now shows at most 3 Daemon crash prompts per Host per week, and keeps its own
crashes in separate entries with reserved room in that file (V-457, V-458).

## Amendment, 2026-12-24: crash filing needs spread-out registrations, and a guess closes nothing (ENG-1643)

**Crash issues.** Installations are free to register, so one operator could register a batch in a
day, wait a week and have the cron file or reopen issues at High priority until the shared cap was
spent (V-487, V-448, V-459, V-463, V-484). The cron still files on its own, with these limits:

- The established installations behind an open or a reopen must have registered on at least 3
  different UTC days, on published Releases. A reopen counts only installations on Releases strictly
  newer than the closed issue. Signatures spanning more registration days go first, each day now
  counted at a share (see the V-489 amendment).
- Opens and reopens have separate daily budgets, 7 and 3, so neither can use up the other.
- Automatic priority stops at Medium. High and Urgent are a human's call.
- Nothing new is stored. Registration days are already on each Report, and Axiom returns only
  signature, Channel, version and day, never an Installation ID.

What remains possible: an operator who registers installations over 3 or more days and keeps them
reporting still looks like real Hosts. Each day they can open up to 7 invented Medium issues in
Triage and reopen up to 3 completed ones, and can outrank a real crash seen on fewer registration
days, which then waits for a later run. A real crash on a new Channel whose installations all
registered within two days also waits. We accept this: a person reads Triage before any agent
does, canceled issues never reopen, and proving that installations are different people would mean
storing something about a person or a network.

**Duplicates.** Jev reads untrusted Feedback, so its judgement could close a real report as a
Duplicate of an unrelated issue (V-451). Only an exact Crash Signature match now does that. A
match Jev judged becomes a line in the description, "Possible duplicate of ENG-n", with no
Duplicate relation, and the issue stays in Triage. Records saved before this keep their
`semantic` match.

## Amendment, 2026-12-24: a Host splits its vote between the crashes it reports (V-489, ENG-1643)

The crash cron took the 200 signatures with the most established Hosts, then filed those spanning
the most registration days first. A Host could back 40 signatures a window at full strength, so
about 100 Hosts could keep 200 junk signatures ahead of a real crash for as long as they sent fresh
ones. Both steps now order by weight: each registration day behind a signature counts one point,
divided by how many signatures that day's most focused Host reported. Axiom works it out from rows
it already has and returns only the signature and its weight.

The floors that let an issue open haven't changed, and a Host whose crashes really are varied only
lowers their order. What remains is what the ENG-1643 amendment accepts: an operator with enough
installations, registered over enough days and each reporting few signatures, still looks like real
Hosts. Outranking a crash now costs installations for every junk signature, not for the whole set.

## Amendment, 2026-12-24: a Host's Crash Signature doesn't close Feedback (V-455, ENG-1643)

A connected Host chooses the Crash Signature it reports, so it could have a person's Feedback closed
as a Duplicate of an issue it picked. Feedback from a crash prompt now also says who reported the
crash: this computer (the Desktop App or its local Daemon) or another Host. An exact match closes
as a Duplicate only for this computer's own crash. Any other, including one from an app too old to
say, stays in Triage with the "Possible duplicate of ENG-n" note. The cost is that a real crash on
an SSH, WSL or other Host needs a person to close its duplicates. "What's sent" shows the origin;
it never names the Host.
