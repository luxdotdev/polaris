# Polaris Subagent reports

ADR 0143. The Daemon queues a report when a linked Subagent's Turn ends. The parent's next eligible boundary starts a new `SubagentsReported` Turn through the Session machine; it cannot steer a live Harness. The oldest prefix takes up to 32 reports and 32,000 characters per Turn (ADR 0131). It does not bypass a user Turn already queued or wake a parent held after a restart. Archive retires the parent's pending results.

`store/subagentReports.ts` projects the queue from child Turn ends. Background receipts are the report Turn's trigger, written with the report Turn in the same commit. Foreground receipts are reserved command ids, committed before returning text; only the original parent Turn can take the child's first report this way. Timeout or cancellation leaves uncovered reports queued for background delivery. The observer subscribes before scanning the queue on startup and after a dropped subscription; it has no debounce or idle polling timer.

The Daemon distinguishes a parent’s `subagent send` at dispatch with a Turn id marker, not with the `Client` actor or the caller's command id. A queued message keeps the marker when it starts, so only user prompts and steers are attributed to the user.

Both paths use the store's private text transfer check. Each report takes the final reply and user guidance, or one line for a failed or stopped Turn. Long replies are capped per report; `read_history { session, turn, replyOffset }` continues at the omitted text with the ordinary history access checks.

`awaitForegroundReports(parentSessionId, started)` is the foreground `subagent start` hook. Call it after committing the successful starts and releasing the spawn lock. It keeps no Harness-specific state and does not stop children at the deadline.
