# Web App IPC Contract Classification

Classification of every request method and subscription kind in `apps/desktop/src/shared/contract.ts` (compared against `apps/desktop/src/main/ipc/requests.ts` and `apps/desktop/src/main/ipc/feeds.ts`) for the Web App (`@polaris/web`, ENG-1705).

## Summary

| Surface | Total | Daemon-forwarded (enabled) | Daemon-forwarded (hidden v1) | Computed in main (browser-local) | Computed in main (hidden / unsupported) |
|---|---:|---:|---:|---:|---:|
| Requests (`RequestInputs`) | 344 | 38 | 140 | 20 | 146 |
| Subscriptions (`SubscriptionInputs`) | 53 | 6 | 28 | 1 | 18 |
| Optional `PolarisApi.languages` requests | 44 | 0 | 44 | 0 | 0 |
| Optional `PolarisApi.languages` subscriptions | 5 | 0 | 5 | 0 | 0 |

Totals across `RequestInputs` + `SubscriptionInputs`: **397** entries (**212** Daemon-forwarded: 44 active over Relay, 168 hidden in Web App v1; **185** computed in main: 21 browser-local, 164 hidden/unsupported).

The Web App connects as a Linked Device (ADR 0148). `localHostRpcs` hides methods whose underlying RPCs are local-only in `DEVICE_RPCS`. The Daemon still checks each command in `dispatch` and each action in `constellation.set_state`. A Host may support fewer methods.

Visualizations (ADR 0101) need a frame document on its own origin with its own CSP, which only the Desktop App's main process serves. Under the Web App's policy (ADR 0149: script and style pinned to the entry) a sandboxed `srcdoc` frame inherits that policy and its scripts never run, so the Web App turns `visualizationFrames` off: each Visualization card keeps its title and says it is in the Desktop App, and no frame is mounted. The parent policy is not relaxed.

## Requests (`RequestInputs`, 344)

| Method | Desktop main | Web App v1 | Notes |
|---|---|---|---|
| `accounts.commitEmail.set` | Computed in main | Hidden (`accounts`) | Main DesktopAccounts commit email |
| `accounts.signIn.cancel` | Computed in main | Hidden (`accounts`) | Main DesktopAccounts sign-in cancel |
| `accounts.signIn.device` | Computed in main | Hidden (`accounts`) | Main DesktopAccounts device-code sign-in |
| `accounts.signIn.start` | Computed in main | Hidden (`accounts`) | Main DesktopAccounts OAuth sign-in |
| `accounts.signOut` | Computed in main | Hidden (`accounts`) | Main DesktopAccounts sign-out |
| `accounts.workspace.set` | Computed in main | Hidden (`accounts`) | Main DesktopAccounts workspace binding |
| `app.menu` | Computed in main | Hidden (`nativeMenus`) | Windows titlebar native app menu popup |
| `aside.ask` | Daemon-forwarded | Forwarded over Relay | Daemon `aside.ask` |
| `aside.clear` | Daemon-forwarded | Forwarded over Relay | Daemon `aside.clear` |
| `aside.stop` | Daemon-forwarded | Forwarded over Relay | Daemon `aside.stop` |
| `attachments.clear` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `attachments.clear` |
| `attachments.setSettings` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `attachments.setSettings` |
| `attachments.settings` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `attachments.settings` |
| `attachments.stage` | Daemon-forwarded | Forwarded over Relay | Daemon blob offer + `attachments.stage` |
| `browser.activateTab` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.back` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.bringBack` | Computed in main | Hidden (`browser`) | Main Electron Browser window back to Output |
| `browser.cancelPick` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView picker cancel |
| `browser.closeTab` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.describe` | Computed in main | Hidden (`browser`) | Main Electron Browser window title and session |
| `browser.devtools` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.forget` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView session cleanup |
| `browser.forward` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.hide` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.listTabs` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.navigate` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.openTab` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.pick` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView element picker |
| `browser.popOut` | Computed in main | Hidden (`browser`) | Main Electron Browser window |
| `browser.reload` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.show` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView registry |
| `browser.working` | Computed in main | Hidden (`browser`) | Main Electron WebContentsView working badge state |
| `cache.flushed` | Computed in main | Browser-local | Browser-local cache flush acknowledgement |
| `cache.get` | Computed in main | Browser-local | Browser-local cached Host snapshots |
| `cache.put` | Computed in main | Browser-local | Browser-local cached Host snapshot write |
| `clientSettings.activity` | Computed in main | Browser-local | Browser-local active session activity no-op |
| `clientSettings.set` | Computed in main | Browser-local | Browser-stored Client Setting key/value + AppEvent |
| `clientSettings.undo` | Computed in main | Browser-local | Browser-local Client Settings undo no-op |
| `clipboard.write` | Computed in main | Browser-local | Browser navigator.clipboard.writeText |
| `clipboard.writeSecret` | Computed in main | Browser-local | Browser navigator.clipboard.writeText |
| `commandInstall.change` | Computed in main | Hidden (`machines`) | Main CLI symlink install/uninstall |
| `commandInstall.dismiss` | Computed in main | Hidden (`machines`) | Main CLI setup banner dismiss |
| `commandInstall.get` | Computed in main | Hidden (`machines`) | Main CLI symlink status on local machine |
| `computerUse.allowedApps.add` | Daemon-forwarded | Hidden (`computerUse`) | Daemon `computerUse.allowedApps.add` |
| `computerUse.disable` | Daemon-forwarded | Hidden (`computerUse`) | Daemon `computerUse.disable` |
| `computerUse.enable` | Daemon-forwarded | Hidden (`computerUse`) | Daemon `computerUse.enable` |
| `computerUse.openSetup` | Daemon-forwarded | Hidden (`computerUse`) | Daemon `computerUse.openSetup` |
| `computerUse.pickApp` | Computed in main | Hidden (`computerUse`) | Main native /Applications bundle picker |
| `computerUse.preview.latest` | Daemon-forwarded | Hidden (`computerUse`) | Daemon `computerUse.preview.latest` + blob take |
| `computerUse.removeAllowedApp` | Daemon-forwarded | Hidden (`computerUse`) | Daemon `computerUse.removeAllowedApp` |
| `computerUse.status` | Daemon-forwarded | Hidden (`computerUse`) | Daemon `computerUse.status` |
| `constellation.answer` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `constellation.answer` |
| `constellation.defaults.change` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `settings.set` (constellation.*) |
| `constellation.defaults.get` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `constellation.defaults.get` |
| `constellation.dispatch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `constellation.dispatch` |
| `constellation.logbook.note` | Daemon-forwarded | Forwarded over Relay | Daemon `constellation.logbook.note` |
| `constellation.loop` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `constellation.loop` |
| `constellation.message` | Daemon-forwarded | Forwarded over Relay | Daemon `constellation.message` |
| `constellation.plan` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `constellation.plan` |
| `constellation.review` | Daemon-forwarded | Forwarded over Relay | Daemon `constellation.review` |
| `constellation.set_state` | Daemon-forwarded | Forwarded over Relay | Daemon `constellation.set_state` |
| `constellation.stats` | Daemon-forwarded | Forwarded over Relay | Daemon `constellation.stats` (reported cost; estimates empty without main prices) |
| `constellation.status` | Daemon-forwarded | Forwarded over Relay | Daemon `constellation.status` |
| `constellation.worker.start` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `constellation.worker.start` |
| `continuity.markRead` | Daemon-forwarded | Forwarded over Relay | Daemon `continuity.markRead` |
| `continuity.saveDraft` | Daemon-forwarded | Forwarded over Relay | Daemon `continuity.saveDraft` |
| `crashPrompt.optOut` | Computed in main | Hidden (`clientTelemetry`) | Main crash prompt settings |
| `data.describe` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.describe` |
| `data.edits.commit` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.edits.commit` |
| `data.query` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.query` |
| `data.queryLog.page` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.queryLog.page` |
| `data.schemaDiff` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.schemaDiff` |
| `data.source.access` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.source.access` |
| `data.source.label` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.source.label` |
| `data.source.remove` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.source.remove` |
| `data.source.save` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.source.save` (Redacted password) |
| `data.source.saveFile` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.source.saveFile` |
| `dev.proofWorkspace` | Computed in main | Hidden (`machines`) | Dev-only local temp workspace for bench Harness |
| `developerMode.get` | Daemon-forwarded | Forwarded over Relay | Daemon `developerMode.get` |
| `developerMode.hosts` | Computed in main | Browser-local | Aggregated Developer Mode map across connected Relay Hosts |
| `developerMode.set` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `developerMode.set` |
| `developerMode.setWorkspace` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `developerMode.setWorkspace` |
| `devices.cancelLink` | Daemon-forwarded | Hidden (`accounts`) | Daemon `devices.cancelLink` |
| `devices.finishLink` | Computed in main | Hidden (`accounts`) | Main link await + fan-out `devices.add` |
| `devices.list` | Daemon-forwarded | Hidden (`accounts`) | Daemon `devices.list` |
| `devices.share` | Daemon-forwarded | Hidden (`accounts`) | Daemon `devices.add` |
| `devices.startLink` | Computed in main | Hidden (`accounts`) | Main multi-Host link envelope creation |
| `devices.thisDevice` | Computed in main | Hidden (`accounts`) | Main DesktopRelayDevice local keypair public keys |
| `devices.unlink` | Daemon-forwarded | Hidden (`accounts`) | Daemon `devices.unlink` |
| `diagnostics.export` | Computed in main | Hidden (`machines`) | Main zip export combining Host bundle + local crash log + save dialog |
| `dialog.pickFolder` | Computed in main | Hidden (`fileDialogs`) | Native OS folder picker dialog |
| `dispatch` | Daemon-forwarded | Forwarded over Relay | Daemon `dispatch` |
| `edit.run` | Computed in main | Hidden (`nativeMenus`) | Native Electron Edit menu action |
| `editor.publishDirty` | Computed in main | Hidden (`editor`) | Main quit-guard dirty Editor files list |
| `editor.savedAll` | Computed in main | Hidden (`editor`) | Main quit-guard save-all acknowledgement |
| `exposure.probe` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `exposure.probe` |
| `extensions.list` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `extensions.list` |
| `extensions.pair` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `extensions.pair` |
| `extensions.revoke` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `extensions.revoke` |
| `favicon.get` | Computed in main | Unsupported | Main asks the site over pinned HTTPS; a browser can't (ADR 0169) |
| `feedback.context` | Computed in main | Hidden (`clientTelemetry`) | Main feedback context (app version, diagnostics) |
| `feedback.send` | Computed in main | Hidden (`clientTelemetry`) | Main feedback sender to Polaris |
| `files.cancelSaveCopy` | Computed in main | Hidden (`fileDialogs`) | Main SaveCopies transfer cancel |
| `files.create` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.create` |
| `files.delete` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.delete` |
| `files.grep` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.grep` |
| `files.listDir` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.listDir` |
| `files.read` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.read` + blob take |
| `files.readVersioned` | Daemon-forwarded | Hidden (`editor`) | Daemon `files.readVersioned` + blob take |
| `files.rename` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.rename` |
| `files.revealSaved` | Computed in main | Hidden (`fileDialogs`) | Main native OS file manager reveal for saved copy |
| `files.saveCopy` | Computed in main | Hidden (`fileDialogs`) | Main native OS save dialog and local file transfer |
| `files.searchPaths` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.searchPaths` |
| `files.stat` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.stat` |
| `files.write` | Daemon-forwarded | Hidden (`editor`) | Daemon `files.write` |
| `git.blame` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.blame` |
| `git.diff` | Daemon-forwarded | Forwarded over Relay | Daemon `git.diff` + blob take |
| `git.discard` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.discard` |
| `git.init` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.init` |
| `git.log` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.log` |
| `git.show` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.show` + blob take |
| `git.stage` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.stage` |
| `git.status` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.status` |
| `git.unstage` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.unstage` |
| `github.accounts.remove` | Computed in main | Hidden (`github`) | Main GitHub account removal |
| `github.accounts.reorder` | Computed in main | Hidden (`github`) | Main GitHub account ordering |
| `github.bot.command` | Computed in main | Hidden (`github`) | Main GitHub bot command comment API |
| `github.branch.restore` | Computed in main | Hidden (`github`) | Main GitHub branch restore API |
| `github.checkouts.watch` | Computed in main | Hidden (`github`) | Main GitHub Review Checkout watcher |
| `github.files.setViewed` | Computed in main | Hidden (`github`) | Main GitHub PR file viewed state API |
| `github.hosts.add` | Computed in main | Hidden (`github`) | Main GitHub Enterprise host registration |
| `github.hosts.remove` | Computed in main | Hidden (`github`) | Main GitHub Enterprise host removal |
| `github.pull.actions` | Computed in main | Hidden (`github`) | Main GitHub PR mergeability & actions query |
| `github.pull.autoMerge` | Computed in main | Hidden (`github`) | Main GitHub PR auto-merge API |
| `github.pull.comment` | Computed in main | Hidden (`github`) | Main GitHub PR comment API |
| `github.pull.compare` | Computed in main | Hidden (`github`) | Main GitHub PR commit compare API |
| `github.pull.create` | Computed in main | Hidden (`github`) | Main GitHub PR creation API |
| `github.pull.detail` | Computed in main | Hidden (`github`) | Main GitHub PR detail GraphQL query |
| `github.pull.merge` | Computed in main | Hidden (`github`) | Main GitHub PR merge API |
| `github.pull.publishDescription` | Computed in main | Hidden (`github`) | Main GitHub PR body update API |
| `github.recheck` | Computed in main | Hidden (`github`) | Main GitHub repo access recheck |
| `github.refresh` | Computed in main | Hidden (`github`) | Main GitHub pull-request refresh |
| `github.review.addThread` | Computed in main | Hidden (`github`) | Main GitHub PR review thread API |
| `github.review.discard` | Computed in main | Hidden (`github`) | Main GitHub PR pending review discard API |
| `github.review.editComment` | Computed in main | Hidden (`github`) | Main GitHub PR comment edit API |
| `github.review.reply` | Computed in main | Hidden (`github`) | Main GitHub PR review reply API |
| `github.review.resolve` | Computed in main | Hidden (`github`) | Main GitHub PR thread resolve API |
| `github.review.submit` | Computed in main | Hidden (`github`) | Main GitHub PR review submit API |
| `github.reviewers.remove` | Computed in main | Hidden (`github`) | Main GitHub reviewer removal API |
| `github.reviewers.request` | Computed in main | Hidden (`github`) | Main GitHub reviewer request API |
| `github.reviewers.search` | Computed in main | Hidden (`github`) | Main GitHub reviewer autocomplete API |
| `github.routing.setOwner` | Computed in main | Hidden (`github`) | Main GitHub owner routing rule |
| `github.routing.setWorkspace` | Computed in main | Hidden (`github`) | Main GitHub workspace routing rule |
| `github.signIn.cancel` | Computed in main | Hidden (`github`) | Main GitHub device-flow cancel |
| `github.signIn.start` | Computed in main | Hidden (`github`) | Main GitHub device-flow OAuth + safeStorage |
| `github.watch` | Computed in main | Hidden (`github`) | Main GitHub pull-request watcher |
| `harness.availability` | Daemon-forwarded | Forwarded over Relay | Daemon `harness.availability` |
| `harness.commands` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `harness.commands` |
| `harness.models` | Daemon-forwarded | Forwarded over Relay | Daemon `harness.models` |
| `harness.spinnerVerbs` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `harness.spinnerVerbs` |
| `host.resources.declare` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `host.resources.declare` |
| `host.resources.get` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `host.resources.get` |
| `host.resources.release` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `host.resources.release` |
| `host.resources.remove` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `host.resources.remove` |
| `host.retryNow` | Computed in main | Browser-local | Triggers immediate reconnect on Relay Host connection |
| `host.workers.setCap` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `host.workers.setCap` |
| `images.read` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.read` + blob take + browser raster admission |
| `machines.add` | Computed in main | Hidden (`machines`) | Main Machines service add SSH/WSL Host |
| `machines.approve` | Computed in main | Hidden (`machines`) | Main Machines service SHA-256 install approval |
| `machines.check` | Computed in main | Hidden (`machines`) | Main Machines service probe & install plan |
| `machines.dismiss` | Computed in main | Hidden (`machines`) | Main Machines service install dismiss |
| `machines.openSsh` | Computed in main | Hidden (`machines`) | Main OS terminal launch with ssh <alias> |
| `machines.remove` | Computed in main | Hidden (`machines`) | Main Machines service remove Host |
| `machines.restartDaemon` | Computed in main | Hidden (`machines`) | Main Machines service restart Daemon |
| `machines.restartPreview` | Computed in main | Hidden (`machines`) | Main Machines service restart preview |
| `machines.setDaemonUpdateOverride` | Computed in main | Hidden (`machines`) | Main Machines service per-Host upgrade override |
| `machines.setKeepDaemonsUpToDate` | Computed in main | Hidden (`machines`) | Main Machines service auto-upgrade setting |
| `machines.setLocalEnabled` | Computed in main | Hidden (`machines`) | Main Machines service toggle local Host |
| `machines.sshAliases` | Computed in main | Hidden (`machines`) | Main ~/.ssh/config alias parser |
| `machines.startDaemon` | Computed in main | Hidden (`machines`) | Main Machines service start Daemon |
| `machines.takeOverTask` | Computed in main | Hidden (`machines`) | Main Machines service Windows task takeover |
| `machines.update` | Computed in main | Hidden (`machines`) | Main Machines service update Host settings |
| `machines.updateDaemon` | Computed in main | Hidden (`machines`) | Main Machines service Daemon upgrade |
| `machines.wslDistros` | Computed in main | Hidden (`machines`) | Main Windows WSL distro probe |
| `media.open` | Computed in main | Hidden (`editor`) | Main app:// media streaming URL for Editor viewer |
| `media.revoke` | Computed in main | Hidden (`editor`) | Main app:// media URL revocation |
| `memory.enabled` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.get` (sharedMemory.enabled) |
| `memory.forget` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `memory.forget` |
| `memory.preview` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `memory.preview` |
| `memory.read` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `memory.read` |
| `memory.revise` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `memory.revise` |
| `memory.search` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `memory.search` |
| `memory.setEnabled` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.set` (sharedMemory.enabled) |
| `needsYou.publish` | Computed in main | Browser-local | Browser-local Needs You count (document title / no-op) |
| `onboarding.found` | Computed in main | Hidden (`machines`) | Local ~/.ssh/config scan + Desktop version |
| `onboarding.welcomeSeen` | Computed in main | Browser-local | Browser-local welcomeSeen flag |
| `origins.match` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `origins.match` |
| `prediction.clientEndpoints.get` | Computed in main | Hidden (`prediction`) | Main PredictionSettings client endpoints |
| `prediction.clientEndpoints.set` | Computed in main | Hidden (`prediction`) | Main PredictionSettings client endpoints write |
| `prediction.discoveryShown` | Computed in main | Hidden (`prediction`) | Main PredictionBridge discovery state |
| `prediction.enabled.get` | Computed in main | Hidden (`prediction`) | Main PredictionBridge enabled state |
| `prediction.enabled.set` | Computed in main | Hidden (`prediction`) | Main PredictionBridge enabled toggle |
| `prediction.inspect` | Computed in main | Hidden (`prediction`) | Main PredictionBridge host inspection |
| `prediction.managed` | Computed in main | Hidden (`prediction`) | Main PredictionBridge managed server action |
| `prediction.metrics` | Computed in main | Hidden (`prediction`) | Main PredictionOutcomes metrics log |
| `prediction.modelsDir.choose` | Computed in main | Hidden (`prediction`) | Main native folder picker for model directory |
| `prediction.outcomes.clear` | Computed in main | Hidden (`prediction`) | Main PredictionOutcomes log clear |
| `prediction.release` | Computed in main | Hidden (`prediction`) | Main PredictionBridge workspace release |
| `prediction.resources.get` | Computed in main | Hidden (`prediction`) | Main local model-server memory probe |
| `prediction.server` | Computed in main | Hidden (`prediction`) | Main PredictionBridge model server action |
| `prediction.settings.get` | Computed in main | Hidden (`prediction`) | Main PredictionSettings per-host read |
| `prediction.settings.set` | Computed in main | Hidden (`prediction`) | Main PredictionSettings per-host write |
| `prediction.target` | Computed in main | Hidden (`prediction`) | Main PredictionBridge target lookup |
| `profiles.attach` | Daemon-forwarded | Forwarded over Relay | Daemon `profiles.attach` |
| `profiles.get` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `profiles.get` |
| `profiles.restartWithProfiling` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `profiles.restartWithProfiling` |
| `relayRoute.disable` | Daemon-forwarded | Hidden (`accounts`) | Daemon `relayRoute.disable` |
| `relayRoute.enable` | Daemon-forwarded | Hidden (`accounts`) | Daemon `relayRoute.enable` |
| `relayRoute.setUrl` | Daemon-forwarded | Hidden (`accounts`) | Daemon `relayRoute.setUrl` |
| `relayRoute.status` | Daemon-forwarded | Hidden (`accounts`) | Daemon `relayRoute.status` |
| `remoteAccess.disable` | Daemon-forwarded | Hidden (`machines`) | Daemon `remoteAccess.disable` |
| `remoteAccess.enable` | Daemon-forwarded | Hidden (`machines`) | Daemon `remoteAccess.enable` |
| `remoteAccess.status` | Daemon-forwarded | Hidden (`machines`) | Daemon `remoteAccess.status` |
| `remoteAgents.disable` | Computed in main | Hidden (`machines`) | Main DesktopAccounts Gateway deregistration + Daemon `remoteAgents.disable` |
| `remoteAgents.enable` | Computed in main | Hidden (`machines`) | Main DesktopAccounts Gateway registration + Daemon `remoteAgents.enable` |
| `remoteAgents.revoke` | Computed in main | Hidden (`machines`) | Main DesktopAccounts removes the agent through the Gateway; the Daemon is only read |
| `remoteAgents.setGrant` | Daemon-forwarded | Hidden (`machines`) | Daemon `remoteAgents.setGrant`, enriched in main with the Account's agent ids |
| `remoteAgents.status` | Daemon-forwarded | Hidden (`machines`) | Daemon `remoteAgents.status`, enriched in main with the Account's agent ids |
| `requests.curl.format` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `requests.curl.format` |
| `requests.curl.parse` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `requests.curl.parse` |
| `requests.save` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `requests.save` |
| `requests.send` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `requests.send` |
| `requests.send.get` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `requests.send.get` |
| `requests.sendLog.page` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `requests.sendLog.page` |
| `requests.variables` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `requests.variables` |
| `review.askFinding` | Daemon-forwarded | Forwarded over Relay | Daemon `review.askFinding` |
| `review.reviewerSettings` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `review.reviewerSettings` |
| `review.riskSummary` | Daemon-forwarded | Forwarded over Relay | Daemon `review.riskSummary` |
| `review.runRiskSummary` | Daemon-forwarded | Forwarded over Relay | Daemon `review.runRiskSummary` |
| `review.runWalkthrough` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `review.runWalkthrough` |
| `review.setReviewerSettings` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `review.setReviewerSettings` |
| `review.stopWalkthrough` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `review.stopWalkthrough` |
| `review.verdicts` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `review.verdicts` |
| `schedules.cancel` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `schedules.cancel` |
| `schedules.change` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `schedules.change` |
| `schedules.create` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `schedules.create` |
| `schedules.hostSettings` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.get` (schedules) |
| `schedules.list` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `schedules.list` |
| `schedules.pause` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `schedules.pause` |
| `schedules.readTime` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `schedules.readTime` |
| `schedules.resume` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `schedules.resume` |
| `schedules.runNow` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `schedules.runNow` |
| `schedules.setAgentLimit` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.set` (schedules.agentLimit) |
| `schedules.setTimeReader` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.set` (schedules.timeReader) |
| `secret.provide` | Daemon-forwarded | Forwarded over Relay | Daemon `secret.provide` (Redacted) |
| `selfTraces.state` | Computed in main | Browser-local | Browser-local Self-Traces state (disabled) |
| `session.acceptPlan` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `session.acceptPlan` |
| `session.commitAccepted` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `session.commitAccepted` |
| `session.draftAccept` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `session.draftAccept` |
| `session.pushAccepted` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `session.pushAccepted` |
| `session.terminalCommand` | Daemon-forwarded | Hidden (`terminal`) | Daemon `session.terminalCommand` |
| `session.turns` | Daemon-forwarded | Forwarded over Relay | Daemon `session.turns` |
| `sessions.autoArchive` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `sessions.autoArchive` |
| `sessions.idleCompaction` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `sessions.idleCompaction` |
| `sessions.setAutoArchive` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `sessions.setAutoArchive` |
| `sessions.setIdleCompaction` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `sessions.setIdleCompaction` |
| `sessions.setSuggestedReplies` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `sessions.setSuggestedReplies` |
| `sessions.setVisuals` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `sessions.setVisuals` |
| `sessions.suggestedReplies` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `sessions.suggestedReplies` |
| `sessions.visuals` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `sessions.visuals` |
| `settings.get` | Computed in main | Browser-local | Browser-stored Client Settings snapshot |
| `settings.getSessionDefaults` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.get` (sessions.defaults) |
| `settings.setAppearance` | Computed in main | Browser-local | Browser-stored appearance patch + AppEvent |
| `settings.setDensity` | Computed in main | Browser-local | Browser-stored density setting + AppEvent |
| `settings.setProductTelemetry` | Computed in main | Browser-local | Browser-stored Product Telemetry setting + AppEvent |
| `settings.setSessionDefault` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.set` (sessions.defaults.<harness>.*) |
| `settings.setSessions` | Computed in main | Browser-local | Browser-stored session preferences + AppEvent |
| `settings.setTheme` | Computed in main | Browser-local | Browser-stored theme setting + AppEvent |
| `sharing.invite.accept` | Computed in main | Hidden (`accounts`) | Main DesktopSharing accept Invite |
| `sharing.invite.decline` | Computed in main | Hidden (`accounts`) | Main DesktopSharing decline Invite |
| `sharing.invites.refresh` | Computed in main | Hidden (`accounts`) | Main DesktopSharing refresh Invites |
| `sharing.list` | Computed in main | Hidden (`accounts`) | Main DesktopSharing list Shares |
| `sharing.renew` | Computed in main | Hidden (`accounts`) | Main DesktopSharing renew Share |
| `sharing.revoke` | Computed in main | Hidden (`accounts`) | Main DesktopSharing revoke Share |
| `sharing.setRole` | Computed in main | Hidden (`accounts`) | Main DesktopSharing change Share role |
| `sharing.share` | Computed in main | Hidden (`accounts`) | Main DesktopSharing create Share + Invite |
| `sharing.sharedSessions` | Computed in main | Hidden (`accounts`) | Main DesktopSharing list shared sessions |
| `shell.openExternal` | Computed in main | Browser-local | Validated http/https window.open(_, _blank, noopener) |
| `shell.revealInFinder` | Computed in main | Hidden (`fileDialogs`) | Local/WSL Finder or Explorer reveal |
| `simulator.boot` | Daemon-forwarded | Hidden (`simulator`) | Daemon `simulator.boot` |
| `simulator.restart` | Daemon-forwarded | Hidden (`simulator`) | Daemon `simulator.restart` |
| `simulator.send` | Computed in main | Hidden (`simulator`) | Main Simulator hub WebSocket input forwarder |
| `simulator.shutdown` | Daemon-forwarded | Hidden (`simulator`) | Daemon `simulator.shutdown` |
| `telemetry.client.installationIds` | Computed in main | Unsupported | Main Desktop ClientTelemetry installation IDs |
| `telemetry.client.lastReport` | Computed in main | Unsupported | Main Desktop ClientTelemetry last report |
| `telemetry.client.record` | Computed in main | Unsupported | Main Desktop ClientTelemetry renderer metrics sink |
| `telemetry.client.resetInstallationIds` | Computed in main | Unsupported | Main Desktop ClientTelemetry installation ID reset |
| `telemetry.client.status` | Computed in main | Unsupported | Main Desktop ClientTelemetry status |
| `telemetry.hostSetting` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.get` (productTelemetry) |
| `telemetry.installationIds` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `telemetry.installationIds` |
| `telemetry.lastReport` | Daemon-forwarded | Forwarded over Relay | Daemon `telemetry.lastReport` |
| `telemetry.resetInstallationIds` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `telemetry.resetInstallationIds` |
| `telemetry.setHostSetting` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.set` (productTelemetry) |
| `telemetry.status` | Daemon-forwarded | Forwarded over Relay | Daemon `telemetry.status` |
| `terminal.close` | Daemon-forwarded | Hidden (`terminal`) | Daemon `terminal.close` |
| `terminal.completionGenerate` | Daemon-forwarded | Hidden (`terminal`) | Daemon `terminal.completionGenerate` |
| `terminal.input` | Daemon-forwarded | Hidden (`terminal`) | Daemon `terminal.input` |
| `terminal.open` | Daemon-forwarded | Hidden (`terminal`) | Daemon `terminal.open` |
| `terminal.resize` | Daemon-forwarded | Hidden (`terminal`) | Daemon `terminal.resize` |
| `terminal.setShellIntegration` | Daemon-forwarded | Hidden (`terminal`) | Daemon `settings.set` (terminal.shellIntegration) |
| `terminal.shellIntegration` | Daemon-forwarded | Hidden (`terminal`) | Daemon `settings.get` (terminal.shellIntegration) |
| `traces.compare` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `traces.compare` |
| `traces.get` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `traces.get` |
| `traces.installSkill` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `traces.installSkill` |
| `traces.setSettings` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `traces.setSettings` |
| `traces.settings` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `traces.settings` |
| `traces.span` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `traces.span` |
| `updates.check` | Computed in main | Hidden (`updates`) | Main Electron app update check |
| `updates.get` | Computed in main | Hidden (`updates`) | Main Electron app auto-updater state |
| `updates.restart` | Computed in main | Hidden (`updates`) | Main Electron quit-and-install restart |
| `updates.setAutomatic` | Computed in main | Hidden (`updates`) | Main Electron auto-update setting |
| `updates.setChannel` | Computed in main | Hidden (`updates`) | Main Electron Stable/Nightly channel |
| `updates.showInFinder` | Computed in main | Hidden (`updates`) | Main Finder/Explorer reveal of downloaded app |
| `usage.codexbar` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.get` (usage.codexbar) |
| `usage.planLimitTools` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.get` (usage.planLimitTools) |
| `usage.query` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `usage.query` (reported cost; estimates empty without main prices) |
| `usage.setCodexbar` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.set` (usage.codexbar) |
| `usage.setPlanLimitTools` | Daemon-forwarded | Forwarded over Relay | Daemon `settings.set` (usage.planLimitTools) |
| `userAccess.allow` | Daemon-forwarded | Hidden (`accounts`) | Daemon `userAccess.allow` (Web App never holds User access per ADR 0148) |
| `userAccess.deny` | Daemon-forwarded | Hidden (`accounts`) | Daemon `userAccess.deny` (Web App never holds User access per ADR 0148) |
| `userAccess.revoke` | Daemon-forwarded | Hidden (`accounts`) | Daemon `userAccess.revoke` (Web App never holds User access per ADR 0148) |
| `visualization.serve` | Computed in main | Hidden (`visualizationFrames`) | Main frame server; the Web App's CSP leaves srcdoc frames inert, so cards say Desktop App |
| `voice.setKey` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `voice.setKey` (Redacted) |
| `voice.settings` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `voice.settings` |
| `vulnerabilities.books` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `vulnerabilities.books` |
| `vulnerabilities.dismiss` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `vulnerabilities.dismiss` |
| `vulnerabilities.reopen` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `vulnerabilities.reopen` |
| `webAppAccess.acknowledge` | Computed in main | Hidden (`accounts`) | Desktop App announcement acknowledgement |
| `webAppAccess.approveRecovery` | Computed in main | Hidden (`accounts`) | Desktop App passkey recovery approval |
| `webAppAccess.cancelEnable` | Computed in main | Hidden (`accounts`) | Desktop App Host binding cancel |
| `webAppAccess.disable` | Computed in main | Hidden (`accounts`) | Desktop App Host unbinding |
| `webAppAccess.enable` | Computed in main | Hidden (`accounts`) | Desktop App Account selection and Host binding |
| `webAppAccess.finishEnable` | Computed in main | Hidden (`accounts`) | Desktop App Host binding passkey approval |
| `webAppAccess.status` | Computed in main | Hidden (`accounts`) | Desktop App Account and Host status |

## Subscriptions (`SubscriptionInputs`, 53)

| Kind | Desktop main | Web App v1 | Notes |
|---|---|---|---|
| `accounts` | Computed in main | Hidden (`accounts`) | Main DesktopAccounts store |
| `browser.tabs` | Computed in main | Hidden (`browser`) | Main Electron Browser registry event stream |
| `browser.window` | Computed in main | Hidden (`browser`) | Main Electron Browser window's own state |
| `browser.windows` | Computed in main | Hidden (`browser`) | Main Electron popped-out Browser sessions |
| `commit.suggestMessage` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `commit.suggestMessage` |
| `computerUse.preview.watch` | Daemon-forwarded | Hidden (`computerUse`) | Daemon `computerUse.preview.watch` + blob take |
| `computerUse.watch` | Daemon-forwarded | Hidden (`computerUse`) | Daemon `computerUse.watch` |
| `constellation` | Daemon-forwarded | Forwarded over Relay | Daemon `constellation.subscribe` |
| `constellation.logbook` | Daemon-forwarded | Forwarded over Relay | Daemon `constellation.logbook.subscribe` |
| `continuity` | Daemon-forwarded | Forwarded over Relay | Daemon `continuity.watch` |
| `data.query.stream` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.query.stream` |
| `data.queryLog.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.queryLog.watch` |
| `data.sources.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `data.sources.watch` |
| `devices.watch` | Daemon-forwarded | Hidden (`accounts`) | Daemon `devices.watch` |
| `exposure.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `exposure.watch` |
| `files.saveCopyEvents` | Computed in main | Hidden (`fileDialogs`) | Main SaveCopies local transfer progress stream |
| `files.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.watch` |
| `files.watchFile` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `files.watchFile` |
| `git.commit` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.commit` |
| `git.sync` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.sync` |
| `git.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `git.watch` |
| `github.accounts` | Computed in main | Hidden (`github`) | Main GitHub accounts store |
| `github.checkouts` | Computed in main | Hidden (`github`) | Main GitHub Review Checkouts store |
| `github.details` | Computed in main | Hidden (`github`) | Main GitHub PR details store |
| `github.pulls` | Computed in main | Hidden (`github`) | Main GitHub pull requests store |
| `harness.availability` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `harness.watchAvailability` |
| `host` | Daemon-forwarded | Forwarded over Relay | Resumable Daemon `subscribeHost` (`@polaris/client/resume`) |
| `host.stats` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `host.stats.watch` (empty on older Daemons) |
| `hosts` | Computed in main | Browser-local | Web App Relay Host list + Connection States |
| `inline.propose` | Daemon-forwarded | Hidden (`editor`) | Daemon `inline.propose` |
| `machines` | Computed in main | Hidden (`machines`) | Main Machines service SSH/WSL settings + install flow |
| `plan-limits` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `usage.watch` filtered to PlanLimitChanged |
| `prediction.complete` | Computed in main | Hidden (`prediction`) | Main PredictionBridge completion stream |
| `prediction.edit` | Computed in main | Hidden (`prediction`) | Main PredictionBridge edit-prediction stream |
| `prediction.managed.watch` | Computed in main | Hidden (`prediction`) | Main PredictionBridge managed server status |
| `profiles.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `profiles.watch` |
| `requests.sendLog.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `requests.sendLog.watch` |
| `requests.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `requests.watch` |
| `review.watchRiskSummary` | Daemon-forwarded | Forwarded over Relay | Daemon `review.watchRiskSummary` |
| `session` | Daemon-forwarded | Forwarded over Relay | Resumable Daemon `subscribeSession` (`@polaris/client/resume`) |
| `sharing.presence` | Computed in main | Hidden (`accounts`) | Main DesktopSharing session presence stream |
| `sharing.withMe` | Computed in main | Hidden (`accounts`) | Main DesktopSharing incoming Shares store |
| `simulator.attach` | Daemon-forwarded | Hidden (`simulator`) | Daemon `simulator.attach` |
| `simulator.sessionFeed` | Daemon-forwarded | Hidden (`simulator`) | Daemon `simulator.sessionFeed` |
| `simulator.socket` | Computed in main | Hidden (`simulator`) | Main Simulator hub WebSocket input tunnel |
| `simulator.video` | Computed in main | Hidden (`simulator`) | Main Simulator hub video stream tunnel |
| `simulator.watch` | Daemon-forwarded | Hidden (`simulator`) | Daemon `simulator.watch` |
| `terminal` | Daemon-forwarded | Hidden (`terminal`) | Daemon `terminal.attach` blob stream |
| `traces.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `traces.watch` |
| `usage` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `usage.watch` |
| `userAccess.watch` | Daemon-forwarded | Hidden (`accounts`) | Daemon `userAccess.watch` |
| `vulnerabilities.watch` | Daemon-forwarded | Hidden (`localHostRpcs`) | Daemon `vulnerabilities.watch` |
| `webAppAccess.announcements` | Computed in main | Hidden (`accounts`) | Desktop App browser and passkey notices |

## Optional `PolarisApi.languages` (omitted in Web App v1; hidden by `editor`)

Requests (44, Daemon-forwarded in Desktop main, hidden in Web App v1):
`languages.availability`, `languages.cancel`, `languages.catalog`, `languages.context.acquire`, `languages.context.configure`, `languages.context.release`, `languages.context.restart`, `languages.discover`, `languages.document.acknowledge`, `languages.document.sync`, `languages.edit.decide`, `languages.edit.prepare`, `languages.format`, `languages.format.project`, `languages.host.processBudget.get`, `languages.host.processBudget.set`, `languages.host.state`, `languages.identity.get`, `languages.install`, `languages.install.cancel`, `languages.operation.get`, `languages.operation.recover`, `languages.preview.external`, `languages.preview.media`, `languages.preview.policy.get`, `languages.preview.policy.set`, `languages.progress.cancel`, `languages.python.interpreters`, `languages.python.select`, `languages.request`, `languages.server.respond`, `languages.server.restart`, `languages.settings.get`, `languages.settings.set`, `languages.sql.dialect.get`, `languages.sql.dialect.select`, `languages.tree.edit.decide`, `languages.tree.operation.get`, `languages.tree.operation.recover`, `languages.trust.change`, `languages.trust.get`, `languages.trust.inspect`, `languages.trust.set`, `languages.workspace.restart`

Subscriptions (5, Daemon-forwarded in Desktop main, hidden in Web App v1):
`languages.availability.watch`, `languages.context.watch`, `languages.host.state.watch`, `languages.install.watch`, `languages.log.watch`
