# Owned CLI processes

Dedicated ACP, Harness availability probes and Plan Limit source commands share this reaper. Availability and Usage wait for retirement before returning a result, including after a zero exit. An interrupt also waits for retirement. ACP still tracks forks only while a Turn is active; short commands track them only while the command runs.

- Linux runs each invocation below its own child subreaper. It adopts orphans, signals only identity-checked pidfds, and waits for the adopted tree to empty. Launch requires usable pidfds (Linux 5.3 or newer).
- Windows gates launch on assignment to a no-breakaway, kill-on-close Job Object. The Daemon checks Job accounting before confirming retirement.
- macOS captures ancestry and fork/exit events and looks up exact, random inherited ownership markers at teardown. It does not log or retain the inspected command lines and environments. This is best-effort process tracking, not a sandbox: an unobserved descendant that no longer carries its inherited marker may be missed.

The Linux and Windows supervisors start in their own working directory with a restricted environment. Only the supervised command receives the caller's working directory and CLI environment, after the startup gate opens.
