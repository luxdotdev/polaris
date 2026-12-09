# Navigator channel smoke (ENG-1293)

Run on December 9, 2026. Both commands in the smoke runner exited `0`:

```sh
bun /tmp/eng1293-smoke.ts claude
bun /tmp/eng1293-smoke.ts fx
```

Each run initialized a synthetic Git Workspace and launched a fresh `polaris serve --foreground` from source with a short, separate `/tmp` `POLARIS_HOME` and socket. A local test Client dispatched the worker, read the Host and Agent Session feeds, and answered the test decision. No installed Daemon was restarted. Both runs used a real Claude Code Navigator and Lead. The second used a real fx Worker; this checkout declares fx Worker support but not Lead support (`harness/acp/harnesses.ts`). The test Client allowed only the exact synthetic fx `ask` tool call when the Harness requested permission.

```text
[claude] PASS real claude Worker Tool Call mcp__polaris__ask
[claude] PASS Watch Turn Tool Call mcp__polaris__answer; Worker question closed without user approval
[claude] PASS Watch decision in Host Needs You feed; question="Should the fixture theme be cobalt or amber?"; choices=Cobalt/Amber
[claude] PASS Watch Tool Call mcp__polaris__message_user returned "The user answered: Cobalt"; pending=0; Navigator prose folded
[claude] PASS Worker received the Navigator answer as a Turn
[claude] PASS end to end
[fx] PASS real fx Worker Tool Call mcp_polaris_ask
[fx] PASS Watch Turn Tool Call mcp__polaris__answer; Worker question closed without user approval
[fx] PASS Watch decision in Host Needs You feed; question="Should the fixture theme be cobalt or amber?"; choices=Cobalt/Amber
[fx] PASS Watch Tool Call mcp__polaris__message_user returned "The user answered: Cobalt"; pending=0; Navigator prose folded
[fx] PASS Worker received the Navigator answer as a Turn
[fx] PASS end to end
claude exit=0; fx exit=0
```

The runner compared the Daemon, protocol and Client source before and after the run; both fingerprints were `7e0a7a5cc73b6dcfce06e9b75d0781bb5e3b8eaa0b9974ce82510284f31bb981`. `bash /tmp/eng1293-run.sh` orchestrated both runs. Full output on the smoke Host: `/tmp/x2-final-smoke-summary.log`. This verifies the real Harnesses and Client feed, not a rendered Desktop or Mobile App.
