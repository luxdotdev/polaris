# Owned CLI processes

Dedicated ACP, Harness availability probes and Plan Limit source commands share this reaper. Availability and Usage wait for retirement before returning a result, including after a zero exit. An interrupt also waits for retirement.

- Linux runs each invocation below its own child subreaper. It adopts orphans, signals only identity-checked pidfds, and waits for the adopted tree to empty. The Daemon reports unconfirmed retirement if the supervisor does not exit within two seconds of requesting retirement; the supervisor keeps reaping. Launch requires usable pidfds (Linux 5.3 or newer).
- Windows gates launch on assignment to a no-breakaway, kill-on-close Job Object. The Daemon checks Job accounting before confirming retirement.
- macOS runs each invocation below a gated supervisor with its own kernel responsibility ID. At teardown, the supervisor checks ordinary ancestry, owned groups, and same-user processes that inherit its responsibility ID. This includes reparented Apple binaries and does not depend on fork notices, arguments or environments. The supervisor stays alive until the checks finish. This is best-effort cleanup, not a sandbox; it cannot make guarantees if the supervisor is killed or work is launched independently. See [ADR 0129](../../../../../docs/adr/0129-macos-cli-retirement-uses-kernel-responsibility.md).

The supervisors start in their own working directory with a restricted environment. Only the supervised command receives the caller's working directory and CLI environment, after the startup gate opens.
