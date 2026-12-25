# Polaris Subagent reports

ADR 0143. The Daemon queues a report when a linked Subagent's Turn ends. The parent's next eligible boundary starts a new `SubagentsReported` Turn through the Session machine; it cannot steer a live Harness. The oldest prefix takes up to 32 reports and 32,000 characters per Turn (ADR 0131). It does not bypass a user Turn already queued or wake a parent held after a restart. Archive retires the parent's pending results. A parent working for a paused Constellation takes no report until it resumes (`../../engine/pausedInput.ts`); the observer tries again on the graph's events and on a mirror change.

`store/subagentReports.ts` projects the queue from child Turn ends. The background report Turn's trigger reserves its batch at journal time. If Continue finds no durable Harness output for that Turn, it sends the saved report prompt on the same Turn; otherwise it continues normally.

Only the original parent Turn can take the child's first report in the foreground. The assembled response reserves its reports by digest without removing them from the outbox. A matching Harness tool result confirms them in the same commit as the tool item. Unconfirmed reservations expire at the parent Turn's end, including during recovery. The observer subscribes before scanning the queue on startup and after a dropped subscription; it has no debounce or idle polling timer.

The Daemon distinguishes a parent’s `subagent send` at dispatch with a Turn id marker, not with the `Client` actor or the caller's command id. A queued message keeps the marker when it starts, so only user prompts and steers are attributed to the user.

Both paths use the store's private text transfer check. Each report takes the final reply and user guidance, or one line for a failed or stopped Turn. Long replies are capped per report; `read_history { session, turn, replyOffset }` continues at the omitted text with the ordinary history access checks.

`awaitForegroundReports(parentSessionId, started)` is the foreground `subagent start` hook. Call it after committing the successful starts and releasing the spawn lock. It keeps no Harness-specific state and does not stop children at the deadline. A pending child Stop hands the child off rather than reporting its work finished. If the Turn's background report is delivered before native confirmation, it distinguishes the ended Turn from the unconfirmed work.
