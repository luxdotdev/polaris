# The Constellation stream lives on the Lead's Host

Constellations v1 (ENG-243) retains the rule that Daemons only talk to Clients.
The Lead's Host owns `constellation:<id>` and is the only Daemon that decides and
commits its events. A remote worker uses its own Host's Daemon, which validates
its authenticated session binding and local branch state, then persists a
worker command in a durable outbox. The Desktop App relays that entry over its
existing connections to both Hosts. A same-Host Constellation uses the owner
directly and needs no relay.

## Why

The graph's dependencies, Attempt revisions, accepted heads, Gate promotion and
Lead identity need one serialized decision point. Letting each Host write part
of the graph would turn a single-stream decider into a distributed consensus
problem. Making the owner reachable directly from every worker Host would add
Daemon-to-Daemon networking, authentication and discovery to a product whose
Clients already hold those connections.

The worker's local Daemon can verify its branch, uncommitted changes and binding;
the owner can verify graph authority, the latest Attempt and revision. Both
checks are needed. The outbox transports an intent, never an already committed
Constellation event or a caller-supplied role.

## Delivery and recovery

- Persist each outbox entry before acknowledging it locally. Its stable ID is
  retained across Desktop App disconnects and retries. The owner records that
  ID's decision atomically with its graph events, so a lost acknowledgement
  cannot apply it twice. Rejections are decisions too; retrying an ID returns
  the original decision rather than applying it against a later graph.
- The Desktop App relays decisions back so the worker Host can durably retire
  acknowledged entries. Removing an entry before that acknowledgement would
  lose a Claim or question on an app crash. Its result distinguishes locally
  queued work from an owner-committed decision.
- The Desktop App also carries git bundles: the dispatched base outward and
  the claimed branch inward. Applying a Claim does not imply that its branch
  has arrived. Until it does, Review says "branch not yet fetched"; acceptance
  still checks the merged head against the claimed head.
- While the app is disconnected, outboxes remain durable. While the Lead's Host
  is unavailable, nothing decides and the UI shows "waiting for the Lead's Host".
  The worker Host becoming Offline marks Attempts stale; it does not settle them.
- Recovery re-folds the owner's log. Pending notification IDs and in-transit
  messages survive it. A handover atomically changes the Lead and revokes the
  old binding; subsequent relay decisions and digest Turns use the current Lead.
  Workers and outboxes keep their assignment identities.

## Which Host owns a graph (ENG-1806)

- Every Host in a Constellation is one the user added, and the user's authenticated Client is the
  trusted carrier between them. A Host's id is its own statement, made in `hello`; Daemons don't
  authenticate each other. A caller with the user's access on a worker Host is trusted there.
- The Client takes a graph only from the Host it names as its owner, and carries an assignment,
  placement, report or delivery only between the owner and worker it names.
- A worker Host records the owner Host with a Constellation's first assignment. It keeps it across
  restarts and refuses a later assignment, placement or base that names another.

## Considered options

- **Each worker Host commits graph events.** Rejected: concurrent decisions
  need coordination across Hosts and can race Gate fan-in, reviews and handover.
- **Worker Daemons connect directly to the owner.** Rejected: adds a second
  network topology and credential/routing surface alongside the Client's.
- **Keep remote intents only in the Desktop App.** Rejected: closing the app
  could lose a worker's result after its tool call was acknowledged.
- **Give Hosts keys and sign each graph.** Not taken: it adds a second identity to manage, between
  Hosts one user added and already reaches through an authenticated Client.

## Consequences

A remote worker can queue a Claim without the Desktop App, but cannot make the
graph advance until the relay returns. Cross-Host progress depends on the app
and the Lead's Host; local progress does not. The stream stays compatible with
the store's commit receipts, sequence and resumable feeds (ADR 0002).

The protocol is `packages/protocol/src/constellation/`: outbox entries accept
only worker commands, and verified receipts point to Host/session/Turn/item.
The owner must resolve those recorded items; a textual remote receipt remains
reported evidence until a Daemon-recorded reference can be verified.

**Worker Claim receipts (ENG-1298).** For every Verified receipt, the worker's
Host resolves the recorded command in the Attempt's own Agent Session and checks
that its canonical recorded working directory is the worktree or one of its
subdirectories. The full reference carries no authority of its own. The Lead's
separate Accept receipts are not bound to the worker's Agent Session, but they are bound to the
code they ran on, as below.

A command lookup stops at the latest matching run that may have been in that
worktree, whatever became of it: one that failed is refused as failed, and one that
timed out, was stopped, is still running, has no verifiable exit code or can't be
placed is refused as unknown. An older pass never stands in for it. Only a run that
surely stayed elsewhere, or a call that was refused and so never ran, is passed over;
Claude Code says the same of a refused call as of a stopped one, so there both count.
A run whose end was never recorded, as when the Daemon stops, isn't in the log and
can't count. An item id still selects that exact run. A native fx `shell interact` completion names a
shell process and an output replay in that fx session. A launch or unfinished
wait can complete the tool call without completing the process; the Daemon now
records that distinction separately from the exit code. An older fx terminal
item without the marker or an exit code is ambiguous, so it cannot verify an
older pass. Rerunning the check records the distinction.

To keep an ancestor swap from substituting the replay file, the reader checks the open
file descriptor against the expected path on macOS and Linux, rejecting a mismatch
before reading. Every read is bounded and checks the content hash and both stream
byte counts, which also bind the bytes on platforms without a descriptor-path check.

**Which code a check ran on (ENG-1806).** A Verified receipt means that the check passed on the
code being claimed or accepted. The evidence is the git tree of the working tree, read as the
command starts and again as it passes (`engine/commandCode.ts`) and kept on the recorded command
as `CommandExecution.ranOn`. It is compared with the tree of the claimed head, or of the merged
head for a Lead's check. HEAD and a dirty flag would not do: a worker normally tests, then
commits, and a dirty flag can't tell that commit from another edit.

| What happened around the pass | The receipt |
|---|---|
| Committed after it, message amended, rebased or merged to the same tree | Verified |
| Files edited, amended or rebased to another tree after it | reported, "on earlier code" |
| Files changed while it ran | reported, "while its files changed" |
| A Lead's check in the Attempt's worktree or the merge target, on the claimed or merged tree | Verified |
| A check in any other directory | reported, with the directory |
| No tree was read | reported, "on code Polaris did not record" |

- A pass on other code is kept and shown, never refused: refusing would push workers into
  rerunning every suite after each small edit. The receipt becomes Reported with `ran`, which an
  older Client reads as an ordinary report. Only the deciding Host writes `ran` and `code`; what a
  caller sends in them is dropped.
- Untracked files that git doesn't ignore are part of the tree. A scratch file left there during
  the check and removed before the commit makes it another tree. Ignored files are not compared.
- Only commands of an Attempt's Turn or of a Constellation's Lead are read, inside a checkout of
  that Constellation, and not ones that only read (`harness/readOnlyCommand.ts`). Claude Code's
  own snapshots are used where its hooks take them (ADR 0117). Elsewhere the Daemon takes one as it
  hears of the command, without holding it, so an edit in the first moments of a command can
  come before that snapshot. One not finished when the command ends doesn't count.
- A completion waits at most 400 ms for its tree. A later tree completes the item again.
- Where a run was is kept apart from the tree it passed on: `CommandExecution.ranIn` is the checkout
  the command stayed in, or the directory it left them for, worked out as it starts and recorded
  however it ends. `ranOn` says what a pass is worth; `ranIn` says whose worktree a failure counts
  in. It is absent when that isn't known. A run recorded before `ranIn` that started elsewhere counts
  as elsewhere only when its text never changes directory; otherwise it is unknown, and the check
  has to be rerun.
- The directory a command starts in is what its Harness says as it starts, resolved then and kept
  (`engine/commandPlaces.ts`); nothing is resolved when it ends. A link re-pointed meanwhile
  changes nothing.
  - A row that comes before its call's input says nothing yet: the first update that brings the
    input decides, while the command runs. Input that comes only with the end decides nothing, and
    a directory that couldn't be resolved when it was said isn't resolved later.
  - An end that names the same directory, as it was sent or as it resolved, keeps it. The name may
    be tidied (`./sub` as `sub`), but one with a `..` of its own isn't compared as text, since `..`
    after a link leads elsewhere. An end that names another, or that no start was seen for, leaves it unknown. A command whose directory
    isn't known is never Verified, unless its text first changes to a full path. The refusal says
    so, and gives the `cd <worktree> && …` to rerun it with.
  - A background run keeps the directory of its launch. The call that collects it names only the
    command and directory, so launches of one command that resolved differently leave it unknown.
  - Claude Code's shell keeps a `cd` from one call to the next while it stays in the project or an
    additional directory; a subagent starts where the main shell is and keeps none of its own.
    Its PreToolUse hook names the shell's directory before each call runs, and the driver resolves
    it there (`harness/claude/commandStarts.ts`). A call whose hook didn't come is unknown,
    unless it first changes to a full path: Claude Code drops that `cd` from the row, so the row
    carries the command as it was streamed (`sentCommand`) from its start. In the
    live check the hook was right after a `cd` that worked, failed or was reset, for calls sent
    together, for a subagent held at an approval while the main shell moved, and for one in its
    own worktree.
  - Elsewhere each call starts in the session's directory unless its input names another. What
    says where a call starts, and whether a `cd` in the call before moves it (2026-12-25):

    | Harness | Where a call starts | Checked against | A `cd` carries to the next call |
    |---|---|---|---|
    | Claude Code 2.1.355 | its PreToolUse hook's `cwd` | live calls, a fixture | yes, so the hook decides |
    | fx 0.0.19 | `cwd` | fixtures, live calls | no: live |
    | Antigravity CLI 1.6.3 | none offered; `Cwd` read if sent | fixtures, live call | no: live, 1.6.4 |
    | Cursor CLI 2026.12.01 | never reported, so unknown | live calls, its ACP source | not needed: unknown |
    | OpenCode 2.4.3 | `workdir` | fixtures, its source | no: live |
    | Codex | the item's `cwd` | fixtures | no: live, 0.177.1 |
    | Muse Code 1.5.5 | `workdir` | its tool's description only | no: its tool's description only |
    | Copilot CLI | the common spellings | not checked: not installed | not checked |
- From there, where it ran is what the command says: its starting directory and each `cd` or `pushd`
  to a plain path. `engine/commandDirectories.ts` follows the shell's own directory, and a subshell
  gives it back at its closing bracket. It answers with every directory a check can have run in,
  or that it doesn't know: a lost place costs a rerun, a wrong one a false Verified.
  - Followed: subshells, nested, piped or in the background; `cd` with `-L`, `-P`, `-e` and `--`;
    an absolute `cd` in a branch, loop or `{ … }`, which leaves the directory after it unsure.
  - Unknown: `popd`; a `cd` in a pipeline or in the background; a relative `cd` in a branch, loop
    or `{ … }`, after `||`, or after a `cd` that may not have run; `..` after `cd -P`; a `cd` to a
    variable, substitution or glob, or inside text another command may run (`sh -c 'cd …'`); a
    function, `case` or here-document beside a `cd`; brackets or quotes that don't pair up;
    `env -C`, `--chdir` or `-S`; more than 32 changes of directory; a `cd` to what isn't a directory.
  - Known limits, where a check counts as run where the text says: a tool's own directory option
    (`git -C`, `bun --cwd`, `make -C`), a script the text sources or evaluates (`. ./env.sh`), a
    `CDPATH` or shell option from outside the text, and `..` from a start reached by a symlink.
  - A Lead whose Attempts all run on other Hosts has no checkout here to compare with, so a check
    outside the integration checkout is one in another directory, not one nobody recorded. A check
    that started elsewhere and went on into a checkout is unknown.
- A Claim recorded before this has receipts without `code`. They still read, and an Attempt
  already accepted keeps its evidence. An Accept of such a Claim records them as reported.

**fx Worker profile MCP (ENG-1303).** Polaris opts Workers into fx's profile MCP servers
with `profileMcpServers`; fx owns the connections and sign-ins. In `auto`, fx's own permission
rules and safety reviewer decide profile MCP calls without a second Polaris approval. In
`supervised` (fx `ask`), fx sends unresolved calls through Polaris's approval path.
`full-access` intentionally runs without permission prompts.

The formal model is `packages/spec/constellations.qnt`: `commit`, `enqueue`,
`relay`, `handover`, `onlyOwnerCommits`, `outboxAppliedExactlyOnce` and
`noOldLeadDelivery`. It abstracts bundle bytes and binding cryptography; real
integration tests must verify local git checks, durable outbox storage and relay.
