# Amend running Attempts and deliver queued worker input together

## Context

A Lead had to wait for a Claim to correct a worker's brief. Ten queued messages could create ten Turns. Messages to fx workers stayed in transit, including answers sent just before a worker blocked (ENG-1296, ENG-1277). A worker's question could also stay open without reaching the Lead after a Daemon restart.

## Decision

- `amend_attempt {task, text, requestId?}` binds the current Lead to the Task's latest working or blocked Attempt. It appends an amendment to the Logbook as a conversation message. It changes neither the Task definition nor the Claim or the user's approval authority. It always waits for the worker's next Turn boundary, even when the Harness can steer.
- Ordinary messages can still steer a live Turn when the Harness takes them. At a same-Host worker's boundary, the Daemon re-reads the durable inbox under the commit lock, coalesces the queued inputs in order, and commits one Turn, an unblock if needed, and one receipt per input. There is no debounce timer. A batch takes up to 32 inputs and 32,000 characters of input text; the first input is never truncated. Authority applies to each input separately. Cross-Host delivery retains the existing immutable per-input packets and durable acknowledgements.
- Answers to worker questions also wait for the next Turn. An undelivered answer to that Attempt can resume a reason-only block even if the answer preceded the block in the log. An earlier ordinary message cannot resume it. Dependency blocks still need acceptance or a new eligible direct message.
- A Claim stops new deliveries to its Attempt. The Lead's digest and status identify undelivered operator messages at review. When the Attempt settles, those messages expire; they are not retargeted to a later Attempt on the same Session. A broadcast retains its other original recipients until they receive it or settle. The owning Host retires the settled Attempt’s remote outbox entries durably; an already forwarded packet still has to pass the worker Host’s assignment check. An expiry is a resolution with a reason, not a delivery receipt; the Logbook retains the reason, and a late acknowledgement cannot revive an expired message. Messages explicitly held for a Task's *next* Attempt still follow ADR 0119's Logbook rules and the existing hold-and-route contract.
- A question addressed to the Lead reaches a standalone digest, not a best-effort steer. On startup the Daemon re-enqueues each still-open Lead question not already queued, with a new delivery notification ID and the same question ID. This does not add a second question to the Logbook, reopen an answer, or auto-continue an interrupted Lead Turn. The next available digest includes the question.

## Verification

`workerBoundary.test.ts` exercises fx's non-steering delivery path through the SQLite store, Session machine and delivery observer: ten inputs in one Turn, answer-then-block, an amendment before any Claim, claim and expiry, and a question whose digest committed before the Daemon stopped. MCP HTTP and Claude in-process transport tests exercise the new action and reject forged authority. The Quint model treats amendment/expiry as operator-message details and redelivery as a fresh notification for the same runtime question.
