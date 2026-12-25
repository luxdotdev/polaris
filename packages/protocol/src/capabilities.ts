import { Schema, SchemaTransformation } from "effect";
import { PREDICTION_CAPABILITIES } from "./prediction.ts";
import { HARNESS_CATALOGUE } from "./harnesses.ts";
import type { PermissionMode } from "./domain.ts";

/** Bumped only for changes capability negotiation can't absorb. */
export const PROTOCOL_VERSION = 1;

/**
 * Features negotiated in `hello`. A Client hides what a Daemon lacks, so an
 * older Daemon keeps working until the Desktop App upgrades it.
 */
export const Capability = Schema.Literals([
  "session.grants",
  "session.start",
  "settings",
  /** Experimental memory RPCs; advertised only by a Daemon that implements them. */
  "shared-memory",
  /** Product Telemetry RPCs (`telemetry.*`, ADR 0142); advertised only when implemented. */
  "product-telemetry",
  /**
   * Schedules (ADR 0145): `schedules.*`, the `Schedule*` events and the `Schedule` Starter.
   * A Daemon advertises it once it fires them; a Client announces it to be sent the events.
   */
  "schedules",
  "constellation",
  "constellation.defaults",
  /** `constellation.logbook.*` and the `LogbookNoted` event: a Task's Logbook (ADR 0119). */
  "constellation.logbook",
  /** `navigator` as a `LogbookAuthor`; a Client without it reads those entries as the Lead's. */
  "constellation.logbook-navigator",
  /** A Navigator above the Lead: its settings, events and Watch Turn trigger (ADR 0124). */
  "constellation.navigator",
  /** Operator messages can target the Navigator (ENG-1276). */
  "constellation.navigator-messages",
  "constellation.prose-checks",
  /** Loops (ADR 0122): the `Loop*` events, `constellation.loop` and Loop notifications. */
  "constellation.loops",
  /** The `LoopTightened` event: a started Loop's count condition became stricter (ENG-1255). */
  "constellation.loop-tighten",
  /** The `LeadTargetChanged` event: a Lead retargets its lead branch or checkout (ADR 0099). */
  "constellation.retarget",
  /** `OperatorMessageHeld` and `OperatorMessageRouted`: a message held for a Task's next Attempt. */
  "constellation.held-messages",
  /** `extensions.pair`, `extensions.list`, `extensions.revoke`, and `extensionToken` in `hello`. */
  "extensions",
  "host.resources",
  /** `host.stats.watch`: the Host's CPU, load, memory and disk, sampled while watched (ENG-565). */
  "host.stats",
  /** Data Sources, schema reads, Queries and the Query Log (ADR 0091). */
  "data",
  /** Agent execute and user grid commits (ENG-645). */
  "data.writes",
  /**
   * A revoke withdraws the Data Source Approvals waiting on what it revoked, and an Allow folded
   * after it allows nothing (V-380): a Client answers covered requests for the user only with it.
   */
  "data.revoke-withdraws",
  "data.schemaDiff",
  /** `turns` on `data.schemaDiff`: one diff across a Turn group (ENG-672). */
  "data.schemaDiff.turns",
  /** Checkout Traces watch, trace details and Span logs (ADR 0094). */
  "traces",
  /** Workspace Traces settings and exporter detection; advertised only when implemented. */
  "traces.settings",
  /** CPU Profiles watch, details and owned-process restart; advertised only when implemented. */
  "traces.profiles",
  "traces.profiles.attach",
  /** `requests.*`: Requests, Sends and the Send Log (ADR 0098); advertised only when implemented. */
  "requests",
  /** `exposure.*`: Services, their routes and live probes (ENG-1091); advertised only when implemented. */
  "exposure",
  /** `vulnerabilities.*`: a Workspace's Vulnerabilities and Sweeps (ADR 0123); when implemented. */
  "vulnerabilities",
  /**
   * Vulnerability books (ADR 0146): `vulnerabilities.books`, `checkout` on list, read and watch,
   * `book` on dismiss and reopen. Advertised only when the Daemon serves them.
   */
  "vulnerabilities.books",
  /** `developerMode.*`: the Developer Mode setting, leases and watch (ADR 0095); when implemented. */
  "developer-mode",
  "developer-mode.inspection",
  /** `traces.ingestSelf`: Clients' Self-Trace batches (ADR 0095); advertised only when implemented. */
  "traces.self",
  /** `data.source.saveFile` and `sqlite` Data Sources; advertised only when implemented. */
  "data.sqlite",
  /** Explicit Turn/Trace route comparison; advertised only when implemented. */
  "traces.compare",
  /** `traces.installSkill`: the polaris-tracing skill bundled with the Daemon (ENG-694). */
  "traces.skill",
  /** `host.restartPreview` and `host.prepareRestart`: Restart daemon's confirm and clean stop (ADR 0087). */
  "host.restart",
  /** `host.diagnostics.export`: Settings → Hosts' Export diagnostics (ENG-1133). */
  "host.diagnostics",
  /** `remoteAccess.status`, `remoteAccess.enable` and `remoteAccess.disable` (Tailscale, ADR 0076). */
  "remote-access",
  /** `relayRoute.*` and `devices.*`: the Relay route and Linked Devices (ADR 0080, 0082). */
  "linked-devices",
  /** `devices.watch`, and `connectedSince` on each Linked Device: which have a session now (ENG-629). */
  "linked-devices.presence",
  /** `userAccess.*`: the Host enrols several Desktop Apps and gates user-only requests (ADR 0114). */
  "user-access.enrolment",
  /** `relayRoute.setUrl`: store the relay, or go back to Polaris Cloud's, without turning it on (ENG-948). */
  "linked-devices.relay-url",
  /**
   * A Linked Device may send `ForkSession` (ENG-546). Released Daemons with `session.fork` but not
   * this refuse it, so a phone offers a fork only with both.
   */
  "linked-devices.fork",
  /** A Linked Device may send `StopSubagent` (ENG-1427); as above, beside `session.stop-subagent`. */
  "linked-devices.stop-subagent",
  /** A Client announces it when it decodes the `LinkedDevice` Actor; others read it as `Client`. */
  "actor.linked-device",
  /**
   * Web App access (ADR 0148): `webAppAccess.*`, `kind` and `expiresAt` on a Linked Device, and
   * a browser admitted on its Account's statement. Advertised only when the Daemon serves them.
   */
  "web-app-access",
  /** A Client announces it when it decodes the `Teammate` Actor; others read it as `Client`. */
  "actor.teammate",
  /**
   * Shares (ADR 0112): `shares.*`, `account.refreshStatement`, and `accountStatement` and
   * `shares` in `hello`. Advertised only when the Daemon serves them.
   */
  "shares",
  /**
   * Contributors (ENG-941): a Teammate answers approvals and acts through a shared Constellation's
   * Lead, registers its devices for Needs You (`devices.registerPush`), and `shares.mute`.
   */
  "shares.contributor",
  /** A shared session stream carries just its Lead notification eligibility. */
  "shares.session-attention",
  /** `shares.setRole` (ENG-960): the user changes a live Share's role in place. */
  "shares.set-role",
  /** A Client announces it when it decodes the share log's `DeviceRefused` (ENG-952); others don't get it. */
  "shares.device-refused",
  /**
   * Remote Agents (ADR 0124): `remoteAgents.*`, and the `RemoteAgentRpcs` group a Polaris
   * Gateway calls over the relay. Advertised only when the Daemon serves them.
   */
  "remote-agents",
  /** A Client announces it when it decodes the `RemoteAgent` Actor and Starter; others read `Client` and `User`. */
  "actor.remote-agent",
  /** A Client announces it when it decodes the `AgentSession` Actor (a Comment's); others read `Client`. */
  "actor.agent-session",
  /**
   * Comments (ADR 0113): `AddComment`, `EditComment`, `ResolveComment`, `ReopenComment`, the
   * `Comment*` events, `SendFeedback.commentIds`, `Turn.commentIds` and the session snapshot's
   * `comments`. Needed on both sides: a Client without it is sent none of them.
   */
  "session.comments",
  /**
   * Queued Turns (ENG-941): `CancelQueuedTurn`, `EditQueuedTurn`, the `TurnQueued` and
   * `QueuedTurn*` events and the session snapshot's `queuedTurns`. A Client without it is
   * sent none of them; its Turn sent into a shared session still queues.
   */
  "session.queued-turns",
  /** `voice.transcribe`, `voice.settings` and `voice.setKey` (ADR 0077). */
  "voice",
  /**
   * The Client decodes any `HostInfo.platform` (`windows-x64` and later ones). A Daemon on
   * another platform answers a Client without it with a newer protocol version instead.
   */
  "host.any-platform",
  /** `harness.<kind>`: the Daemon has that Harness's driver (one per catalogue entry). */
  ...HARNESS_CATALOGUE.map((harness) => harness.capability),
  /** `harness.models`: each Harness's Models on this Host. */
  "harness.models",
  /** `harness.commands`: each Harness's Skills and Slash Commands in a directory. */
  "harness.commands",
  /** `harness.availability` and `harness.watchAvailability`: each Harness's status on this Host. */
  "harness.availability",
  /**
   * The Client knows the Harness status `unsupported`. A Daemon answers a Client without it with
   * `not-installed` instead (ENG-1787).
   */
  "harness.unsupported-status",
  /** `harness.spinnerVerbs`: Claude Code's `spinnerVerbs` setting on this Host. */
  "harness.spinner-verbs",
  "workspace.setup",
  /** The `MoveWorkspace` command and `Workspace.position` (ADR 0152). */
  "workspace.order",
  "session.steer",
  /** `Steer.attachments`, and the steer's `UserMessage.attachments` (ENG-662). */
  "session.steer-attachments",
  /** The `RecallSteer` command and `dispatch`'s `recall` answer (ENG-1135). */
  "session.recall-steer",
  "session.fork",
  /** The `SetModel` command. */
  "session.set-model",
  "session.service-tier",
  /**
   * Daybreak as a session option (ADR 0147): `daybreak` on `StartSession`, `SetModel` and
   * `ForkSession`, and `Model.daybreak`. A Client offers Daybreak only to a Daemon with it.
   */
  "session.daybreak",
  /**
   * `daybreak` on saved picks (ADR 0147): a Schedule's start options, Reviewer and walkthrough
   * choices, and the Suggested Reply fallback. A Daemon without it drops the field.
   */
  "session.daybreak-choices",
  "session.terminal-handoff",
  /** `session.terminalCommand`: the argv, cwd and env of the Harness TUI for "Open in terminal". */
  "session.terminal-command",
  /**
   * `ItemProgress` on session streams (running commands, live plans). A Client
   * announces it in `hello`; the Daemon only sends `ItemProgress` to Clients that did.
   */
  "session.live-items",
  /**
   * Subagents: `SubagentStarted`/`SubagentEnded`, a Subagent's own items (with a
   * `subagentId`), and `TurnDetail.subagents`. A Client announces it in `hello`;
   * the Daemon leaves all of these out for Clients that didn't. `ApprovalRequest.subagentId`
   * is sent to every Client (the request must still be answered); one without it ignores it.
   */
  "session.subagents",
  /** Polaris Subagent links, roster, approval attribution and the `SubagentsReported` trigger (ADR 0143). */
  "session.polaris-subagents",
  /** SessionChildStopChanged: a Polaris Subagent awaiting native Stop confirmation. */
  "session.child-stop",
  /** Live background task snapshots and SessionBackgroundTasksChanged events. */
  "session.background-tasks",
  /** `session.turns`: older Turns a page at a time. */
  "session.turn-paging",
  /**
   * `FileChange` patches and the `writing` item while a file tool's input streams (ENG-979).
   * Daemon-only: a Client without it ignores the extra fields.
   */
  "session.file-patches",
  /** The `StopBackgroundTasks` command. */
  "session.stop-background",
  /** The `BackgroundCommand` command, and `HarnessModels.backgroundsCommands`. */
  "session.background-command",
  /** `SessionBackgroundCommandFailed`: a `BackgroundCommand` the Harness couldn't carry out. */
  "session.background-command-failed",
  /** The `StopSubagent` command, and `HarnessModels.stopsSubagents`. */
  "session.stop-subagent",
  /** `InterruptRequested`: Stop is recorded when asked, on `Turn.interruptRequestedAt` (ENG-1131). */
  "session.interrupt-requested",
  /** `SessionCompacted` and `AgentSession.lastCompaction`; `ContextUsage`'s breakdown fields need nothing. */
  "session.compaction",
  /** `SessionNotified`: an agent's notification for the user (MCP `notify`). */
  "session.notify",
  /**
   * Secret Requests (ADR 0089): the `secret` ApprovalKind, the `Provided` decision and
   * `secret.provide`. A Client without it is sent neither.
   */
  "approval.secret",
  /**
   * Computer use (ADR 0107): `computerUse.*` but the live preview, the `app` and `headed-input`
   * ApprovalKinds and `ToolCall.computerUse`. A Client without it is sent neither kind.
   */
  "computer-use",
  /** `computerUse.preview.watch`: live window frames, on Hosts that can capture them. */
  "computer-use.preview",
  /** `PinSession`, `SessionPinned`, and `AgentSession.pinnedAt` and `origin`. */
  "session.pin",
  /** `MarkSessionSeen`, `SessionSeenChanged` and `SessionSummary.unseenSince` (ADR 0140). */
  "session.unseen",
  /** `AgentSession.reviewSubject`: the Review a Reviewer's or walkthrough's session is for. */
  "session.review-subject",
  /**
   * `AgentSession.backgroundReportsPending` and `SessionBackgroundTasksChanged.reportsPending`:
   * the Harness will start a Turn for finished background tasks' reports.
   */
  "session.background-reports",
  /** `Turn.checkpointAfterCommit`: the commit of a Turn's after-checkpoint. */
  "session.checkpoint-commit",
  /**
   * The `plan` PermissionMode. A Daemon sends a Client without it `supervised` for a planning
   * session; a Client starts a session `supervised` on a Daemon without it.
   */
  "session.plan-mode",
  /** The Limited Session State, `SetResumeAtReset` and `SessionResumeAtResetChanged`. */
  "session.limited",
  /**
   * `Turn.userTurnNumber` and `replyPreview`, `AgentSession.currentUserTurn`, `lastReplyPreview`
   * and `acceptedThroughUserTurn`, and `TurnsAccepted.throughUserTurn`: without it they are
   * null, and a Client numbers and times Turns itself.
   */
  "session.user-turns",
  /** `RunShellCommand`, `Turn.shellCommand`, `CommandExecution.origin` and `HarnessModels.runsShellCommands`. */
  "session.shell-command",
  "files.archive",
  "files.read",
  "files.versioned",
  "files.write",
  "files.manage",
  "files.trash",
  "files.watch-file",
  "files.search",
  "files.watch",
  "inline.propose",
  ...PREDICTION_CAPABILITIES,
  /** `commit.suggestMessage`: a Harness drafts the Commit box's message from the staged diff. */
  "commit.suggest-message",
  /** Optional language extension, advertised only after the corresponding handlers are implemented. */
  "languages",
  "languages.install",
  "languages.trust",
  "languages.format",
  /** `languages.format.project` and discovery's `projectFormatter`: the checkout's own formatter. */
  "languages.project-format",
  "languages.edits",
  "languages.edit-preparation",
  "languages.buffer-acknowledgments",
  "languages.resources",
  "languages.resources.tree-v2",
  "languages.preview-media",
  "git.diff",
  /** `git.diff` answers `fileIndex`: each file's byte range in the patch, and its counts. */
  "git.diff-files",
  /** The `Turns` diff spec: a contiguous run of an Agent Session's Turns. */
  "git.diff-turns",
  /** `git.show`: a file's content at a revision (context expansion in Review). */
  "git.show",
  /** `git.stage`, `git.unstage`, `git.discard` and `git.commit`: the Explorer's Changes tab. */
  "git.write",
  /** `git.init`: a new folder from Open folder becomes a repository with a first commit. */
  "git.init",
  /** `git.watch`: a signal when the index, HEAD or refs move, so Clients refetch `git.status`. */
  "git.watch",
  /** `git.sync` (fetch, pull, push, publish) and `git.status`'s `tracking`. */
  "git.sync",
  /** `git.log`: recent commits' subjects and bodies (the Commit messages preview in Settings). */
  "git.log",
  /** `git.blame`, `origins.match`, `origins.forCommit`: the Agent Sessions that wrote a line or commit (ADR 0111). */
  "origins",
  "attachments.stage",
  /** `attachments.read`: a staged attachment's bytes by id, for a message's images on a phone. */
  "attachments.read",
  /** `attachments.settings`, `attachments.setSettings`, `attachments.clear`: cleanup in Settings. */
  "attachments.settings",
  /** `sessions.autoArchive` and `sessions.setAutoArchive`: archiving Dormant sessions in Settings. */
  "sessions.auto-archive",
  /**
   * Idle compaction (`idleCompaction.ts`): `sessions.idleCompaction`, `sessions.setIdleCompaction`,
   * `CompactSession` and `Turn.idleCompaction`.
   */
  "sessions.idle-compaction",
  /**
   * Suggested Replies (`suggestedReply.ts`): `sessions.suggestedReplies`,
   * `sessions.setSuggestedReplies`, `SessionReplySuggested` and `AgentSession.suggestedReply`.
   */
  "sessions.suggested-replies",
  /**
   * Asides (`aside.ts`): `aside.ask`, `aside.stop`, `aside.clear`, the `Aside*` events, the session
   * snapshot's `asides` and `AsideDelta`. Needed on both sides: a Client without it is sent none.
   */
  "session.asides",
  /** `sessions.visuals` and `sessions.setVisuals`: the Visuals setting (`visuals.ts`). */
  "sessions.visuals",
  /** `continuity.watch`, `continuity.markRead`, `continuity.saveDraft`: read position and drafts. */
  "session.continuity",
  /** `presence.report`: a Desktop App's presence holds this Host's pushes to Linked Devices. */
  "presence",
  "client-settings",
  "terminal",
  /** `terminal.attachBinary`: terminal output as raw bytes on the blob channel, not base64 JSON. */
  "terminal.binary",
  /** `terminal.completionGenerate` (ADR 0144); advertised only when implemented. */
  "terminal.completion",
  "blobs",
  /** `hostAddress.open` and `byteStream.credit`: Host-address streams to the Host's loopback (ADR 0093). */
  "host-address",
  /** `hostAddress.names`: the names the Host's hosts file maps to loopback (ENG-621). */
  "host-address.names",
  /**
   * `browser.*` and `byteStream.credit`: Browser hosting and Browser streams (ADR 0092). A Client
   * announces it when it can host Browsers; the Daemon refuses `browser.host` from one that didn't.
   */
  "browser.host",
  /** `simulator.*`: the Simulator (ADR 0099), only on a Host that can run at least one platform. */
  "simulator",
  /** `usage.query` and `usage.watch`: Usage and Plan Limits on this Host. */
  "usage",
  /** Plan Limits carry provider, account and source; the Harness can be null (ADR 0128). */
  "usage.plan-limit-sources",
  /** `usage.watch` can remove a previously reported Plan Limit. */
  "usage.plan-limit-removals",
  /** `PlanLimitRemoved` can name any kind and one exact scope. */
  "usage.plan-limit-window-removals",
  /** `usage.watch` sends `PlanEvidenceChanged`, the newest named plan per account (ENG-1342). */
  "usage.plan-evidence",
  /** The `usage.planLimitTools` Host Setting: whether providers' own tools run for Plan Limits. */
  "usage.plan-limit-tools",
  /**
   * The Review commands and events below each need their capability on both
   * sides: a Daemon sends their events only to Clients that announced it.
   */
  /** `SendFeedback` and `Turn.feedback`. */
  "session.feedback",
  /**
   * `AcceptTurns`, `LinkPullRequest`, `TurnsAccepted` / `TurnsReverted` / `SessionPullRequestLinked`,
   * and `session.acceptPlan` / `draftAccept` / `commitAccepted` / `pushAccepted`.
   */
  "session.accept",
  /** The Review Checkout commands, their events, the Host snapshot's checkouts, `review.checkoutStatus`. */
  "review.checkouts",
  /** `review.runRiskSummary`, `review.riskSummary`, `review.watchRiskSummary`. */
  "review.risk-summary",
  /** `review.askFinding`: follow-up questions to the Reviewer. */
  "review.ask",
  /** `RecordVerdict` and `review.verdicts`. */
  "review.verdicts",
  /** `review.reviewerSettings` and `review.setReviewerSettings`: Settings → Reviewer. */
  "review.reviewer-settings",
  /** Independent walkthrough state, Run/Stop RPCs and optional Reviewer settings. */
  "review.walkthrough",
  /** `review.riskSummary` by `LatestAt`: a repository's newest summary at a head, incremental ones too. */
  "review.latest-summary",
  /** `review.riskSummary` by `OfTurn`: one Turn's own summary, though others ended on its commit. */
  "review.turn-summary",
  /** `session.acceptPlan` with a null `throughTurnId`: through the latest Turn. */
  "session.accept-latest",
]);

export type Capability = typeof Capability.Type;

const isCapability = Schema.is(Capability);

/**
 * A capability list as it travels in `hello`. Names this build doesn't know are
 * dropped on decode instead of failing, so a newer Client can talk to an older
 * Daemon (and vice versa) and simply not use what the other side lacks.
 */
export const CapabilityList = Schema.Array(Schema.String).pipe(
  Schema.decodeTo(
    Schema.Array(Capability),
    SchemaTransformation.transform<ReadonlyArray<Capability>, ReadonlyArray<string>>({
      decode: (names) => names.filter(isCapability),
      encode: (capabilities) => capabilities,
    })
  )
);

/** The mode a Client sends a Daemon with `capabilities`: `plan` becomes `supervised` without `session.plan-mode`. */
export const permissionModeFor = (
  mode: PermissionMode,
  capabilities: ReadonlyArray<Capability>
): PermissionMode =>
  mode === "plan" && !capabilities.includes("session.plan-mode") ? "supervised" : mode;

/** The mode a new session starts in unless the user picked or saved another (ENG-1062). */
export const DEFAULT_PERMISSION_MODE: PermissionMode = "auto";
