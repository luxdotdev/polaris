/**
 * Exhaustive classification of every Desktop IPC request method and subscription kind
 * (`apps/desktop/src/shared/contract.ts`) for the Web App (`apps/web/METHODS.md`).
 * Typed against `RequestMethod` and `SubscriptionKind` so a new contract entry fails to compile
 * until classified.
 */
import type {
  ClientCapability,
  RequestMethod,
  SubscriptionKind,
} from "../../../desktop/src/shared/api.ts";

export type Origin = "daemon-forwarded" | "main-computed";

export type WebStatus = "forwarded" | "browser-local" | "hidden";

export interface EntryClassification {
  readonly origin: Origin;
  readonly web: WebStatus;
  /** Desktop main handler / Daemon RPC or browser fallback note. */
  readonly detail: string;
  /** Capability flag that hides this surface in the Web App when `web === "hidden"`. */
  readonly hiddenBy?: ClientCapability;
}

const forwarded = (detail: string): EntryClassification => ({
  origin: "daemon-forwarded",
  web: "forwarded",
  detail,
});

const forwardedHidden = (detail: string, hiddenBy: ClientCapability): EntryClassification => ({
  origin: "daemon-forwarded",
  web: "hidden",
  detail,
  hiddenBy,
});

const browserLocal = (detail: string): EntryClassification => ({
  origin: "main-computed",
  web: "browser-local",
  detail,
});

const mainHidden = (detail: string, hiddenBy?: ClientCapability): EntryClassification =>
  hiddenBy === undefined
    ? { origin: "main-computed", web: "hidden", detail }
    : { origin: "main-computed", web: "hidden", detail, hiddenBy };

export const REQUEST_CLASSIFICATION: Readonly<Record<RequestMethod, EntryClassification>> = {
  // ── Prediction (main-computed, hidden) ─────────────────────────────────────
  "prediction.target": mainHidden("Main PredictionBridge target lookup", "prediction"),
  "prediction.enabled.get": mainHidden("Main PredictionBridge enabled state", "prediction"),
  "prediction.enabled.set": mainHidden("Main PredictionBridge enabled toggle", "prediction"),
  "prediction.inspect": mainHidden("Main PredictionBridge host inspection", "prediction"),
  "prediction.release": mainHidden("Main PredictionBridge workspace release", "prediction"),
  "prediction.discoveryShown": mainHidden("Main PredictionBridge discovery state", "prediction"),
  "prediction.server": mainHidden("Main PredictionBridge model server action", "prediction"),
  "prediction.managed": mainHidden("Main PredictionBridge managed server action", "prediction"),
  "prediction.modelsDir.choose": mainHidden(
    "Main native folder picker for model directory",
    "prediction"
  ),
  "prediction.clientEndpoints.get": mainHidden(
    "Main PredictionSettings client endpoints",
    "prediction"
  ),
  "prediction.clientEndpoints.set": mainHidden(
    "Main PredictionSettings client endpoints write",
    "prediction"
  ),
  "prediction.resources.get": mainHidden("Main local model-server memory probe", "prediction"),
  "prediction.settings.get": mainHidden("Main PredictionSettings per-host read", "prediction"),
  "prediction.settings.set": mainHidden("Main PredictionSettings per-host write", "prediction"),
  "prediction.metrics": mainHidden("Main PredictionOutcomes metrics log", "prediction"),
  "prediction.outcomes.clear": mainHidden("Main PredictionOutcomes log clear", "prediction"),

  // ── CLI command install (main-computed, hidden) ────────────────────────────
  "commandInstall.get": mainHidden("Main CLI symlink status on local machine", "machines"),
  "commandInstall.change": mainHidden("Main CLI symlink install/uninstall", "machines"),
  "commandInstall.dismiss": mainHidden("Main CLI setup banner dismiss", "machines"),

  // ── App updates (main-computed, hidden) ────────────────────────────────────
  "updates.get": mainHidden("Main Electron app auto-updater state", "updates"),
  "updates.check": mainHidden("Main Electron app update check", "updates"),
  "updates.setAutomatic": mainHidden("Main Electron auto-update setting", "updates"),
  "updates.setChannel": mainHidden("Main Electron Stable/Nightly channel", "updates"),
  "updates.restart": mainHidden("Main Electron quit-and-install restart", "updates"),
  "updates.showInFinder": mainHidden("Main Finder/Explorer reveal of downloaded app", "updates"),

  // ── Client settings, cache, shell & browser-local primitives ───────────────
  "settings.get": browserLocal("Browser-stored Client Settings snapshot"),
  "settings.setTheme": browserLocal("Browser-stored theme setting + AppEvent"),
  "settings.setDensity": browserLocal("Browser-stored density setting + AppEvent"),
  "settings.setAppearance": browserLocal("Browser-stored appearance patch + AppEvent"),
  "settings.setSessions": browserLocal("Browser-stored session preferences + AppEvent"),
  "settings.setProductTelemetry": browserLocal(
    "Browser-stored Product Telemetry setting + AppEvent"
  ),
  "clientSettings.set": browserLocal("Browser-stored Client Setting key/value + AppEvent"),
  "clientSettings.undo": browserLocal("Browser-local Client Settings undo no-op"),
  "clientSettings.activity": browserLocal("Browser-local active session activity no-op"),
  "cache.get": browserLocal("Browser-local cached Host snapshots"),
  "cache.put": browserLocal("Browser-local cached Host snapshot write"),
  "cache.flushed": browserLocal("Browser-local cache flush acknowledgement"),
  "shell.openExternal": browserLocal("Validated http/https window.open(_, _blank, noopener)"),
  "visualization.serve": mainHidden(
    "Main frame server; renderer falls back to sandboxed srcdoc iframe"
  ),
  "shell.revealInFinder": mainHidden("Local/WSL Finder or Explorer reveal", "fileDialogs"),
  "host.retryNow": browserLocal("Triggers immediate reconnect on Relay Host connection"),
  "clipboard.write": browserLocal("Browser navigator.clipboard.writeText"),
  "clipboard.writeSecret": browserLocal("Browser navigator.clipboard.writeText"),
  "edit.run": mainHidden("Native Electron Edit menu action", "nativeMenus"),
  "app.menu": mainHidden("Windows titlebar native app menu popup", "nativeMenus"),
  "onboarding.found": mainHidden("Local ~/.ssh/config scan + Desktop version", "machines"),
  "onboarding.welcomeSeen": browserLocal("Browser-local welcomeSeen flag"),
  "dialog.pickFolder": mainHidden("Native OS folder picker dialog", "fileDialogs"),
  "editor.publishDirty": mainHidden("Main quit-guard dirty Editor files list", "editor"),
  "editor.savedAll": mainHidden("Main quit-guard save-all acknowledgement", "editor"),
  "needsYou.publish": browserLocal("Browser-local Needs You count (document title / no-op)"),
  "dev.proofWorkspace": mainHidden("Dev-only local temp workspace for bench Harness", "machines"),
  "selfTraces.state": browserLocal("Browser-local Self-Traces state (disabled)"),
  "developerMode.hosts": browserLocal("Aggregated Developer Mode map across connected Relay Hosts"),

  // ── Media (main-computed, hidden) ──────────────────────────────────────────
  "media.open": mainHidden("Main app:// media streaming URL for Editor viewer", "editor"),
  "media.revoke": mainHidden("Main app:// media URL revocation", "editor"),

  // ── Host session defaults (Daemon-forwarded) ───────────────────────────────
  "settings.getSessionDefaults": forwarded("Daemon `settings.get` (sessions.defaults)"),
  "settings.setSessionDefault": forwarded("Daemon `settings.set` (sessions.defaults.<harness>.*)"),

  // ── Core session & workspace commands (Daemon-forwarded) ───────────────────
  dispatch: forwarded("Daemon `dispatch`"),
  "files.listDir": forwarded("Daemon `files.listDir`"),
  "files.stat": forwarded("Daemon `files.stat`"),
  "images.read": forwarded("Daemon `files.read` + blob take + browser raster admission"),
  "files.read": forwarded("Daemon `files.read` + blob take"),
  "files.searchPaths": forwarded("Daemon `files.searchPaths`"),
  "files.grep": forwarded("Daemon `files.grep`"),
  "files.readVersioned": forwardedHidden("Daemon `files.readVersioned` + blob take", "editor"),
  "files.write": forwardedHidden("Daemon `files.write`", "editor"),
  "git.diff": forwarded("Daemon `git.diff` + blob take"),
  "git.show": forwarded("Daemon `git.show` + blob take"),
  "files.create": forwarded("Daemon `files.create`"),
  "files.rename": forwarded("Daemon `files.rename`"),
  "files.delete": forwarded("Daemon `files.delete`"),
  "harness.models": forwarded("Daemon `harness.models`"),
  "harness.commands": forwarded("Daemon `harness.commands`"),
  "harness.spinnerVerbs": forwarded("Daemon `harness.spinnerVerbs`"),
  "harness.availability": forwarded("Daemon `harness.availability`"),
  "session.terminalCommand": forwardedHidden("Daemon `session.terminalCommand`", "terminal"),
  "session.turns": forwarded("Daemon `session.turns`"),

  // ── Usage (Daemon-forwarded) ───────────────────────────────────────────────
  "usage.query": forwarded(
    "Daemon `usage.query` (reported cost; estimates empty without main prices)"
  ),
  "usage.codexbar": forwarded("Daemon `settings.get` (usage.codexbar)"),
  "usage.setCodexbar": forwarded("Daemon `settings.set` (usage.codexbar)"),

  // ── Terminal (Daemon-forwarded, hidden in Web App v1) ──────────────────────
  "terminal.open": forwardedHidden("Daemon `terminal.open`", "terminal"),
  "terminal.input": forwardedHidden("Daemon `terminal.input`", "terminal"),
  "terminal.resize": forwardedHidden("Daemon `terminal.resize`", "terminal"),
  "terminal.close": forwardedHidden("Daemon `terminal.close`", "terminal"),
  "terminal.completionGenerate": forwardedHidden(
    "Daemon `terminal.completionGenerate`",
    "terminal"
  ),
  "terminal.shellIntegration": forwardedHidden(
    "Daemon `settings.get` (terminal.shellIntegration)",
    "terminal"
  ),
  "terminal.setShellIntegration": forwardedHidden(
    "Daemon `settings.set` (terminal.shellIntegration)",
    "terminal"
  ),

  // ── Attachments & Host session settings (Daemon-forwarded) ─────────────────
  "attachments.stage": forwarded("Daemon blob offer + `attachments.stage`"),
  "attachments.settings": forwarded("Daemon `attachments.settings`"),
  "attachments.setSettings": forwarded("Daemon `attachments.setSettings`"),
  "attachments.clear": forwarded("Daemon `attachments.clear`"),
  "extensions.list": forwarded("Daemon `extensions.list`"),
  "extensions.pair": forwarded("Daemon `extensions.pair`"),
  "extensions.revoke": forwarded("Daemon `extensions.revoke`"),
  "sessions.autoArchive": forwarded("Daemon `sessions.autoArchive`"),
  "sessions.setAutoArchive": forwarded("Daemon `sessions.setAutoArchive`"),
  "sessions.idleCompaction": forwarded("Daemon `sessions.idleCompaction`"),
  "sessions.setIdleCompaction": forwarded("Daemon `sessions.setIdleCompaction`"),
  "sessions.suggestedReplies": forwarded("Daemon `sessions.suggestedReplies`"),
  "sessions.setSuggestedReplies": forwarded("Daemon `sessions.setSuggestedReplies`"),
  "sessions.visuals": forwarded("Daemon `sessions.visuals`"),
  "sessions.setVisuals": forwarded("Daemon `sessions.setVisuals`"),
  "developerMode.get": forwarded("Daemon `developerMode.get`"),
  "developerMode.set": forwarded("Daemon `developerMode.set`"),
  "developerMode.setWorkspace": forwarded("Daemon `developerMode.setWorkspace`"),
  "continuity.markRead": forwarded("Daemon `continuity.markRead`"),
  "continuity.saveDraft": forwarded("Daemon `continuity.saveDraft`"),

  // ── Review & Session accept (Daemon-forwarded) ─────────────────────────────
  "review.runRiskSummary": forwarded("Daemon `review.runRiskSummary`"),
  "review.runWalkthrough": forwarded("Daemon `review.runWalkthrough`"),
  "review.stopWalkthrough": forwarded("Daemon `review.stopWalkthrough`"),
  "review.riskSummary": forwarded("Daemon `review.riskSummary`"),
  "review.verdicts": forwarded("Daemon `review.verdicts`"),
  "review.askFinding": forwarded("Daemon `review.askFinding`"),
  "review.reviewerSettings": forwarded("Daemon `review.reviewerSettings`"),
  "review.setReviewerSettings": forwarded("Daemon `review.setReviewerSettings`"),
  "session.acceptPlan": forwarded("Daemon `session.acceptPlan`"),
  "session.draftAccept": forwarded("Daemon `session.draftAccept`"),
  "session.commitAccepted": forwarded("Daemon `session.commitAccepted`"),
  "session.pushAccepted": forwarded("Daemon `session.pushAccepted`"),

  // ── Machines / SSH / WSL (main-computed, hidden) ───────────────────────────
  "machines.sshAliases": mainHidden("Main ~/.ssh/config alias parser", "machines"),
  "machines.wslDistros": mainHidden("Main Windows WSL distro probe", "machines"),
  "machines.add": mainHidden("Main Machines service add SSH/WSL Host", "machines"),
  "machines.update": mainHidden("Main Machines service update Host settings", "machines"),
  "machines.remove": mainHidden("Main Machines service remove Host", "machines"),
  "machines.check": mainHidden("Main Machines service probe & install plan", "machines"),
  "machines.updateDaemon": mainHidden("Main Machines service Daemon upgrade", "machines"),
  "machines.setKeepDaemonsUpToDate": mainHidden(
    "Main Machines service auto-upgrade setting",
    "machines"
  ),
  "machines.setDaemonUpdateOverride": mainHidden(
    "Main Machines service per-Host upgrade override",
    "machines"
  ),
  "machines.approve": mainHidden("Main Machines service SHA-256 install approval", "machines"),
  "machines.dismiss": mainHidden("Main Machines service install dismiss", "machines"),
  "machines.takeOverTask": mainHidden("Main Machines service Windows task takeover", "machines"),
  "machines.startDaemon": mainHidden("Main Machines service start Daemon", "machines"),
  "machines.restartPreview": mainHidden("Main Machines service restart preview", "machines"),
  "machines.restartDaemon": mainHidden("Main Machines service restart Daemon", "machines"),
  "machines.setLocalEnabled": mainHidden("Main Machines service toggle local Host", "machines"),
  "machines.openSsh": mainHidden("Main OS terminal launch with ssh <alias>", "machines"),

  // ── GitHub (main-computed, hidden; Keychain tokens live in main) ───────────
  "github.signIn.start": mainHidden("Main GitHub device-flow OAuth + safeStorage", "github"),
  "github.hosts.add": mainHidden("Main GitHub Enterprise host registration", "github"),
  "github.hosts.remove": mainHidden("Main GitHub Enterprise host removal", "github"),
  "github.signIn.cancel": mainHidden("Main GitHub device-flow cancel", "github"),
  "github.accounts.remove": mainHidden("Main GitHub account removal", "github"),
  "github.accounts.reorder": mainHidden("Main GitHub account ordering", "github"),
  "github.routing.setOwner": mainHidden("Main GitHub owner routing rule", "github"),
  "github.routing.setWorkspace": mainHidden("Main GitHub workspace routing rule", "github"),
  "github.watch": mainHidden("Main GitHub pull-request watcher", "github"),
  "github.refresh": mainHidden("Main GitHub pull-request refresh", "github"),
  "github.recheck": mainHidden("Main GitHub repo access recheck", "github"),
  "github.pull.comment": mainHidden("Main GitHub PR comment API", "github"),
  "github.bot.command": mainHidden("Main GitHub bot command comment API", "github"),
  "github.pull.publishDescription": mainHidden("Main GitHub PR body update API", "github"),
  "github.pull.detail": mainHidden("Main GitHub PR detail GraphQL query", "github"),
  "github.pull.compare": mainHidden("Main GitHub PR commit compare API", "github"),
  "github.pull.create": mainHidden("Main GitHub PR creation API", "github"),
  "github.review.addThread": mainHidden("Main GitHub PR review thread API", "github"),
  "github.review.reply": mainHidden("Main GitHub PR review reply API", "github"),
  "github.review.resolve": mainHidden("Main GitHub PR thread resolve API", "github"),
  "github.review.editComment": mainHidden("Main GitHub PR comment edit API", "github"),
  "github.review.submit": mainHidden("Main GitHub PR review submit API", "github"),
  "github.review.discard": mainHidden("Main GitHub PR pending review discard API", "github"),
  "github.files.setViewed": mainHidden("Main GitHub PR file viewed state API", "github"),
  "github.pull.actions": mainHidden("Main GitHub PR mergeability & actions query", "github"),
  "github.reviewers.search": mainHidden("Main GitHub reviewer autocomplete API", "github"),
  "github.reviewers.request": mainHidden("Main GitHub reviewer request API", "github"),
  "github.reviewers.remove": mainHidden("Main GitHub reviewer removal API", "github"),
  "github.pull.merge": mainHidden("Main GitHub PR merge API", "github"),
  "github.pull.autoMerge": mainHidden("Main GitHub PR auto-merge API", "github"),
  "github.branch.restore": mainHidden("Main GitHub branch restore API", "github"),
  "github.checkouts.watch": mainHidden("Main GitHub Review Checkout watcher", "github"),

  // ── Accounts & Sharing (main-computed, hidden; Keychain in main) ───────────
  "accounts.signIn.start": mainHidden("Main DesktopAccounts OAuth sign-in", "accounts"),
  "accounts.signIn.device": mainHidden("Main DesktopAccounts device-code sign-in", "accounts"),
  "accounts.signIn.cancel": mainHidden("Main DesktopAccounts sign-in cancel", "accounts"),
  "accounts.signOut": mainHidden("Main DesktopAccounts sign-out", "accounts"),
  "accounts.commitEmail.set": mainHidden("Main DesktopAccounts commit email", "accounts"),
  "accounts.workspace.set": mainHidden("Main DesktopAccounts workspace binding", "accounts"),
  "sharing.share": mainHidden("Main DesktopSharing create Share + Invite", "accounts"),
  "sharing.list": mainHidden("Main DesktopSharing list Shares", "accounts"),
  "sharing.sharedSessions": mainHidden("Main DesktopSharing list shared sessions", "accounts"),
  "sharing.renew": mainHidden("Main DesktopSharing renew Share", "accounts"),
  "sharing.revoke": mainHidden("Main DesktopSharing revoke Share", "accounts"),
  "sharing.invite.accept": mainHidden("Main DesktopSharing accept Invite", "accounts"),
  "sharing.invite.decline": mainHidden("Main DesktopSharing decline Invite", "accounts"),
  "sharing.invites.refresh": mainHidden("Main DesktopSharing refresh Invites", "accounts"),

  // ── Git & Origins (Daemon-forwarded) ───────────────────────────────────────
  "git.status": forwarded("Daemon `git.status`"),
  "git.init": forwarded("Daemon `git.init`"),
  "git.stage": forwarded("Daemon `git.stage`"),
  "git.unstage": forwarded("Daemon `git.unstage`"),
  "git.discard": forwarded("Daemon `git.discard`"),
  "git.log": forwarded("Daemon `git.log`"),
  "git.blame": forwarded("Daemon `git.blame`"),
  "origins.match": forwarded("Daemon `origins.match`"),

  // ── Constellations & Host resources (Daemon-forwarded) ─────────────────────
  "constellation.plan": forwarded("Daemon `constellation.plan`"),
  "constellation.dispatch": forwarded("Daemon `constellation.dispatch`"),
  "constellation.review": forwarded("Daemon `constellation.review`"),
  "constellation.answer": forwarded("Daemon `constellation.answer`"),
  "constellation.message": forwarded("Daemon `constellation.message`"),
  "constellation.set_state": forwarded("Daemon `constellation.set_state`"),
  "constellation.status": forwarded("Daemon `constellation.status`"),
  "constellation.worker.start": forwarded("Daemon `constellation.worker.start`"),
  "constellation.logbook.note": forwarded("Daemon `constellation.logbook.note`"),
  "constellation.loop": forwarded("Daemon `constellation.loop`"),
  "constellation.defaults.get": forwarded("Daemon `constellation.defaults.get`"),
  "constellation.defaults.set": forwarded("Daemon `constellation.defaults.set`"),
  "constellation.stats": forwarded(
    "Daemon `constellation.stats` (reported cost; estimates empty without main prices)"
  ),
  "host.resources.get": forwarded("Daemon `host.resources.get`"),
  "host.resources.declare": forwarded("Daemon `host.resources.declare`"),
  "host.resources.remove": forwarded("Daemon `host.resources.remove`"),
  "host.resources.release": forwarded("Daemon `host.resources.release`"),
  "host.workers.setCap": forwarded("Daemon `host.workers.setCap`"),

  // ── Remote Access, Diagnostics, Remote Agents, Linked Devices, User Access ─
  "remoteAccess.status": forwardedHidden("Daemon `remoteAccess.status`", "machines"),
  "remoteAccess.enable": forwardedHidden("Daemon `remoteAccess.enable`", "machines"),
  "remoteAccess.disable": forwardedHidden("Daemon `remoteAccess.disable`", "machines"),
  "diagnostics.export": mainHidden(
    "Main zip export combining Host bundle + local crash log + save dialog",
    "machines"
  ),
  "remoteAgents.status": forwardedHidden(
    "Daemon `remoteAgents.status`, enriched in main with the Account's agent ids",
    "machines"
  ),
  "remoteAgents.enable": mainHidden(
    "Main DesktopAccounts Gateway registration + Daemon `remoteAgents.enable`",
    "machines"
  ),
  "remoteAgents.disable": mainHidden(
    "Main DesktopAccounts Gateway deregistration + Daemon `remoteAgents.disable`",
    "machines"
  ),
  "remoteAgents.setGrant": forwardedHidden(
    "Daemon `remoteAgents.setGrant`, enriched in main with the Account's agent ids",
    "machines"
  ),
  "remoteAgents.revoke": mainHidden(
    "Main DesktopAccounts removes the agent through the Gateway; the Daemon is only read",
    "machines"
  ),
  "relayRoute.status": forwardedHidden("Daemon `relayRoute.status`", "accounts"),
  "relayRoute.enable": forwardedHidden("Daemon `relayRoute.enable`", "accounts"),
  "relayRoute.setUrl": forwardedHidden("Daemon `relayRoute.setUrl`", "accounts"),
  "relayRoute.disable": forwardedHidden("Daemon `relayRoute.disable`", "accounts"),
  "webAppAccess.acknowledge": mainHidden("Desktop App announcement acknowledgement", "accounts"),
  "webAppAccess.disable": mainHidden("Desktop App Host unbinding", "accounts"),
  "webAppAccess.enable": mainHidden("Desktop App Account selection and Host binding", "accounts"),
  "webAppAccess.status": mainHidden("Desktop App Account and Host status", "accounts"),
  "devices.list": forwardedHidden("Daemon `devices.list`", "accounts"),
  "devices.startLink": mainHidden("Main multi-Host link envelope creation", "accounts"),
  "devices.finishLink": mainHidden("Main link await + fan-out `devices.add`", "accounts"),
  "devices.cancelLink": forwardedHidden("Daemon `devices.cancelLink`", "accounts"),
  "devices.share": forwardedHidden("Daemon `devices.add`", "accounts"),
  "devices.unlink": forwardedHidden("Daemon `devices.unlink`", "accounts"),
  "devices.thisDevice": mainHidden("Main DesktopRelayDevice local keypair public keys", "accounts"),
  "userAccess.allow": forwardedHidden(
    "Daemon `userAccess.allow` (Web App never holds User access per ADR 0148)",
    "accounts"
  ),
  "userAccess.deny": forwardedHidden(
    "Daemon `userAccess.deny` (Web App never holds User access per ADR 0148)",
    "accounts"
  ),
  "userAccess.revoke": forwardedHidden(
    "Daemon `userAccess.revoke` (Web App never holds User access per ADR 0148)",
    "accounts"
  ),

  // ── Telemetry (Host Daemon-forwarded vs Client main-only) ──────────────────
  "telemetry.status": forwarded("Daemon `telemetry.status`"),
  "telemetry.lastReport": forwarded("Daemon `telemetry.lastReport`"),
  "telemetry.installationIds": forwarded("Daemon `telemetry.installationIds`"),
  "telemetry.resetInstallationIds": forwarded("Daemon `telemetry.resetInstallationIds`"),
  "telemetry.hostSetting": forwarded("Daemon `settings.get` (productTelemetry)"),
  "telemetry.setHostSetting": forwarded("Daemon `settings.set` (productTelemetry)"),
  "telemetry.client.status": mainHidden("Main Desktop ClientTelemetry status"),
  "telemetry.client.lastReport": mainHidden("Main Desktop ClientTelemetry last report"),
  "telemetry.client.installationIds": mainHidden("Main Desktop ClientTelemetry installation IDs"),
  "telemetry.client.resetInstallationIds": mainHidden(
    "Main Desktop ClientTelemetry installation ID reset"
  ),
  "telemetry.client.record": mainHidden("Main Desktop ClientTelemetry renderer metrics sink"),

  // ── Shared Memory, Voice, Aside, Secret Request (Daemon-forwarded) ─────────
  "memory.enabled": forwarded("Daemon `settings.get` (sharedMemory.enabled)"),
  "memory.setEnabled": forwarded("Daemon `settings.set` (sharedMemory.enabled)"),
  "memory.search": forwarded("Daemon `memory.search`"),
  "memory.read": forwarded("Daemon `memory.read`"),
  "memory.preview": forwarded("Daemon `memory.preview`"),
  "memory.revise": forwarded("Daemon `memory.revise`"),
  "memory.forget": forwarded("Daemon `memory.forget`"),
  "voice.settings": forwarded("Daemon `voice.settings`"),
  "voice.setKey": forwarded("Daemon `voice.setKey` (Redacted)"),
  "aside.ask": forwarded("Daemon `aside.ask`"),
  "aside.stop": forwarded("Daemon `aside.stop`"),
  "aside.clear": forwarded("Daemon `aside.clear`"),
  "secret.provide": forwarded("Daemon `secret.provide` (Redacted)"),

  // ── Embedded Browser (main-computed, hidden) ───────────────────────────────
  "browser.openTab": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.closeTab": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.activateTab": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.navigate": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.back": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.forward": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.reload": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.listTabs": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.show": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.hide": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.devtools": mainHidden("Main Electron WebContentsView registry", "browser"),
  "browser.pick": mainHidden("Main Electron WebContentsView element picker", "browser"),
  "browser.cancelPick": mainHidden("Main Electron WebContentsView picker cancel", "browser"),
  "browser.forget": mainHidden("Main Electron WebContentsView session cleanup", "browser"),
  "browser.working": mainHidden("Main Electron WebContentsView working badge state", "browser"),

  // ── Data, Traces, Requests, Vulnerabilities, Exposure (Daemon-forwarded) ───
  "data.schemaDiff": forwarded("Daemon `data.schemaDiff`"),
  "data.describe": forwarded("Daemon `data.describe`"),
  "data.edits.commit": forwarded("Daemon `data.edits.commit`"),
  "data.query": forwarded("Daemon `data.query`"),
  "data.source.save": forwarded("Daemon `data.source.save` (Redacted password)"),
  "data.source.saveFile": forwarded("Daemon `data.source.saveFile`"),
  "data.source.remove": forwarded("Daemon `data.source.remove`"),
  "data.source.label": forwarded("Daemon `data.source.label`"),
  "data.queryLog.page": forwarded("Daemon `data.queryLog.page`"),
  "data.source.access": forwarded("Daemon `data.source.access`"),
  "traces.get": forwarded("Daemon `traces.get`"),
  "traces.span": forwarded("Daemon `traces.span`"),
  "traces.settings": forwarded("Daemon `traces.settings`"),
  "traces.setSettings": forwarded("Daemon `traces.setSettings`"),
  "traces.installSkill": forwarded("Daemon `traces.installSkill`"),
  "profiles.attach": forwarded("Daemon `profiles.attach`"),
  "profiles.get": forwarded("Daemon `profiles.get`"),
  "profiles.restartWithProfiling": forwarded("Daemon `profiles.restartWithProfiling`"),
  "traces.compare": forwarded("Daemon `traces.compare`"),
  "requests.save": forwarded("Daemon `requests.save`"),
  "requests.send": forwarded("Daemon `requests.send`"),
  "requests.variables": forwarded("Daemon `requests.variables`"),
  "requests.sendLog.page": forwarded("Daemon `requests.sendLog.page`"),
  "requests.send.get": forwarded("Daemon `requests.send.get`"),
  "requests.curl.parse": forwarded("Daemon `requests.curl.parse`"),
  "requests.curl.format": forwarded("Daemon `requests.curl.format`"),
  "vulnerabilities.dismiss": forwarded("Daemon `vulnerabilities.dismiss`"),
  "vulnerabilities.reopen": forwarded("Daemon `vulnerabilities.reopen`"),
  "vulnerabilities.books": forwarded("Daemon `vulnerabilities.books`"),
  "exposure.probe": forwarded("Daemon `exposure.probe`"),

  // ── Schedules (Daemon-forwarded) ───────────────────────────────────────────
  "schedules.create": forwarded("Daemon `schedules.create`"),
  "schedules.change": forwarded("Daemon `schedules.change`"),
  "schedules.pause": forwarded("Daemon `schedules.pause`"),
  "schedules.resume": forwarded("Daemon `schedules.resume`"),
  "schedules.cancel": forwarded("Daemon `schedules.cancel`"),
  "schedules.runNow": forwarded("Daemon `schedules.runNow`"),
  "schedules.readTime": forwarded("Daemon `schedules.readTime`"),
  "schedules.list": forwarded("Daemon `schedules.list`"),
  "schedules.hostSettings": forwarded("Daemon `settings.get` (schedules)"),
  "schedules.setAgentLimit": forwarded("Daemon `settings.set` (schedules.agentLimit)"),
  "schedules.setTimeReader": forwarded("Daemon `settings.set` (schedules.timeReader)"),

  // ── Save copy to local disk (main-computed, hidden) ────────────────────────
  "files.saveCopy": mainHidden("Main native OS save dialog and local file transfer", "fileDialogs"),
  "files.cancelSaveCopy": mainHidden("Main SaveCopies transfer cancel", "fileDialogs"),
  "files.revealSaved": mainHidden(
    "Main native OS file manager reveal for saved copy",
    "fileDialogs"
  ),

  // ── Simulator (hidden in Web App) ──────────────────────────────────────────
  "simulator.boot": forwardedHidden("Daemon `simulator.boot`", "simulator"),
  "simulator.shutdown": forwardedHidden("Daemon `simulator.shutdown`", "simulator"),
  "simulator.restart": forwardedHidden("Daemon `simulator.restart`", "simulator"),
  "simulator.send": mainHidden("Main Simulator hub WebSocket input forwarder", "simulator"),

  // ── Computer use (hidden in Web App) ───────────────────────────────────────
  "computerUse.status": forwardedHidden("Daemon `computerUse.status`", "computerUse"),
  "computerUse.enable": forwardedHidden("Daemon `computerUse.enable`", "computerUse"),
  "computerUse.disable": forwardedHidden("Daemon `computerUse.disable`", "computerUse"),
  "computerUse.openSetup": forwardedHidden("Daemon `computerUse.openSetup`", "computerUse"),
  "computerUse.removeAllowedApp": forwardedHidden(
    "Daemon `computerUse.removeAllowedApp`",
    "computerUse"
  ),
  "computerUse.allowedApps.add": forwardedHidden(
    "Daemon `computerUse.allowedApps.add`",
    "computerUse"
  ),
  "computerUse.pickApp": mainHidden("Main native /Applications bundle picker", "computerUse"),
  "computerUse.preview.latest": forwardedHidden(
    "Daemon `computerUse.preview.latest` + blob take",
    "computerUse"
  ),
};

export const SUBSCRIPTION_CLASSIFICATION: Readonly<Record<SubscriptionKind, EntryClassification>> =
  {
    // ── Prediction (main-computed, hidden) ─────────────────────────────────────
    "prediction.complete": mainHidden("Main PredictionBridge completion stream", "prediction"),
    "prediction.edit": mainHidden("Main PredictionBridge edit-prediction stream", "prediction"),
    "prediction.managed.watch": mainHidden(
      "Main PredictionBridge managed server status",
      "prediction"
    ),

    // ── Hosts & Machines ───────────────────────────────────────────────────────
    hosts: browserLocal("Web App Relay Host list + Connection States"),
    machines: mainHidden("Main Machines service SSH/WSL settings + install flow", "machines"),

    // ── Core Daemon feeds (Daemon-forwarded) ───────────────────────────────────
    host: forwarded("Resumable Daemon `subscribeHost` (`@polaris/client/resume`)"),
    session: forwarded("Resumable Daemon `subscribeSession` (`@polaris/client/resume`)"),
    terminal: forwardedHidden("Daemon `terminal.attach` blob stream", "terminal"),
    "files.saveCopyEvents": mainHidden(
      "Main SaveCopies local transfer progress stream",
      "fileDialogs"
    ),
    "files.watch": forwarded("Daemon `files.watch`"),
    "files.watchFile": forwarded("Daemon `files.watchFile`"),
    usage: forwarded("Daemon `usage.watch`"),
    "harness.availability": forwarded("Daemon `harness.watchAvailability`"),
    continuity: forwarded("Daemon `continuity.watch`"),
    "plan-limits": forwarded("Daemon `usage.watch` filtered to PlanLimitChanged"),
    "host.stats": forwarded("Daemon `host.stats.watch` (empty on older Daemons)"),
    "webAppAccess.announcements": mainHidden("Desktop App browser and passkey notices", "accounts"),
    "devices.watch": forwardedHidden("Daemon `devices.watch`", "accounts"),
    "userAccess.watch": forwardedHidden("Daemon `userAccess.watch`", "accounts"),
    "review.watchRiskSummary": forwarded("Daemon `review.watchRiskSummary`"),
    "inline.propose": forwardedHidden("Daemon `inline.propose`", "editor"),
    constellation: forwarded("Daemon `constellation.subscribe`"),
    "constellation.logbook": forwarded("Daemon `constellation.logbook.subscribe`"),

    // ── GitHub, Accounts, Sharing, Browser (main-computed, hidden) ─────────────
    "github.details": mainHidden("Main GitHub PR details store", "github"),
    "github.accounts": mainHidden("Main GitHub accounts store", "github"),
    "github.pulls": mainHidden("Main GitHub pull requests store", "github"),
    "github.checkouts": mainHidden("Main GitHub Review Checkouts store", "github"),
    accounts: mainHidden("Main DesktopAccounts store", "accounts"),
    "sharing.withMe": mainHidden("Main DesktopSharing incoming Shares store", "accounts"),
    "sharing.presence": mainHidden("Main DesktopSharing session presence stream", "accounts"),
    "browser.tabs": mainHidden("Main Electron Browser registry event stream", "browser"),

    // ── Git, Data, Traces, Requests, Vulnerabilities, Exposure (Daemon-forwarded)
    "git.commit": forwarded("Daemon `git.commit`"),
    "commit.suggestMessage": forwarded("Daemon `commit.suggestMessage`"),
    "git.watch": forwarded("Daemon `git.watch`"),
    "git.sync": forwarded("Daemon `git.sync`"),
    "data.query.stream": forwarded("Daemon `data.query.stream`"),
    "data.sources.watch": forwarded("Daemon `data.sources.watch`"),
    "data.queryLog.watch": forwarded("Daemon `data.queryLog.watch`"),
    "traces.watch": forwarded("Daemon `traces.watch`"),
    "profiles.watch": forwarded("Daemon `profiles.watch`"),
    "requests.watch": forwarded("Daemon `requests.watch`"),
    "requests.sendLog.watch": forwarded("Daemon `requests.sendLog.watch`"),
    "vulnerabilities.watch": forwarded("Daemon `vulnerabilities.watch`"),
    "exposure.watch": forwarded("Daemon `exposure.watch`"),

    // ── Simulator & Computer use (hidden in Web App) ───────────────────────────
    "simulator.watch": forwardedHidden("Daemon `simulator.watch`", "simulator"),
    "simulator.attach": forwardedHidden("Daemon `simulator.attach`", "simulator"),
    "simulator.sessionFeed": forwardedHidden("Daemon `simulator.sessionFeed`", "simulator"),
    "simulator.video": mainHidden("Main Simulator hub video stream tunnel", "simulator"),
    "simulator.socket": mainHidden("Main Simulator hub WebSocket input tunnel", "simulator"),
    "computerUse.watch": forwardedHidden("Daemon `computerUse.watch`", "computerUse"),
    "computerUse.preview.watch": forwardedHidden(
      "Daemon `computerUse.preview.watch` + blob take",
      "computerUse"
    ),
  };
