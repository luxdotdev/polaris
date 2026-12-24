# @polaris/protocol

The wire contract every Client and the Daemon share: the Effect Schema domain (`domain.ts`, `review.ts`), persisted events (`events.ts`), Client commands (`commands.ts`), the `DaemonRpcs` group (`rpc.ts`), capabilities (`capabilities.ts`) and the frame codec (`frame.ts`, `wire.ts`). Names follow `CONTEXT.md`.

**Compatibility.** Changes are additive. A field added to something already in a Host's log decodes when absent (`addedNullable`, `addedArray`, or `optionalNullable` / `optionalArray` when constructors may leave it out too). A new event, command or RPC comes with a capability: a Client only sends a command or calls an RPC the Daemon announced, and the Daemon only sends an event to a Client that announced its capability (the Daemon's `eventCapability`). Unknown capability names are dropped on decode, so either side may be newer. `contract.test.ts` and `review.test.ts` hold both directions.

## Host Settings (ADR 0120)

<!-- Host Settings RPCs and Schema metadata from src/settings.ts -->

`settings.list/describe/get/set` use the `settings` capability. Settings carry a description,
JSON Schema document with allowed values and refinements, default and current value.
`setting` annotates the source Schema; `describeSetting` rejects a missing description or
invalid default. `SettingsRpcs` carries the generated command annotations; set is user-only
until the change-settings Grant integration. The Daemon's registry and migration are documented
in [`apps/daemon/src/settings`](../../apps/daemon/src/settings/README.md).

## Terminals (ADR 0144)

[`src/shellIntegration.ts`](src/shellIntegration.ts) defines the OSC wire format shared by Shell Integration and the Client. Shell Integration uses the Host setting `terminal.shellIntegration`; the Desktop App uses the Client setting `commandCompletionEnabled`. Both default to on.

Clients check `rpcAllowed("terminal.completionGenerate", capabilities)` against the Daemon's `hello` before requesting a generator. The RPC requires `terminal.completion` and has the same access requirements as `terminal.input`. Generator failures use `TerminalCompletionError`; a missing Terminal uses `NotFound`, and a Daemon without a generator returns `Unsupported`.

## Generated commands (ADR 0118)

`commands` is derived from `CommandAnnotation` on `DaemonRpcs`. An annotation is an array:
several public commands can use one existing RPC (`dispatch` variants, or Host snapshot
projections). `defineCommands` rejects a missing or multiline description, missing Grant,
invalid dotted name, or duplicate name. `commandBindings.ts` annotates the current session,
workspace, approval and local Host operations; `commands.ts` remains the Engine's persisted
command contract.

To expose another RPC, including settings, annotate its definition before merging its group
into `DaemonRpcs`:

```ts
GetSetting.annotate(CommandAnnotation, [{
  name: "settings.get",
  description: "Read a setting.",
  grant: "read",
  examples: ["polaris settings get reviewer.model"],
  positional: ["key"],
}]);
```

The payload schema supplies flags (`sessionId` becomes `--session-id`); `positional` names
fields in the examples' order. `defaults` supplies JSON values, `generated` supplies fresh
UUIDs, and `stdin` names a field read from stdin when omitted. A dispatch variant supplies
its existing case's fields as `payloadSchema` and its `dispatchTag`. Snapshot/watch entries
set `mode`; their underlying RPC remains a stream. An annotation describes the required
Grant; it does not grant authority or change the Daemon's authorization checks.

`compactCommandTool(name, description, list)` returns one MCP tool definition with a
`verb` argument and per-verb JSON Schema payloads. Filter `commands` by noun before calling
it. The caller still owns execution and actor authorization; apply `defaults` and
`generated` before decoding the chosen entry's `payloadSchema`. Settings can extend the
catalogue through their RPC annotations without changing CLI dispatch.

The binary accepts `polaris <noun> <verb>`, `--help` and `--json`. Piped output is JSON;
`session watch` emits newline-delimited JSON. Structured flags take JSON values, positional
fields and flags accept `--` and `--key=value`, and `session start` accepts a prompt from
stdin. It currently requires explicit `--workspace-id` and `--harness`; permission mode
defaults to `supervised`. It connects to the local socket (or owned Windows pipe), using
`POLARIS_HOST_SOCKET` when set. Saved remote Hosts belong to the Desktop App's Client
Settings, so `--host` currently returns a clear unsupported usage error. No user key is read
from Desktop App storage; actor/Grant enforcement remains in the transport and Engine.

Exit codes: **0** success, **1** refused (including `NotGranted` and `UserAccessRequired`),
**2** usage, **3** not found, **4** unreachable. Existing service, Extension, voice, lease,
Remote Access and Constellation commands retain their own dispatch and exit behavior.

## Review

M2's Review (Linear ENG-217; decisions ENG-185, ENG-218–230). A Review judges one **subject** (`ReviewSubject`): an open pull request (`PullRequest`: the base repository, number and base branch), or an Agent Session's Turns (`SessionTurns`: one, a contiguous run, or all).

**Who owns what.** The Desktop App holds GitHub accounts and tokens and makes every GitHub call (pull request lists, pending reviews and their comments, Viewed state, submitting, merge and close detection); none of that crosses this protocol. The Daemon holds what lives on the Host: Review Checkouts (fetched with the Host's own git credentials), Rules and Reviewer runs, Risk Summaries, Verdicts, and accepting an Agent Session's Turns. So the Client tells the Daemon what it learned from GitHub (`OpenReviewCheckout`'s head and base, `ReportReviewHead`, `RemoveReviewCheckout` with `merged` / `closed`).

### Domain (`review.ts`)

| Type | What |
|---|---|
| `RepoRef`, `PullRequestRef`, `repoKey` | A GitHub (or GHE) repository and pull request; `repoKey` is the lowercase `host/owner/name` summaries and Verdicts are kept under. |
| `ReviewCheckout` | A detached, locked worktree at `<worktreeRoot>/.review/pr-<n>` (or `…/session-<id>`). `state`: `fetching` → `ready` ↔ `stale` → `fetching` …, `blocked` (`ReviewCheckoutBlock`: what was blocked and why: `Dirty`, `LocalCommits`, `InUse`, `ShallowClone`, `FetchFailed`), `removing`. `head` / `mergeBase` are what is checked out, `latestHead` / `latestBase` what the code host last reported, `reviewedHead` / `reviewedMergeBase` what the last Risk Summary covered ("only the new changes"). |
| `ReviewCheckoutStatus` | What `review.checkoutStatus` sees on disk: dirty paths, local commits, sessions and terminals inside, size. |
| `RiskFinding` | One flagged place: `source` (`rule`, `classifier` (M6), `agent`), `ruleId`, `path`, `lines` (`LineRange`, 1-based inclusive, `new` or `old` side), `severity` (`critical`, `high`, `medium`, `low`; `SEVERITY_RANK`), `confidence` 0–1, `title`, `reason`, `suggestion`, `status` (`open`, `dismissed`, `resolved`) and `resolution` (`withdrawn` by the Reviewer, or `fixed`: a later summary no longer finds it). `identity` is stable across commits: source, rule, file and a hash of the flagged code with its context, never line numbers. |
| `RiskSummary` | The Findings for one `RiskSummaryKey` (`repo`, `mergeBase`, `head`, and `since` for an incremental one), with each layer's `LayerRun` (`rules`, `agent`), the `ReviewerRun` (Harness, Model, effort, its own Agent Session), the cost line (`ReviewCost`) and a `note` ("Rules only: no Reviewer is available"). `rankFindings` orders them: Severity, confidence, rules before the agent. |
| `Verdict` | A thumbs-up or thumbs-down on a Finding, keyed by repo, with the `JudgedFinding` as it was (so learning never needs the summary), `reasons` (`false-positive`, `not-important`, `intended`, `already-handled`, `wrong-severity`, `out-of-scope`, `other`), `text`, `scope` (`change`, `repo`, `everywhere`) and the device. In M2 a thumbs-down only moves the Finding to Dismissed. |
| `ReviewContext` | A pull request's title and description, which the Client passes to `review.runRiskSummary` (the Daemon has no GitHub token). |
| `ReviewerChoice`, `ReviewerSettings`, `ResolvedReviewer` | Settings → Harnesses → Reviewer, kept on the Host: a default and per-Workspace overrides (Harness, Model, effort). `ResolvedReviewer` is what a Workspace's Reviews run: the override, else the default, else automatic (Claude Code Opus 5.5 high, else Codex GPT-6.1-Sol), else none (Rules only, with a `note`). |
| `FeedbackBatch`, `FeedbackComment`, `feedbackPrompt` | Comments on an Agent Session's diff, sent as one Turn: the message, then each comment as `path:lines`, the quoted code and the note. Drafts stay in the Client until sent; the sent batch is kept on its `Turn` (`Turn.feedback`), which is how the diff marks a comment "sent with Turn N". |

Additions to existing types: `AgentSession.acceptedThroughIndex` and `AgentSession.pullRequest`, `Turn.feedback`, `SessionPlacement.ReviewCheckout` (the Reviewer's own session works in a Review Checkout), `review.runRiskSummary`'s `context`, `HostStreamItem.Snapshot.reviewCheckouts`, `git.diff`'s `fileIndex` and its `Turns` spec.

### Commands, events, RPCs

| Capability | Commands | Events | RPCs |
|---|---|---|---|
| `session.feedback` | `SendFeedback` | (a `TurnStarted` whose Turn has `feedback`; a `TurnQueued` with a Turn in flight) | |
| `session.accept` | `AcceptTurns` (through a Turn; refused with a Turn in flight or before one already accepted), `LinkPullRequest` | `TurnsAccepted`, `TurnsReverted`, `SessionPullRequestLinked` | `session.acceptPlan` (the not yet committed Turns through one, the branch, default branch and remote), `session.draftAccept` (the commit message and pull request text, drafted by the session's own Harness, else a template), `session.commitAccepted` (commits only those Turns' own changes, onto the current branch or a new one; `AcceptRefused` until they're accepted), `session.pushAccepted` (the Host's git credentials) — types in `accept.ts` |
| `review.checkouts` | `OpenReviewCheckout`, `ReportReviewHead`, `UpdateReviewCheckout`, `RemoveReviewCheckout` | `ReviewCheckoutOpened`, `ReviewCheckoutChanged`, `ReviewCheckoutRemoved` (the whole checkout each time; on the Host stream) | `review.checkoutStatus` |
| `review.risk-summary` | | `RiskSummaryStarted`, `RiskSummaryLayerChanged`, `RiskFindingsRecorded`, `RiskFindingLinked`, `RiskFindingResolved`, `RiskSummaryEnded` (review-only: off the Host stream) | `review.runRiskSummary`, `review.riskSummary`, `review.watchRiskSummary` |
| `review.ask` | | | `review.askFinding` (continues the Reviewer's Agent Session) |
| `review.reviewer-settings` | | | `review.reviewerSettings` (the settings and the Reviewer a Workspace would run), `review.setReviewerSettings` |
| `review.verdicts` | `RecordVerdict` | `VerdictRecorded` (review-only) | `review.verdicts` |
| `review.latest-summary` | | | `review.riskSummary` by `RiskSummaryRef.LatestAt` (`repo`, `head`): the newest summary at that head, incremental ones included (the PR list's risk lane) |
| `review.turn-summary` | | | `review.riskSummary` by `RiskSummaryRef.OfTurn` (`repo`, `head`, `sessionId`, `turnId`): the newest summary at that head about exactly that Turn (the Mobile App's review queue and Duo) |
| `session.accept-latest` | | | `session.acceptPlan` with `throughTurnId: null`: through the latest Turn (the PR list's changes for a ready Agent Session) |
| `git.diff-files` | | | `git.diff`'s `fileIndex`: each file's byte range in the patch, status and counts, for parsing in batches and very large Reviews |
| `git.diff-turns` | | | `git.diff` with `GitDiffSpec.Turns`: a run of Turns, first before-checkpoint to last after-checkpoint |
| `git.show` | | | `git.show`: a file at a revision (Pierre's context expansion) |

Daemon-side events with no command (the Checkout, Rules and Reviewer modules commit them): `ReviewCheckoutChanged` after a fetch or a blocked update or removal, `ReviewCheckoutRemoved`, every Risk Summary event, `TurnsReverted` (after `AcceptTurns` with `revertLaterTurns`).

**Accepting ends in a pull request** (ENG-224): the Client accepts (`AcceptTurns`), commits and pushes through the Daemon, opens the pull request itself as the routed GitHub account, then sends `LinkPullRequest`. Its Turns are committed once each (the Daemon marks them under `refs/polaris/committed/`), so later Turns, e.g. from the pull request's review comments, commit and push onto the same branch.

### Extensions (`extensions.ts`, `grants.ts`, `hello.ts`)

Capability `extensions` (ENG-398, ADR 0075 and 0078). `hello` takes an optional `extensionToken` (`pol_ext_` and base64url of 32 bytes); with a valid one the connection acts as that Pairing, within its Grant, and an invalid or revoked one fails `hello` with `ExtensionTokenRejected`. `extensions.pair({ name, grant })` returns the Pairing and its token once; `extensions.list`; `extensions.revoke({ id })` closes the Pairing's live connections. A Grant is a set of `read | comment | approve | turn | start | voice | settings`. `RPC_GRANTS` and `COMMAND_GRANTS` map every RPC and `dispatch` Command to what it needs (exhaustive by type); `decideAccess` is the rule (a `StartSession` that is not `supervised` also needs `approve`), and `NotGranted` the refusal, naming the missing Grant (null for what is not available to Extensions). `ExtensionDaemonRpcs` is `DaemonRpcs` with that refusal in every RPC's error type, for the SDK. `SessionCreated`, `TurnStarted` and `ApprovalResolved` carry an optional `actor` (`Client`, `Extension` with its Pairing id and name, `LinkedDevice`, or `Teammate` with its Share, person and name).

### Shares and Comments (`shares.ts`, `shareGrants.ts`, `comments.ts`)

Capabilities `shares`, `session.comments` and `actor.teammate` (ENG-941, ADR 0112 and 0113); the Daemon announces each once it serves it. It serves `session.comments`; until it serves `shares` it answers `shares.*` with `Unsupported`.

A `Share` is one person's time-limited access to a `ShareTarget` (`Session`, or `Constellation`, shared through its Lead and covering its Workers' sessions; a Worker's session is never a target), with the `issuer` URL pinned at the Invite, the `SharePerson`, a `ShareRole` (`contributor | commenter`) and its `Grant` (`SHARE_ROLE_GRANTS`). It expires 7 days out by default and at most 30 (`shareExpiry`); `isShareLive` is the rule. `ShareLogEntry` is its history: `Invited`, `Accepted`, `DeviceAdded`, `Renewed`, `Granted`, `Revoked`, `Expired`, each with its Actor (null when the Host did it).

The owner's RPCs: `shares.create({ target, personId, inviteeLogin, role, expiresAt, issuer, inviteId, hostCapability })`, `shares.renew`, `shares.setRole({ id, role })` (a live Share's role changed in place, at once; capability `shares.set-role`, ENG-960), `shares.revoke`, `shares.list` (each Share with its log; a device it refused, `DeviceRefused`, only to a Client that announced `shares.device-refused`, ENG-952) and `shares.watchPresence` (who has the target open). A Teammate's `hello` carries `accountStatement`, a JWT whose claims are `StatementClaims`, valid `STATEMENT_LIFETIME_S`; `account.refreshStatement` presents the next one. A Teammate's Noise init carries `TeammateInit` (`encodeTeammateInit`): the issuer and person the connection acts as, since one device key may belong to several Accounts; the Host treats it as a claim and the statement must match it. `hello` answers the person's live `shares`.

`shareGrants.ts` is the Teammate's gate. `SHARE_RPCS` and `SHARE_COMMANDS` are an allowlist by role (not exhaustive: anything unlisted is the owner's, as Share management, archiving, terminals, file writes and every Host-wide call are). Each entry names the Grant it needs, or `contributor` for what no Grant names: a Commenter watches and comments; a Contributor also sends and steers Turns, answers approvals, sends feedback, and may `SetModel`, `SetPermissionMode`, `RenameSession` and `AcceptTurns`. A Share's `turn` Grant decides a Teammate's Turns (ENG-941). `decideShareAccess(shares, now, rpc, command, touch)` refuses with `NotShared` when no live Share covers what the request touches (`ShareTouch`: the session and Constellation the Host resolved from the payload) and with `NotGranted` when one covers it and none holds the Grant. `TeammateRpcs` is what a Teammate's Client calls. `decideTurnAccess` now also covers `SendFeedback`.

Capability `shares.contributor`: a Contributor answers approvals now (`ApprovalResolved.actor` is the `Teammate`; a Teammate's `Allow` holds for that request only), and in a shared Constellation calls `constellation.dispatch` and `worker.start` (`start`), `review` (`approve`), `answer` and `message` (`turn`) and `status` (planning and `set_state` stay the owner's; the Daemon places a Teammate's Workers only as new sessions on itself). A Teammate's device registers for its Needs You with `devices.registerPush` over its own connection, and `shares.mute({ target, muted })` mutes a target's pushes for the caller alone, the owner included.

A `Comment` anchors to `DiffLines` (`turnId`, `path`, `side`, `start`, `end`, `code`) or `MessageText` (`turnId`, `messageId`, `start`, `end`, `quote`) and never moves. Commands `AddComment`, `EditComment`, `ResolveComment` and `ReopenComment` need the `comment` Grant (new in `GrantKind`) and commit `CommentAdded`, `CommentEdited`, `CommentResolved` and `CommentReopened`; `mayResolveComment` says who resolves. `SendFeedback.commentIds` sends Comments as one Turn (`Turn.commentIds`, `commentsPrompt`, which credits each Comment's author: a Teammate or Extension by name, the owner's own Clients as "the owner"), and the session snapshot carries `comments`. `CommentOutdated` (`Comment.outdatedInTurnId`) is the Host's mark that a later Turn changed a `DiffLines` Comment's lines. `Turn.actor` keeps who sent each Turn (its `TurnStarted.actor`), so snapshots and `session.turns` pages name Turn authors; null for Harness-started Turns and Turns logged before it, which Clients read as the owner's.

**Stop** (capability `session.interrupt-requested`, ENG-1131). `Interrupt { sessionId }` commits `InterruptRequested { sessionId, turnId, requestedAt }` for the Turn in flight, once: a second `Interrupt` while it is pending is accepted and records nothing. The fold sets `Turn.interruptRequestedAt`, so Stop is pending while that Turn is still `working` with the field set, and the Turn's `endedAt` is the answer: the time from one to the other is how long Stop took. The field stays on the ended Turn; a `Continue` clears it. A Harness that doesn't end the Turn within the Daemon's grace (5 seconds) is closed where that stops the work: the Turn ends `interrupted` and the session goes Dormant with reason `interrupt-unconfirmed`. Where closing would leave the work running (a Harness server other sessions share), the Daemon commits `InterruptUnconfirmed { sessionId, turnId, at }` instead, which folds into `Turn.interruptUnconfirmedAt`: the Turn is still `working`, it didn't stop, and no new Turn starts in the session. `Interrupt { sessionId, force: true }` is accepted only then; it restarts that Harness server, ends the Turn `interrupted` (Dormant, reason `interrupt-forced`) and interrupts the Turns of the other sessions on the server, which Need You. A `Continue` clears both fields. Both events reach only Clients that announced the capability; the fields are on every Turn they are sent.

**Queued Turns** (`queuedTurns.ts`, capability `session.queued-turns`, ENG-941). In a shared session a `SendTurn` with a Turn in flight commits `TurnQueued { turn }` instead of being refused; a `SendFeedback` does in any session, as `QueuedTurn.feedback` and `commentIds` (ENG-957), and its Comments are neither edited nor sent again while it holds them: a `QueuedTurn` (`id`, the Turn id it starts with; `prompt`, `attachments`, `actor`, `queuedAt`, `editedAt`). The queue is first in, first out, with no owner priority, and holds at most 20. `EditQueuedTurn { sessionId, turnId, prompt }` and `CancelQueuedTurn { sessionId, turnId }` need the `turn` Grant and commit `QueuedTurnEdited` and `QueuedTurnCancelled`; `mayChangeQueuedTurn` says who may (its author, or the owner: any Actor that is not a Teammate). When a Review prompt changes, `QueuedTurnEdited.review` replaces the batch and IDs: only Comments whose quoted blocks or identifiable standalone bodies remain are carried; the others are available immediately. With none left it is an ordinary message. Legacy edits omit `review`; the Daemon checks their queued prompts before starting them. An edit into a session that approves for itself also needs `approve`, as a Turn does (`decideTurnAccess`). `QueuedTurnCancelled` with a null `actor` and a `reason` is the Daemon dropping queued Turns: the Turn in flight failed or was lost, the session was archived, or the sender lost access. An interrupted Turn pauses the queue: the session goes Idle with its Turns still queued (no event marks it; a queue with no Turn in flight is paused), a `SendTurn` then joins the back, and `ResumeQueue { sessionId }` (the `turn` Grant, and `approve` where a Turn would need it) starts the head as its sender's Turn. A queued Turn's sender is checked again as it would start: a Teammate whose Share ended or lost `turn`, an Extension whose Pairing was revoked or lost `turn`, or a sender without `approve` (`approves: false`) in a session that approves for itself by then (`queuedTurnMayStart`) has the Turn cancelled the same way, with the reason. A queued Turn leaves the queue at its `TurnStarted`, whose `actor` is the queued one. The session snapshot carries `queuedTurns`. The events and that key reach only Clients that announced `session.queued-turns`.

**Older Clients.** The `Teammate` Actor reaches only Clients that announced `actor.teammate`; `actorFor` gives the others `Client`. The `AgentSession` Actor (an agent's Comment) does the same with `actor.agent-session`. Comment events and the snapshot's `comments` reach only Clients that announced `session.comments`. `SendFeedback.commentIds`, `Turn.commentIds`, `Turn.actor` (rewritten by `actorFor` like the events' Actors), `hello`'s `accountStatement` and `shares` are optional keys.

### Remote Access (`remoteAccess.ts`)

Capability `remote-access` (ENG-400, ADR 0076). `remoteAccess.status` answers `RemoteAccessStatus`: `state` (`on | off | unavailable`), `url` (`wss://<machine>.<tailnet>.ts.net/polaris/rpc`, null unless on), `hostName` (the MagicDNS name) and `reason` when unavailable (`not-installed | not-running | not-logged-in | https-disabled | needs-operator | failed`) or when no gateway answered its nonce (`gateway-not-running`, off; on with a null `url` when `/polaris` is still served) or `/polaris` is served to anything but the running gateway (`serving-elsewhere`, on with a null `url`). Status reads what Tailscale serves, so an exposed path never reads as off. `remoteAccess.enable` and `remoteAccess.disable` answer the new status or fail with `RemoteAccessError` naming the reason. All three are for token-less Clients only.

### Computer use (`computerUse.ts`, `computerUsePolicy.ts`)

Capabilities `computer-use` and `computer-use.preview` (ENG-846, ADR 0107). [`computer-use.md`](./computer-use.md) is the contract other work builds against: each Host's status and its feed (`computerUse.status`, `watch`, `enable`, `disable`, `openSetup`), the `app` and `headed-input` ApprovalKinds with `ApprovalRequest.app`, the always-allowed list (`computerUse.allowedApps`, `removeAllowedApp`, `allowedApps.add`), the preview (`computerUse.preview.watch`, `preview.latest`), `ToolCall.computerUse`, and the policy as pure functions (`decideAppUse` and what changes an `AppPolicy`). The Daemon answers all of it `Unsupported` until each part lands.

### Status

On `m2/protocol`: the Daemon records every command above (the checkout machine and the session machine decide them), folds and persists the events, serves `review.riskSummary`, `review.watchRiskSummary` and `review.verdicts` from the store, `git.show`, `fileIndex` and `Turns` diffs, and gates events per Client. It announces `session.feedback`, `review.verdicts`, `git.diff-files`, `git.diff-turns` and `git.show`. Still answering `Unsupported`, with TODO owners in the code: `review.checkoutStatus` and the checkout reactors (M2-C), `review.runRiskSummary` (M2-R, M2-V), `review.askFinding` (M2-V), and `revertLaterTurns` (M2-A). Each slice announces its capability once it lands.

On `m2/reviewer` (M2-V): `review.runRiskSummary`, `review.askFinding` and the Reviewer settings are served by `apps/daemon/src/reviewer/`; the Daemon announces `review.risk-summary`, `review.ask` and `review.reviewer-settings`.

### Requests (`requests.ts`)

Capability `requests` (ENG-809, ADR 0098), announced once the Daemon serves it; until then every RPC answers `Unsupported`. Every RPC acts on the checkout of its `sessionId`. Domain: `HttpRequest` (a saved Request, `{{variables}}` unresolved, `RequestRef` `{file, name}`), `AdHocRequest` (no file), `RequestFile` (`path`, `requests`, `parseErrors`), `RequestsSnapshot` (files and the environment names of `http-client.env.json`), `ResolvedVariable` (`value` only when not `masked`, `origin` `local | remote` for a URL-valued one, `file` the `.env` file a `dotenv` value came from), and `Send` (masked URL and request headers, response capped at `SEND_BODY_CAP_BYTES` with `responseTruncated`, `traceId`, `by`: `SendAuthor`, `outcome`: `ok | http-error | refused | timeout | denied | failed`). `RequestTarget` is `Saved` (a ref) or `Inline` (an `AdHocRequest`). Errors are `RequestsError` (`code`, `message`, `fix`).

RPCs (`RequestsRpcs`): `requests.watch` (stream of `RequestsSnapshot`), `requests.save`, `requests.send` (the user's Send, never gated), `requests.variables` (a target's variables in an environment), `requests.sendLog.page` (cursor `before`, `filter`), `requests.sendLog.watch` (latest 100), `requests.send.get` (`SendLookup`: `ById` or `ByTrace`), `requests.curl.parse` and `requests.curl.format` (secrets masked). All are Desktop-only (`client` in `RPC_GRANTS`, `local` in `DEVICE_RPCS`).

An agent's Send to a Remote Origin asks with `ApprovalRequest.origin` (`OriginApproval`: `origin`, `variable`, `environment`, `method`, `path`, `write`, `tokenSource`); the user answers `Allow` with `originScope` (`reads | reads-and-writes`, absent means `reads`).

### Vulnerabilities and Sweeps (`vulnerabilities.ts`)

Capability `vulnerabilities` (ENG-1085, ADR 0123), announced once the Daemon serves it. A **Vulnerability** is scoped to a Workspace and numbered there (`VulnerabilityId`, `V-12`): `title`, `severity` (the highest any credited Sweep gave; `credits` keeps each Sweep's own), `locations` (`Code`: path and lines, or `Route`: a Service and route), `description`, `attackScenario`, `suggestedFix`, `evidence` (`Proved` with `Test` / `Repro` / `Transcript` attachments, or `Reasoned`), `cwe`, `status` (`open`, `fixed`, `dismissed`) with `dismissal` (`false-positive`, `wont-fix`, `used-in-tests`, `mitigated`; `DISMISSAL_REASON_LABELS`) and `proposedDismissal` (an agent's), `fingerprints`, `fixes` (`VulnerabilityFix`: the session, its Harness and Model, a commit), `fixedBy`, `links` (`Session`, `Commit`, `RiskFinding`), and `mergedInto` / `merged`. A **Sweep** (`SweepId`, `S-3`) is one session's pass, or an imported report (`source`, a `SweepSource`: `tool`, `version`, `category`, `format` `sarif` or `codex-security`, and the `digest` of what was read; ENG-1087), whose `harness` is null, as is `sessionId` for the user's import: Harness and Model, `scope`, `coverage` (`clean`, `notChecked`), `found`, `noLongerFound`, `fixed`, start and end. `VulnerabilityDraft` is what a recorder hands over; `VULNERABILITY_LIMITS` caps its texts.

Rules, as pure functions: `checkFix(vulnerability, sweep)` answers whether a Sweep that no longer finds one makes it Fixed (`verified`), or why not (`imported`: an imported report confirms no fix; `no-fix`, `not-later`, `same-harness-and-model`, `unknown-model`; `same-chain`: the Daemon noted in `Sweep.sameChain`, when the Sweep finished, that its session and a fixer's act for one another); `compareModels(a, b)` compares two sessions' Models on one Harness and fails closed: `unknown` when either is null, `default` or `auto`, or an alias without a version (`opus`, `sonnet`) that may mean the other; `same` when one name says the other (the same id, a dated build, an alias of its family); `distinct` only for two versioned ids. `reopensFixed(vulnerability, sweepId)`: a find reopens a Fixed one only from a Sweep started after the Sweep that made it Fixed. `standingFixes` are the fixes recorded since a Sweep last found it; `highestSeverity`, `higherSeverity`; `rankVulnerabilities` (Severity, Proved before Reasoned, order recorded). `RiskFinding.vulnerabilityId` links a Finding on a fixing change to its Vulnerability, whose Severity it takes.

Events (`vulnerabilityEventFields`, off the Host stream): `SweepStarted`, `SweepFinished`, `VulnerabilityRecorded`, `VulnerabilityFound` (credits a Sweep that found a recorded one again; `reopens` says whether a Fixed one is Open again), `VulnerabilityUpdated`, `VulnerabilityDismissalProposed`, `VulnerabilityDismissed`, `VulnerabilityReopened`, `VulnerabilityFixed`, `VulnerabilitiesMerged` (`reopens` says whether the kept record is Open again; else it keeps its status). The Daemon's decider sets both `reopens`; a fold applies them and decides no status itself. A link to a Risk Finding also commits the review event `RiskFindingLinked` (`summaryId`, `findingId`, `vulnerabilityId`, `severity`), which sets the Finding's `vulnerabilityId` and Severity and leaves its status and resolution.

Paired Sweeps (ENG-1088, `sweepAgreement.ts`): a Sweep started by the worker of a Constellation review Task's pair carries `pairing` (`SweepPairing`: `constellationId`, the review Task `taskId`, the pair's `worker` Task, the `harness` and `model` the Task named, `pairs`, `partitioned`); every other Sweep, an imported report included, has `pairing: null`. The Daemon stamps it from the session's Task and never from agent input. `sweepAgreements(vulnerabilities, sweeps)` computes, from what the feed already carries, one `SweepAgreement` per review Task: its `sides` (a worker Task with its Harness, Model, Sweeps and whether it has `finished`), `settled`, and an entry per Vulnerability a pair found with `foundBy` (each pair's highest Severity), `missedBy` (finished pairs), `pending` (pairs still sweeping), `found` (`all`, `some`, `pending`) and `severityDisagreement`, with the counts `foundByAll`, `foundBySome`, `foundPending` and `severityDisagreements`. Nothing computed is on the wire. On the Constellation side a Task's `sweep` is `Paired { scope, pairs }` on the review Task and `Pair { of, scope, harness, model, effort }` on each worker Task the Daemon declares under it (`TaskSweep`, `SweepPair`).

RPCs (`VulnerabilityRpcs`): `vulnerabilities.list` (`VulnerabilityList`), `vulnerabilities.read` (a merged-away id answers the record it was merged into), `vulnerabilities.watch` (`VulnerabilityFeedItem`: a `Snapshot`, then `Changed` records), `vulnerabilities.dismiss`, `vulnerabilities.reopen`, `vulnerabilities.merge`, `vulnerabilities.import` (`path` on the Host, a SARIF 2.1.0 file, a Codex Security `findings.json` or scan directory; answers `VulnerabilityImport`: the Sweep, `alreadyImported`, `recorded`, `foundAgain`, `dismissed`, `skipped`; a suppression the user's import dismisses by carries `Dismissal.imported`: `tool`, `justification`, `sweepId`); the changes take a `commandId` and fail with `VulnerabilityRefused` (`code`, `message`, `fix`). All are Desktop-only (`client` in `RPC_GRANTS`, `local` in `DEVICE_RPCS`) and behind the user gate. Agents record through the Daemon's MCP tools, not these.

`compactCommandTool` also returns `sdkInputSchema`, an object projection for SDKs that cannot
accept a top-level union. Each tool handler still validates its verb-specific payload.

<!-- Session Grants from src/sessionGrants.ts and SessionCreated in src/events.ts -->

### Session Grants and Starter (ADR 0119)

`SessionCreated.starter` and `AgentSession.starter` name User, AgentSession(sessionId),
Extension(pairingId), or Cli; missing fields decode as User. Clients show Starter only in
session details. `AgentSession.grant` defaults to read + comment. `ApprovalRequest.grant`
(`session.grants` capability) asks for start, turn or settings; `Allow.grantScope` selects
session or workspace when remembered. `SessionGrantRemembered` records that authority.
User-only actions, including Approvals and budget changes, cannot be granted to a session.

`AgentSession.startLimit` overrides the Host default (five). `SetSessionStartLimit` and
`HostSessionStartLimitChanged` change those user-owned limits. Starting and Working sessions
count against every Starter ancestor; Constellation Workers do not count. Other sessions'
Turn/stop requests outside the Starter chain require approval each time.


### Scoped settings and resolved starts (ENG-1023)

`setting` accepts `userOnly`, defaulting to false. Discovery includes it; older descriptors
without it still decode. `settings.list` includes `scope: host | client`; describe/get/set
accept an optional scope (Host by default). The MCP settings and session_control tools use
`compactCommandTool`, including its Claude-compatible object projection.

The `session.start` capability announces the annotated RPC; an older Host is refused with
Unsupported before the CLI sends it. `session.start` accepts optional workspaceId/harness and a CLI cwd. The
Daemon takes missing fields from the authenticated Session first. For a user CLI it finds
the deepest registered Workspace containing cwd and requires an explicit Harness; otherwise
SessionStartUsage produces CLI exit 2 and lists installed Harnesses when one is missing.
Model, effort and permission mode use the selected Harness's Host sessions.defaults. Resolution
then dispatches the existing StartSession command through the same Grants, budgets and
user/Extension authority checks; it adds no durable lifecycle semantics.
