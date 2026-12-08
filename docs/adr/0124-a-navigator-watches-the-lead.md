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

**What the user sees depends on how a Turn started.** A Turn the user starts shows as usual.
When the Lead's Turns end, Polaris starts a Watch Turn on the Navigator, coalesced like the
Lead's digest. The Navigator wakes with the Lead's last message and what changed in the
Constellation, so it catches questions the Lead asked only in prose. A Watch Turn reaches the
user only through `message_user`:

- `update`: shown in the transcript, with no notification.
- `decision`: puts the Navigator in Needs You and notifies the user.

The rest folds into a disclosure. In Developer Mode, both full transcripts show. Session State
stays truthful (Working during a Watch Turn), and only the view hides it.

**The Navigator holds the user's intent, not their authority over approvals.** It answers
questions the user's instructions already settle, including Worker questions addressed to the
user, which now go to it first, and escalates the rest. It never grants a permission approval:
those still go straight to the user. It steers only by messaging the Lead; its messages are
labeled as the Navigator's, never as the user's. It doesn't edit the graph, so the Lead stays
the graph's only owner. The Navigator may request a Lead handover, and the new Lead nests
under it. The user can still message the Lead or a Worker directly, and the Navigator sees
that on its next wake. A Share goes through the Navigator. While the Navigator is Dormant,
Failed or Limited, escalations fall back to today's routing, and it catches up from one
coalesced wake when it returns.

## Considered options

- **No new agent.** The Lead's transcript would split into the user's channel and event Turns,
  with a typed escalation tool. It's cheaper, with no second LLM hop. Rejected because the Lead
  still decides what counts as a question, and it doesn't always use `ask`.
- **Wake the Navigator only on typed signals.** Rejected for the same reason: prose questions
  would stay buried.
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
- Every Lead Turn now costs a coalesced Navigator Turn as well. Autocompact keeps the
  Navigator's own context in check.
