# Owned CLI processes

Dedicated ACP, Harness availability probes and Plan Limit source commands share this reaper. Availability and Usage wait for retirement before returning a result, including after a zero exit. An interrupt also waits for retirement. ACP still tracks forks only while a Turn is active; short commands track them only while the command runs.

- Linux runs each invocation below its own child subreaper. It adopts orphans, signals only identity-checked pidfds, and waits for the adopted tree to empty. The Daemon reports unconfirmed retirement if the supervisor does not exit within two seconds of requesting retirement; the supervisor keeps reaping. Launch requires usable pidfds (Linux 5.3 or newer).
- Windows gates launch on assignment to a no-breakaway, kill-on-close Job Object. The Daemon checks Job accounting before confirming retirement.
- macOS retires the detached process group even after its leader exits. A group that is not confirmed empty after escalation prevents retirement from succeeding. The reaper also captures ancestry and fork/exit events and looks for exact, random inherited ownership markers without logging or retaining command lines or environments. This is best-effort, not a sandbox: an unobserved descendant that leaves the group and whose marker is missing or unreadable may be missed.

The Linux and Windows supervisors start in their own working directory with a restricted environment. Only the supervised command receives the caller's working directory and CLI environment, after the startup gate opens.
