# macOS CLI retirement uses kernel responsibility

Accepted · ENG-1272

A detached process group handles signals efficiently, but a macOS CLI helper can move to a different group or be reparented. Darwin's fork notices have no child PID and can coalesce. A missing child in a later walk is indistinguishable from a command that already finished. An environment marker is also not reliable: macOS can hide the environment of Apple binaries from same-user callers.

Polaris starts each dedicated ACP process, Harness availability probe and Plan Limit source command below a dedicated macOS supervisor. The supervisor re-execs with the system's responsibility disclaimer spawn attribute, preserving only stdio and its control channel. It verifies that the kernel reports its own unique process ID as its responsibility owner before it allows command startup. The supervisor itself stays alive while the command and its helpers retire: macOS can stop reporting responsibility for a process once its responsibility owner exits. The CLI gets the caller's environment and working directory only after the gate opens.

The normal command is in a separate detached process group, so signalling that group does not kill the supervisor. At teardown the supervisor walks the command tree and looks for same-user processes whose kernel responsibility ID matches its own. It retains their process identities, signals them or their owned groups, and checks again before confirming retirement. This finds reparented Apple binaries without reading their arguments or environment. The checks are bounded and there is no fork watcher or per-Turn polling. A completed short-lived child has no live identity to signal or wait for, and cannot leave behind an unmatched event that blocks an ACP restart.

The extra supervisor costs startup time, not periodic work: a 12-sample source-build `/usr/bin/true` launch-and-retire check on a Mac14,13 measured a median 104.5 ms, up from 12.6 ms on `80e9e605`. This buys ownership for helpers after the CLI exits without polling for the lifetime of the invocation. A shared responsibility owner would not distinguish reparented helpers of concurrent invocations. Keeping the owners separate lets one retirement leave another invocation's helpers alone.

Five interleaved samples from fresh Daemons on the same Mac, with seven local Harness CLI fakes, measured a 228.0 ms median availability RPC on `80e9e605` and 488.8 ms with the supervisor. Both returned the same seven versions and statuses. The probe batch runs concurrently, so the added RPC latency is not seven times the per-command cost. Median startup to `hello` was 936.1 ms and 767.4 ms respectively, with overlapping ranges; this run does not establish a startup improvement.

The supervisor now imports the Effect modules it uses directly and resolves Darwin's libc without loading the Host platform service. In seven interleaved fresh Bun processes per version with the transpiler cache disabled, importing the gate and Darwin retirement modules took a median of 72.5 ms on `63fca18f` and 39.1 ms with the narrower imports. This measures module loading only. Availability still opens a separate supervisor for every CLI invocation.

The following source-build timings establish the baseline for the three retirement paths. Each column is the median of five interleaved samples with Bun 1.4.4. Availability measures the first refresh RPC after a fresh Daemon answers `hello`, with seven local Harness CLI fixtures. Usage measures one fixture returning JSON. Dedicated ACP measures initialization, Stop and confirmed exit of a fixture. Within each OS the outputs matched across revisions.

| Workload | macOS `80e9e605` | macOS `63fca18f` | macOS `c2c088c4` | Linux `80e9e605` | Linux `c2c088c4` |
| --- | ---: | ---: | ---: | ---: | ---: |
| Availability refresh | 165.3 ms | 477.7 ms | 292.7 ms | 346.0 ms | 327.7 ms |
| Usage command | 53.0 ms | 132.2 ms | 97.5 ms | 73.2 ms | 71.8 ms |
| Dedicated ACP open and retire | 43.4 ms | 115.3 ms | 87.6 ms | 232.5 ms | 229.3 ms |

The import change recovered 185.0 ms of the availability refresh median in this run. The refresh still took 1.77× the base median, and dedicated ACP open and retire took about 2×. The remaining cost buys a separate ownership identity for each invocation, so reparented helpers can be accounted for independently. Linux ran in a local arm64 container with networking disabled, and its before-and-after ranges overlapped for all three workloads. Windows timings were not measured.

The three-run quick idle/cold-start comparison failed the historical timing gates (11.9 busy background cores versus the baseline's 2.7). Settled idle without a Client measured one process, 76.42 MiB footprint and 7.50 wakeups/s versus one process, 76.33 MiB and 10.90 wakeups/s in the historical baseline. The noisy run does not establish a latency baseline; it did not replace the committed one.

This uses private macOS interfaces exported by libSystem. A supervisor that cannot obtain its own distinct identity cannot start the CLI. Kernel responsibility is inherited by ordinary CLI children and is not a sandbox or an authorization boundary. A process launched independently by a system service need not share the CLI's identity. An externally killed supervisor loses the anchor, and identity checks before POSIX signals cannot eliminate every PID race. The Linux subreaper and Windows Job Object paths are unchanged.

On Linux, a killed supervisor no longer leaves its command running unsignalled (V-96). Each command starts with a random `POLARIS_PROCESS_OWNER` value, and when the supervisor dies by a signal the Daemon scans `/proc` for it and stops those processes and their children. The scan runs only then, so it costs nothing while a command runs. An environment marker is reliable enough here, unlike on macOS, because Linux shows a process's starting environment to its own user. A process that drops its environment and is reparented is missed, so retirement still reports unconfirmed. macOS keeps the limit above.
