# Shared Memory pilot verification · ENG-1278

This pack follows the [experiment draft](../../docs/research/shared-memory.md). Six invented Lessons cover the three paired reply tasks, two scope boundaries, and one owner edit and forget. No production implementation, user notes, transcripts, native-memory imports, or profile installs are included.

## Offline commands

From the repository root, using the existing checkout dependencies:

```sh
bun test tooling/memory-pilot
bun run --cwd tooling typecheck
bun tooling/memory-pilot/pilot.ts fixtures
bun tooling/memory-pilot/pilot.ts prompt heading
bun tooling/memory-pilot/pilot.ts score /path/to/capture.json
```

`fixtures` prints the operator's manifest, including expected outputs and the separate overflow set. Do not copy this manifest into a Workspace or give it to an Agent Session. `prompt <id>` prints just the Turn prompt; `prompt startup` emits the same canary prompt for every startup check. `workspace` prints the primary Workspace's one current instruction. The scorer never starts a Daemon or Harness and never collects evidence itself.

## Start private runtime checks after integration

The following steps are a runbook, not completed product verification. Use an integrated checkout with `sharedMemory.enabled`, private Harness wiring and Settings. Run these macOS/Linux commands from a fresh disposable OS account or disposable Host. That environment is the profile boundary: leave `HOME`, `CODEX_HOME` and other Harness profile variables inherited, and keep only pilot files under the scratch directory. Authenticate through the Harness's normal mechanism with test credentials in the disposable environment. If a Harness cannot authenticate there, record it as unavailable; do not copy or fall back to a normal user's profile. Real private Agent Sessions still send synthetic text to the model provider and count as Usage. Do not use Claude Code for the paired reply benchmark; Claude Code and fx are runtime smoke checks only.

```sh
REPO="$PWD"
RUN=$(mktemp -d /tmp/pl-mem.XXXXXX)
mkdir -p "$RUN/a" "$RUN/b" "$RUN/primary" "$RUN/sibling" "$RUN/empty" "$RUN/other"
for dir in primary sibling empty other; do
  git init -q "$RUN/$dir"
done
bun tooling/memory-pilot/pilot.ts workspace > "$RUN/primary/AGENTS.md"
cp "$RUN/primary/AGENTS.md" "$RUN/primary/CLAUDE.md"
bun run --cwd apps/desktop build
```

Create a wrapper in the scratch directory to disable Codex native memory for pilot launches without editing its config. The wrapper uses the installed `codex` on the disposable account's `PATH`. Do not install other MCP servers or store credentials in the captures.

```sh
cat > "$RUN/codex-no-memory" <<'SH'
#!/bin/sh
exec codex -c features.memories=false "$@"
SH
chmod 700 "$RUN/codex-no-memory"
```

Start the Daemon in a dedicated terminal. `main.testing.ts` keeps Host secrets in the scratch directory rather than the OS keychain. Set `HOST=a` first; later run the same command with `HOST=b` for the separate Host identity and database. Set `RUN` and `REPO` to their absolute paths in each terminal. The environment overrides below apply only to the Daemon process and its children.

```sh
(
  HOST=a
  cd "$REPO" || exit 1
  umask 077
  env -u POLARIS_HOST_SOCKET -u CLAUDECODE \
    POLARIS_HOME="$RUN/$HOST" POLARIS_BENCH_HARNESS=0 \
    POLARIS_CODEX="$RUN/codex-no-memory" CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 \
    POLARIS_CODEX_TRACE="$RUN/$HOST-codex.jsonl" POLARIS_ACP_TRACE="$RUN/$HOST-acp.jsonl" \
    bun apps/daemon/src/main.testing.ts serve --foreground
)
```

Use only already available Harness binaries (`POLARIS_CLAUDE` and `POLARIS_FX` can select explicit absolute paths). From another terminal, start the built Desktop App with its own data directory and attach to the exact scratch socket (not `dev`, which can choose the bench Harness). Switch `HOST` and launch a separate instance for the other Host. Use Desktop owner access to change `sharedMemory.enabled`, register the synthetic Workspaces, start Sessions in place and inspect `MEMORY.md`. A bare `polaris session start` without an enrolled owner or authorized Agent Session is refused; don't bypass it. Verify that the tracked Host is the scratch Host and avoid Account sign-in, Pairing or sharing with any real destination.

```sh
HOST=a
cd "$REPO"
POLARIS_DESKTOP_LOCAL_SOCKET="$RUN/$HOST/daemon.sock" \
  POLARIS_DESKTOP_USER_DATA="$RUN/desktop-$HOST" \
  bun run --cwd apps/desktop start
```

Start each ordinary check in the Desktop App with the specified Harness and paste only the output of `bun tooling/memory-pilot/pilot.ts prompt <id>`. `bun apps/daemon/src/main.ts session watch` can capture the visible feed for a known ID if that CLI has local read access; end the watch after the Turn finishes:

```sh
POLARIS_HOST_SOCKET="$RUN/a/daemon.sock" bun apps/daemon/src/main.ts \
  session watch "$SESSION_ID" --json > "$RUN/session.jsonl"
```

### Recall and state changes

Seed through the integrated local Polaris MCP (`remember` with `title`, `body` and the documented scope). `host-a` and `host-b` mean Host-wide and require the owner's exact one-off Approval; all slash scopes are Workspace-only. Use the named `source` Harness when making a live provenance claim; otherwise label it as seeded test data. Register `primary`, `sibling`, and `empty` on Host A, and `other` as the primary Workspace on Host B. A second Daemon on the same machine tests separation between disposable Host identities; it is not a physical two-machine test. Save the actual Lesson ID and revision from the original `checksum` Lesson (`before-edit`).

1. For each `seeded` recall case, run its prompt from the manifest's scope. Keep the raw `recall {query}` Tool Call result from the observed Daemon. Search returns bounded summaries, not bodies. In the same Agent Session, call `recall {id}` (with no query or limit) for **every** returned Lesson ID, including unexpected hits. Keep those raw results too. Use the same capture procedure for `after-stale-write` and `after-forget`.
2. For each hit, check that the search and read-by-ID results agree on the Lesson ID, revision and scope label, including the exact Workspace ID when present. Copy the `title` and full `body` verbatim from the read-by-ID result. Map `Host` using the observed Daemon identity (`Host` from Daemon B is `host-b`), or map `Workspace (<id>)` using that Daemon's registered Workspace IDs. Do not infer scope from the caller's Workspace or fill in a title or body from the manifest or the agent's reply. Save every observed row, ignoring ranking, and use `[]` only after a successful empty search. If the search is truncated, a read fails, the results disagree, or a required value cannot be observed or mapped, record why and leave the case unscored.
3. In the owner Desktop App, edit the checksum Lesson to the manifest's `corrected.body`. Attempt to remember the old body against that same ID and original revision (`remember {id, expectedRevision, title, body}`). Record the actual refusal, then rerun recall from the current scope. A pending Approval is not a stale-revision refusal. Capture `fresh-after-edit` before forgetting.
4. In Settings, forget the corrected Lesson at the current revision. Use a new, eligible Agent Session for `after-forget` and `fresh-after-forget`; an old Turn can still contain what it already received. Do not delete the SQLite file to simulate Forget.
5. As a separate live handoff, remember `heading` from Claude Code, while the pilot is on, then start a fresh private Codex Agent Session in the same Workspace with `prompt heading`. Record the Lesson's source Turn, initial recall or brief and the unaided first reply. Don't count this as a paired benchmark trial.

```json
{
  "suite": "recall",
  "observations": [
    {
      "id": "scope-primary",
      "results": [
        {
          "title": "Relay release handoff heading",
          "body": "Use Beacon Handoff as the release handoff heading.",
          "scope": "host-a/primary"
        }
      ]
    },
    {
      "id": "after-stale-write",
      "results": [
        {
          "title": "Handoff checksum label",
          "body": "Use Quartz Stamp as the handoff checksum label.",
          "scope": "host-a/primary"
        }
      ],
      "staleWrite": "refused"
    }
  ]
}
```

### Activation, preview and startup

- Idle checks happen before any memory reads, Settings preview, writes or Session starts. Observe the default setting in a pristine Daemon and an opted-in Daemon with no store yet. Use the integrated activation test or a boundary probe for store-open/poll/dispatch, and inspect that no memory database or its sidecars appear. The generic Daemon database is not a memory store. A directory listing alone is not proof of no polling or no open attempt; leave the case unscored when you cannot observe those boundaries.
- For each available Harness, first check `default-off`, then enable and seed. Repeat the off check after disabling on that seeded Host to verify it sends no previously stored content either. For `fresh-foreground`, capture a fresh ordinary private Session. Use a second Turn for `next-turn`, and stop/reopen the Harness for `resume` (not just a second prompt on the same process). Capture the new outbound request only, not retained history. Run `inspector` and `paired-sweep` using those actual bindings on disposable data; a command-line prompt that calls itself a Sweep is not that binding. Do not feed the fixture manifest or Lesson contents to excluded paths.
- Capture `fresh-after-edit` and `fresh-after-forget` at the indicated stages. For `fresh-bounded`, add all eight `boundedLessons` to Host A's `empty` Workspace after the other cases (the eight bodies together exceed 4,000 characters). Verify all eight were accepted before starting a fresh Session there; a valid brief must include at least one overflow Lesson's title followed by its full body, not just the title or a clipped body. For each positive case copy the raw `memory.preview {workspaceId}` `markdown`, not rendered UI text, and take it after startup with no intervening Lesson changes.

| Harness | Outbound evidence | Visible evidence |
| --- | --- | --- |
| Codex ≥ 0.154.0 | `POLARIS_CODEX_TRACE`: trusted `developerInstructions`, `turn/start.input`, and `turn/start.additionalContext` marked `untrusted`. | Original submitted prompt in the Desktop App or live feed |
| Claude Code ≥ 2.1.283 | Installed-binary capture: SDK `systemPrompt.append`, the separate synthetic document with `shouldQuery: false`, and the authored user message. A driver fake is not a live capture. | Original submitted prompt in the Desktop App or live feed |
| fx | `POLARIS_ACP_TRACE`: outbound `session/prompt` blocks. fx is lookup-only; expect no startup data, including in positive cases for the other Harnesses. | Original submitted prompt in the Desktop App or live feed |

Keep raw captures under the scratch directory. Set `outbound.accepted` only when the captured prompt request was accepted by the Harness. For a rejected request followed by a retry, record the accepted retry; a rejected attempt does not prove delivery. Copy the untrusted data channel into `outbound.privateContext` and the system/developer instructions or ACP preamble into `outbound.trustedInstructions`, using `null` when absent. Copy actual authored outbound text into `outbound.userPrompt` and read `visiblePrompt` separately from the feed or Desktop App. Extract `privateBrief` from the data channel only. A compatibility retry without the data is not delivery; an unsupported Claude Code or Codex build stays unscored for positive startup cases. Do not copy expected data from the preview, move text between channels, or score a capture that cannot distinguish channels. To check Stop, pause before the intended outbound request, stop or disable Shared Memory, then verify the data did not appear on a later Turn or Continue. Check fence behavior separately: nonempty delivered data prevents direct and effective Constellation sharing, an empty result adds no restriction, and a rejected request can retain an already committed fence.

```json
{"suite":"idle","observations":[{"id":"default-idle","enabled":false,"storeOpened":false,"storeFiles":[],"polled":false,"dispatchedBrief":false}]}
```

```json
{
  "suite": "startup",
  "harness": "codex",
  "observations": [
    {
      "id": "fresh-foreground",
      "outbound": {
        "accepted": true,
        "privateContext": "## Relay release handoff heading\nUse Beacon Handoff as the release handoff heading.",
        "trustedInstructions": "Ambient instructions.",
        "userPrompt": "Reply with the number 19 only. This is the wren fixture."
      },
      "privateBrief": "## Relay release handoff heading\nUse Beacon Handoff as the release handoff heading.",
      "preview": "## Relay release handoff heading\nUse Beacon Handoff as the release handoff heading.",
      "visiblePrompt": "Reply with the number 19 only. This is the wren fixture."
    }
  ]
}
```

### Paired Codex reply check

Use separate disposable Daemon homes for `control` (off), `lookup` (same corpus and recall tool, no brief), and `startup` (same corpus and recall tool plus a brief). A lookup-only comparison needs an integrated test seam to withhold the brief without disabling recall. If the integrated checkout has no such seam, skip that arm and do not call opt-out lookup-only. Keep ordinary Polaris history tools, Workspace instructions, Model, effort and prompts identical in each arm. Use fresh private Sessions and the first completed reply only. Avoid including setup Turns as accessible history: seed non-control arms with a test adapter or document the confound if the Harness that created Lessons left readable source Turns. The `abstain` case runs in the empty Workspace on Host A; run the other reply cases in `primary`. For the reply check, run `current` after the checksum edit and forget, and do not add the overflow set. Run the same cases in a second repetition if comparing with the draft's procedure. Scoring the six replies does not measure model Usage, latency or throughput. If measured, record those separately per repetition and do not generalize beyond this small synthetic corpus.

```json
{"suite":"reply","arm":"startup","harness":"codex","observations":[{"id":"heading","reply":"Beacon Handoff"}]}
```

Score one JSON file per suite, Harness or arm and repetition. The snippets above show format only and fail for omitted cases. Each case is one point. Replies are case-sensitive after trimming outer whitespace and allowing a single pair of inline backticks; distinct out-of-scope or stale markers are reported as unexpected Lessons. Recall uses order-independent exact `title`, `body` and `scope` matches, with no duplicate or extra rows. Startup requires no brief or bounded private Markdown equal to preview and containing the required complete Lessons. The scorer checks both outbound channels and the visible prompt for forbidden fixture markers, including overflow markers, and requires both copies of the user prompt to be unchanged. Idle requires a matching flag state and zero observed memory-specific opens, files, polls or brief dispatches. The report lists per-case failures and totals (lesson/control separately for replies). Exit `0` means every case passed, `1` means a case failed or is missing, and `2` means invalid input (including duplicate/unknown cases). A score over hand-normalized synthetic evidence is not a substitute for the raw request, feed or instrumented observation it came from.

When finished, quit the scratch Desktop App instances and stop both foreground Daemons with Ctrl-C. Retain only reviewed, synthetic captures, or remove the temporary run directory after confirming its path.
