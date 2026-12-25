---
status: experimental (v1; revisit before it leaves the experimental toggle)
---

# A Navigator watches the Lead, and Watch Turns stay folded away

## Context

A Constellation's Lead is also the user's conversation about it. Every Claim, Blocked wake,
question, verdict and Gate reaches the Lead as a digest Turn (batched 2s/20s), so a long
Constellation passes 100 Turns. The user's own exchange gets buried. So does a question the
Lead asks in prose instead of through `ask`, which then never puts it in Needs You. The pattern
comes from Ryan Vogel: a main thread sits above the orchestrator and only interrupts the user
for decisions.

## Decision

**A third tier, the Navigator.** This is an experimental toggle in constellation settings,
read when a Constellation starts. With it on, `plan start` starts a new Lead session and the
caller becomes its Navigator. The Lead nests under the Navigator as a Worker nests under its
Lead. [ADR 0130](0130-seats-hold-and-resume-on-plan-limits.md) chooses the fresh Lead's Harness and Model. Its transcript still shows in the
Constellation view. v1 has one Navigator per Constellation. When the Constellation finishes or
is canceled, the Navigator becomes a plain session again.

**An attached Navigator speaks through a typed channel.** A Turn the user starts keeps its prompt
and explicit updates and questions. The Navigator’s plain reply stays folded, even on that Turn.
A routine Lead Turn joins the Navigator's digest instead of starting a Watch Turn. `status`
shows the pending count. The next wake takes the pending Lead Turns, the last assistant message,
and the changes since the previous watch. If no signal arrives, the first pending Turn sets a
30-minute ceiling. New Turns cannot move it, and a Daemon restart preserves it.

A Lead Turn without a reply, reportable graph changes or input from the Navigator does not
join the digest. A queued Navigator input does not change that: only a receipt identifying
that exact Turn can make the end a reply. Digest-triggered status replies and kickoff status
replies that only follow the Lead's own graph actions ride the next Watch without setting the
ceiling. Conversational replies and user-authored plan changes, dispatches and Accepts still set it.
The Lead's own plans, dispatches, send-backs, answers, messages to workers and Logbook notes are
not standalone news. They remain in history; a
send-back or answer by the Lead is not queued back to that Lead. A direct message to the
Navigator is a separate signal, not a routine status reply (ENG-1294).

These signals can wake the Navigator before the ceiling:

- A user question routed to the Navigator. A blocking question skips the debounce.
- An escalation: a question escalated to the user, a Claim handed up, or a Loop handed up.
- A direct `message` to `navigator`, a Lead reply to an input delivered from the Navigator,
  or a requested or committed Lead handover.
- Completion or archival, or a Loop that stops capped or unchecked. A stopped Loop does not
  release the Navigator. A failed Attempt is routine and remains the Lead's to handle or hand up;
  there is no separate failed Constellation state.

With a Navigator attached, the Lead asks for user decisions through `ask`, never by putting
lettered or numbered choices in its Turn text. If it ends a Turn with an apparent question and
filed none on that Turn, the Daemon wakes the Navigator and sends the Lead a short re-ask note.
The check reads the Turn's items, not the bounded reply preview. A reply omitted from that
preview can still be checked after a restart, independently of the routine digest. A check that
finds no question records its disposition. If the preview omitted readable prose, the disposition
restores the reply's routine eligibility using its original end time. Markdown without readable
text adds nothing. Startup only scans outstanding checks, in bounded batches.
The check is conservative about losing questions: an occasional unnecessary wake is acceptable.
A plain Lead keeps its existing way of asking the user. An attached Navigator reaches the user
through Polaris questions and `message_user`:

- `update`: shown in the transcript, with no notification.
- `decision`: puts the Navigator in Needs You and notifies the user.

**Notifications follow the Navigator, not the Lead (ENG-1310).** While an open Constellation
has a Navigator attached and started with Navigator enabled, its current Lead's Turn ends and
its own `notify` are quiet. A Harness question still exists in the Lead transcript, but does not
raise a banner, push, Live Activity alert or Needs You badge. Since it also ends no Turn, the
Navigator is told of it as a Lead message with its options, once per request (ENG-1375), and
sends the user to the Lead's transcript, the only place it can be answered.

**A Harness question always reaches someone (ENG-1806).** It wakes the Navigator at once, without
the batching delay, because the Lead can do nothing until it is answered. It becomes the user's in
two cases:

- The Navigator is away (Dormant, Failed, Limited or archived) while the question is open: at
  once, whether or not it was told before.
- The Navigator is live, but no Watch has carried the question 60 seconds after it was told.

A question a Watch has carried stays with the Navigator unless it goes away. Handing over goes
through the Session machine (`approval.handToUser`), which records the pending request again with
`forUser: true`. The question then counts like any other: the Lead shows in Needs You, with the
badge, banner, push and Live Activity, until it is answered or withdrawn. This replaces the single
notification of ENG-1778, which left nothing in Needs You and missed a Navigator that was busy or
went away later. The deadline is read from the recorded signal, so a restart keeps it. A Client
that doesn't know `forUser` keeps the question quiet, as before. The Navigator is still told, and
told that the user has it too.

Once the question is
answered or withdrawn, no later Watch carries it. The Lead's text in a Watch passes the same
Shared Memory admission as a worker's: text from a Lead that read private memory is withheld from
a Navigator that may not see it, which is told only that the text is private. A typed question routed to the user
by escalation or fallback still reaches them, as do explicit hand-ups, pending Approvals, Secret
Requests and a Turn waiting on Continue. Failure and Stop signals are not suppressed when the
Lead has no Navigator. Release, detachment and Lead handover take effect from the committed
Host feed, on the Desktop App, Mobile App and Extensions. Disabling the experimental setting
applies to the next Constellation, as at start. None of this rewrites Session State, pending
requests, or list membership for the Lead.

A routine Watch cannot send `notify`, even if the tool is listed in a cached catalog. A Watch
never sends a generic Turn-ended alert; the released Navigator's final `notify` is the one
outcome alert, keyed by its Turn ID even if retried just after that Turn ends.

Watch Turns fold into a disclosure. Navigator prose does not generate a reply preview. If it lists
lettered or numbered choices, Polaris queues one private corrective Watch Turn telling it to re-ask
with structured `options`; a corrective Turn cannot queue another. In Developer Mode, both full transcripts show. Session State
stays truthful (Working during a Watch Turn), and only the view hides it.

**The Navigator holds the user's intent, not their authority over approvals.** It answers
questions the user's instructions already settle, including Worker questions addressed to the
user, which now go to it first, and escalates the rest. It never grants a permission approval:
those still go straight to the user. It steers only by messaging the Lead; its messages are
labeled as the Navigator's, never as the user's. It doesn't edit the graph, so the Lead stays
the graph's only owner. The Navigator may request a Lead handover, and the new Lead nests
under it. The user can still message the Lead or a Worker directly, and the Navigator sees
that on its next wake. Completion or archival releases authority immediately and leaves one
standalone final Watch Turn owed. A steer into an already working Turn cannot spend that wake.
The final Turn includes the digest still owed at release. The Navigator writes a short,
self-contained outcome and calls the plain session's `notify` with that outcome. Polaris keys
that notification by the final Turn's ID, not the tool call's ID. A retry does not repeat a
notification already recorded. A Share still goes through the Navigator. While the Navigator
is Dormant, Failed or Limited, escalations fall back to today's routing, and it catches up
from one coalesced wake when it returns.

## Considered options

- **No new agent.** The Lead's transcript would split into the user's channel and event Turns,
  with a typed escalation tool. It's cheaper, with no second LLM hop. Rejected because the Lead
  still decides what counts as a question, and it doesn't always use `ask`.
- **Wake the Navigator on every routine end or only on typed signals.** The former woke it
  every few minutes; the latter could bury prose questions indefinitely. A digest with a fixed
  ceiling keeps those questions discoverable without the steady stream of Watch Turns (ENG-1276).
- **Relay-only authority**, where every decision goes to the user. Rejected because it brings
  back the interruptions the Navigator exists to absorb.

## Consequences

- Turns need a trigger recorded in the log. Today a digest Turn has no actor, which reads as
  the owner's.
- Routing user-addressed questions to the Navigator changes who may answer them. The Quint spec
  and its README mapping change in the same work.
- Where a question to the user waits is recorded as it is asked (`routedTo` on the question's
  notification and on the open question), not kept in Daemon memory. A restart then keeps a held
  question with the Navigator, and Clients hide it from Needs You until it is escalated, falls
  back or the Navigator is released. A field was chosen over a new event: Clients that don't
  know it ignore it and keep showing every question.
- `notificationPolicy.ts` reads the attachment and the start setting. The Host snapshot lists
  both, and the Host feed carries `NavigatorAttached` and `NavigatorReleased` in order behind
  `constellation.navigator`. A Daemon without the snapshot flag keeps the previous behavior.
  Teammates cannot subscribe to that Host feed. `shares.session-attention` gives them only a
  `quietLead` flag scoped to the Agent Session they can already read, in its Snapshot and in
  sequenced changes. The Daemon folds the same graph facts in order; a reconnect takes a fresh
  Snapshot so it never applies today's flag to past Turns. It does not disclose the Navigator
  or the graph through that feed. Even G2 uses the SDK's attention selector for auto-open, the
  prompt, the action menu and voice answers. Mobile Home's Constellation row shows the Lead's
  actual Session State separately from its Needs You badge.
- The pending digest folds Lead `TurnEnded`, `TurnStarted` (Continue), and `NavigatorWatched`
  in log order. It does not depend on
  the bounded Session snapshot. Startup merges only navigated Leads' Turn facts into the graph
  replay; it does not load other Sessions' Turn events. No periodic timer is added: pending work
  arms one deadline, and a due watch held for a Session waits for its next event.
- `NavigatorWatched.at` records the delivery clock for replay. Older watches without it follow
  their original wake rule. Older releases never retroactively queue a final watch.
- A live steer prepares a stable delivery ID and the exact event prefix before the Harness
  accepts it. An acceptance receipts that prefix, never a newer Lead revision; a refusal keeps
  it due. Because a Harness has no durable idempotent receipt, a restart with an unresolved
  preparation never resends its routine digest. The facts remain in status and history.
  Wake-worthy items under an unresolved preparation are redelivered once with the same ID and
  a restart marker. This prefers an identifiable duplicate of a decision or message to losing it.
  The same-process Lead handover race cannot duplicate either kind of delivery.
- `TurnStarted` and `NavigatorWatched` commit together, before the Harness launches. Every
  eligible Watch interrupted by a Daemon restart or upgrade stays queued as an interrupted Turn.
  Startup subscribes to delivery events but never waits for a Harness to open: opening it needs
  the same Constellation services that startup is building. After the Daemon is listening, the
  normal delivery pass rechecks the queued Turn ID, commits Continue and launches that same Turn
  with a stable restart marker around its original prompt. A cut on either side of Continue
  leaves the same Turn recoverable; no new watch receipt is needed. An explicit Stop, pending
  approval or forced Harness restart does not trigger automatic continuation.
