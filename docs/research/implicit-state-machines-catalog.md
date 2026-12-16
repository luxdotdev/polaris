# Implicit state machines in the UI: the catalog (ENG-1521)

Every finding from the survey described in [implicit-state-machines.md](implicit-state-machines.md), at base `9b7d7969b`. Read that file first: it says what counts, how the survey ran and what to do about it.

Each entry gives the surface, the component, where it is, the values that jointly decide the view, the states the code intends, the combinations nothing rules out, and what tests exist. **Kind** is `derived` (the view is a pure function of current inputs) or `temporal` (order or history matters). **Size** is the effort to make it explicit: S under about 50 changed lines, M one component and its hook, L several files.

**Traced bug** is a surveyor's claim, from reading code, that a wrong render or a lost or repeated action is reachable today. None was run in the app. Four were confirmed by a second read and say so; treat the rest as leads.

257 findings: 35 high, 136 medium, 86 low.

## Areas

| Area | Findings | High | Medium | Low |
|---|---|---|---|---|
| [Mobile App](#mobile-app) | 41 | 9 | 18 | 14 |
| [Desktop App · session](#desktop-app--session) | 33 | 3 | 18 | 12 |
| [Desktop App · editor](#desktop-app--editor) | 26 | 3 | 15 | 8 |
| [Desktop App · review](#desktop-app--review) | 19 | 3 | 13 | 3 |
| [Desktop App · data](#desktop-app--data) | 14 | 2 | 7 | 5 |
| [Desktop App · constellation](#desktop-app--constellation) | 11 | 2 | 7 | 2 |
| [Desktop App · vulnerabilities](#desktop-app--vulnerabilities) | 3 | 2 | 1 | 0 |
| [Desktop App · traces](#desktop-app--traces) | 13 | 1 | 5 | 7 |
| [Desktop App · machines](#desktop-app--machines) | 10 | 1 | 3 | 6 |
| [Desktop App · terminal](#desktop-app--terminal) | 5 | 1 | 1 | 3 |
| [Desktop App · requests](#desktop-app--requests) | 4 | 1 | 2 | 1 |
| [Desktop App · exposure](#desktop-app--exposure) | 3 | 1 | 1 | 1 |
| [Design system (`packages/ui`)](#design-system-packagesui) | 3 | 1 | 1 | 1 |
| [Desktop App · risk](#desktop-app--risk) | 2 | 1 | 1 | 0 |
| [Desktop App · simulator](#desktop-app--simulator) | 2 | 1 | 1 | 0 |
| [Desktop App · accept](#desktop-app--accept) | 1 | 1 | 0 | 0 |
| [Desktop App · editor-inline](#desktop-app--editor-inline) | 1 | 1 | 0 | 0 |
| [Desktop App · extensions](#desktop-app--extensions) | 1 | 1 | 0 | 0 |
| [Desktop App · settings](#desktop-app--settings) | 27 | 0 | 12 | 15 |
| [Desktop App · comments](#desktop-app--comments) | 5 | 0 | 4 | 1 |
| [Desktop App · shell](#desktop-app--shell) | 5 | 0 | 4 | 1 |
| [Desktop App · harness](#desktop-app--harness) | 3 | 0 | 3 | 0 |
| [Desktop App · needs-you](#desktop-app--needs-you) | 3 | 0 | 3 | 0 |
| [Desktop App · pulls](#desktop-app--pulls) | 3 | 0 | 1 | 2 |
| [Desktop App · sharing](#desktop-app--sharing) | 3 | 0 | 3 | 0 |
| [Desktop App · attachments](#desktop-app--attachments) | 2 | 0 | 1 | 1 |
| [Desktop App · editor-finder](#desktop-app--editor-finder) | 2 | 0 | 2 | 0 |
| [Desktop App · browser](#desktop-app--browser) | 1 | 0 | 1 | 0 |
| [Desktop App · command-install](#desktop-app--command-install) | 1 | 0 | 1 | 0 |
| [Desktop App · composer](#desktop-app--composer) | 1 | 0 | 1 | 0 |
| [Desktop App · computer-use](#desktop-app--computer-use) | 1 | 0 | 0 | 1 |
| [Desktop App · devices](#desktop-app--devices) | 1 | 0 | 1 | 0 |
| [Desktop App · empty](#desktop-app--empty) | 1 | 0 | 1 | 0 |
| [Desktop App · onboarding](#desktop-app--onboarding) | 1 | 0 | 1 | 0 |
| [Desktop App · open-folder](#desktop-app--open-folder) | 1 | 0 | 1 | 0 |
| [Desktop App · sessions](#desktop-app--sessions) | 1 | 0 | 0 | 1 |
| [Desktop App · userAccess](#desktop-app--useraccess) | 1 | 0 | 1 | 0 |
| [Desktop App · routes](#desktop-app--routes) | 1 | 0 | 1 | 0 |
| [Desktop App · store](#desktop-app--store) | 1 | 0 | 0 | 1 |

## Mobile App

### 17-5 · Thread and New agent session composer → attachments

**High** · derived · size M · product-of-flags, split-decision, sequence-in-flags

- **Component:** `useAttachments / attachmentStore`
- **Where:** `apps/mobile/src/composer/useAttachments.ts:40`, `apps/mobile/src/composer/useAttachments.ts:71`, `apps/mobile/src/composer/useAttachments.ts:79`, `apps/mobile/src/composer/useAttachments.ts:80`, `apps/mobile/src/composer/useAttachments.ts:81`
- **Decided by:**
  - `able` (target !== null && live capabilities include attachments.stage): false|true
  - `live` (useLiveHost(connection)): null|LiveHost
  - `chip.status` (attachmentStore): staging|staged|failed
  - `chip.attachment` (attachmentStore): null|Attachment
  - `chip.failure` (attachmentStore): null|string
  - `store` (useMemo keyed by Host:Workspace:session): null|store
- **Intended states:** no Attach (Host can't stage), no chips, staging, staged, failed chip
- **Raw combinations:** 96
- **Unguarded:**
  - able=false with staged chips in the store (the Host went away): input is null so the chips and Attach vanish, ids is empty, staging is false and submission() returns NOTHING; a Send or Queue made now carries no attachments and its done() removes nothing, so the chips come back on reconnect
  - able=false with a chip still staging: `staging` reports false, so Send no longer waits for it
  - chip.status / attachment / failure are three fields: staged with attachment null, or failed with failure null, are representable (submission() filters on attachment, the caption on status)
  - the capability and the store are decided separately (live vs target): the store keeps accepting restore() while input is null
- **Arrives asynchronously:** attachments.stage per pick; Connection State (live); picker result
- **Traced bug (not run):** Stage a file in a thread, lose the Host (live=null → able=false), press Send: ThreadScreen.tsx:618 takes attachments.submission() = NOTHING, the controller queues the Turn for reconnect without the file, sent.done() is a no-op, and the staged chip reappears in the composer once the Host is back.
- **Tests:** apps/mobile/src/composer/attach.test.ts covers the store; the hook's `able` gating has none

### 17-6 · Composer → model sheet (Harness, Model, effort, permissions, Fork)

**High** · temporal · size M · product-of-flags, sequence-in-flags, sibling-conditionals

- **Component:** `useModelSheet / ModelSheet / ModelControl`
- **Where:** `apps/mobile/src/composer/useModelSheet.ts:91`, `apps/mobile/src/composer/useModelSheet.ts:105`, `apps/mobile/src/composer/useModelSheet.ts:112`, `apps/mobile/src/composer/useModelSheet.ts:128`, `apps/mobile/src/composer/useModelSheet.ts:142`
- **Decided by:**
  - `listed.models` (useState in useModels, filled by harness.models): [] (not asked | loading | failed | harness lists none)|models
  - `listed.switchesModel` (same reply; false until it lands): false|true
  - `modelsFor cache` (composer/modelNames.ts, app lifetime): miss|hit
  - `change.kind` (modelChange(switchesModel, capabilities, turnInFlight, hasFinishedTurn)): set|fork|blocked
  - `error` (useState, set by a failed dispatch, cleared by the next send): null|string
  - `open` (useState): false|true
  - `connection` (ModelSheetContext (null while the Host reconnects)): null|HostConnection
  - `harness options` (useState in useHarnesses, asked when open): [] (loading | failed | none)|options
  - `dispatch in flight` (not held anywhere): no|yes
- **Intended states:** closed, loading models, models listed: set, models listed: fork, blocked (turn working / can't switch), harness lists no models, change pending, change failed
- **Raw combinations:** 1152
- **Unguarded:**
  - models from the cache with listed.switchesModel still false (reply not landed, or harness.models failed and the catch swallowed it): change.kind is fork (or blocked), so the note says the Harness can't switch and a Model tap sends ForkSession instead of SetModel
  - models empty because the read is in flight or failed: the Model section says '… this harness doesn't list its models', the copy for a Harness that answered with none
  - a dispatch in flight is not a state: every Option stays enabled, so a second tap on a Fork target sends a second ForkSession with a new session id and pushes a second thread; a second Model tap sends a second SetModel
  - error non-null after the sheet closes and reopens: 'Couldn't change it. Try again.' still shows, under Model, whichever of model, permission or fork failed
  - open=true with connection=null (Host lost while open): the chip can't reopen it but the sheet stays, every pick returns false silently and no line says the Host is away
  - forkTo empty while harness.availability loads or after it failed: indistinguishable from 'no other Harness'
- **Arrives asynchronously:** harness.models reply; harness.availability reply; dispatch of SetModel / SetPermissionMode / ForkSession; Connection State
- **Traced bug (not run):** A thread whose Harness's Models are in the modelNames cache (a session started from New agent session) on a Host where harness.models is slow or fails: useModels keeps {models: [], switchesModel: false}, modelsFor serves the cached list, modelChange returns fork when the Host has session.fork and a Turn finished, and pickModel (useModelSheet.ts:209-212) forks the session on a Harness that could have switched. Separately, tapping a Fork target twice before the first dispatch resolves runs fork() twice (no in-flight guard): two sessions, two pushes.
- **Tests:** apps/mobile/src/composer/modelSheet.test.ts and modelNames.test.ts cover the pure decisions; the hook's loading, error and in-flight handling has none

### 18-1 · Home needs you hero card and the needs you inbox sheet: answering an approval or question in place

**High** · temporal · size M · sequence-in-flags, product-of-flags, split-decision

- **Component:** `ApprovalActions (useSend, Permission, Question, ComputerUse) under NeedsYouCard`
- **Where:** `apps/mobile/src/home/ui/ApprovalActions.tsx:38`, `apps/mobile/src/home/ui/ApprovalActions.tsx:106`, `apps/mobile/src/home/ui/ApprovalActions.tsx:183`, `apps/mobile/src/home/ui/ApprovalActions.tsx:195`, `apps/mobile/src/home/ui/NeedsYouCard.tsx:74`
- **Decided by:**
  - `sending.kind` (useState in useSend, one per mounted card): idle|sending|failed
  - `replying` (useState in Question): true|false
  - `enabled (!item.stale)` (prop from the Host Connection State via buildHome): true|false
  - `item.approval` (Host feed fold (pendingApprovals), keyed by session not by request id): null|request A|a later request B
- **Intended states:** answerable, sending, answered (card leaves when the feed drops the request), failed, retry, Host away: shown, not answerable, typing a reply
- **Raw combinations:** 36
- **Unguarded:**
  - failed for request A, then the feed swaps in request B for the same agent session: the card is keyed by host/session (HomeScreen.tsx:299, InboxSheet.tsx:89), so 'Couldn't send. Try again.' shows under B, which was never answered
  - onReply resolved (sending -> idle) but the feed has not yet removed the request: Approve / Always here / Deny are live again on an already-answered request, so a second, different answer can be sent
  - replying=true with enabled=false (Host drops while the reply field is open): ReplyField ignores `live` and still submits
  - replying=true carried to the next question of the same session: the new question opens with the reply field instead of its choices
  - question reply fails: the field was closed before the send (setReplying(false) then send), so the typed answer is gone and only 'Couldn't send. Try again.' remains
- **Arrives asynchronously:** onReply (host.run respond RPC) resolving or rejecting; Host feed ApprovalRequested / ApprovalResolved / ApprovalWithdrawn changing item.approval; Connection State changing item.stale
- **Traced bug (not run):** Stale failure on the next request: answer request A on a card while the reply rejects (Host drops mid-send, or NeedsYouCard's 'host gone' rejection) -> useSend sets failed; A is then resolved elsewhere and the same agent session raises request B of the same kind -> the same Permission/Question instance (key = host/session, no key on approval.id) renders B with 'Couldn't send. Try again.'
- **Tests:** none found for useSend/ApprovalActions/NeedsYouCard (home/model/lines.test.ts and respond are model-level only)

### 18-2 · Home: empty, loading and unreachable states

**High** · derived · size M · product-of-flags, split-decision

- **Component:** `buildHome/emptyOf with homeHostsOf (rendered by HomeScreen, Header, EmptyHome)`
- **Where:** `apps/mobile/src/home/model/home.ts:264`, `apps/mobile/src/home/model/home.ts:275`, `apps/mobile/src/home/feed/useFollowedHosts.ts:49`, `apps/mobile/src/home/HomeScreen.tsx:484`, `apps/mobile/src/home/ui/Header.tsx:113`
- **Decided by:**
  - `hosts.length` (followed Hosts): 0|1+
  - `host.connection (per Host, after useSettledHosts grace)` (HostConnection status): connected|reconnecting|needs-attention|offline
  - `host.followed.seen (per Host)` (followHost feed): true|false
  - `host.followed.error (per Host)` (followHost feed; dropped by homeHostsOf, never read): null|string
  - `listed / shown session counts` (buildHome over the feeds and the workspace chip): 0|>0 each
- **Intended states:** no-hosts, loading, unreachable, no-sessions, filtered, rows
- **Raw combinations:** 128
- **Unguarded:**
  - connected, seen=false, error set (the Daemon refused the feed): emptyOf returns 'loading', so the ghost wells show with no failure and no way out; Hosts lists the same Host as plain 'Connected'
  - one Host seen with no sessions while another is connected and not yet seen: 'no-sessions' ('No agent sessions yet') shows while a snapshot is still on its way
  - one Host seen with no sessions and every other Host away and never seen: 'No agent sessions yet. Start one with New' although most Hosts were never reached; only the header's attention line hints at it
  - a never-seen Host that just dropped reads as connected for the reconnect grace (settled.ts), so Home shows 'loading' for a Host that is not connected
  - needs you sessions only outside the chosen workspace: header says 'N need you' while the body says 'Nothing in <workspace>' (count is over placed, body over shown)
- **Arrives asynchronously:** each Host feed (Snapshot, error); each Host Connection State; the reconnect grace timer
- **Traced bug (not run):** When a Host's feed is refused rather than dropped, follow.ts publishes {seen:false, error}; homeHostsOf (useFollowedHosts.ts:49) drops `error` and emptyOf (home.ts:275) sees a connected, unseen Host -> Home stays on the loading wells indefinitely. Traced in code; not reproduced against a Daemon.
- **Tests:** apps/mobile/src/home/model/home.test.ts covers buildHome/emptyOf; no case for a feed error or a partly seen set of Hosts found

### 18-3 · New session: Harness check, setup panel, model chip and Send

**High** · temporal · size L · product-of-flags, split-decision, sequence-in-flags

- **Component:** `NewSessionScreen with useNewSession, useHarnessChoice and useStartSheet`
- **Where:** `apps/mobile/src/newSession/useHarnessChoice.ts:42`, `apps/mobile/src/newSession/useHarnessChoice.ts:59`, `apps/mobile/src/newSession/useHarnessChoice.ts:71`, `apps/mobile/src/newSession/useNewSession.ts:70`, `apps/mobile/src/newSession/useNewSession.ts:120`
- **Decided by:**
  - `host` (picked target over the hosts prop): null|connected|not connected
  - `choice.load.kind` (useState in useHarnessChoice; not reset when the Host changes or is away): loading|loaded|failed
  - `choice.harness` (useState in useHarnessChoice; survives a Host change): null|HarnessKind
  - `busy` (useState in useNewSession): true|false
  - `error` (useState in useNewSession): null|string
  - `attachments.staging` (useAttachments): true|false
  - `why` (sendBlocker(host, prompt, choice); only its null-ness reaches the screen): null|""|reason string
- **Intended states:** no workspace anywhere, Host not connected, checking Harnesses, no Harness ready (setup panel), check failed, ready to send, starting, start failed
- **Raw combinations:** 144
- **Unguarded:**
  - load=failed: the sky shows the plain horizon, the chip says 'No harness', Send is off; 'Couldn't check harnesses: ...' exists only in `why`, which is never rendered, and Check again lives only in the setup panel, which needs load=loaded
  - Host not connected with load still at its initial 'loading': the chip reads 'Checking...' although nothing is asked until the Host connects; the reason ('<host> isn't connected') is again only in `why`
  - Host changes while the new one is not connected: the effect returns before setLoad, so load, options, notReady and harness stay the previous Host's; with none ready there, the setup panel reads 'No harness ready on <new host>' listing the old Host's Harnesses
  - load=failed after a Check again with harness still set from the earlier load: the model chip and sheet stay live for a Harness the Host could not confirm
  - busy=true: the place line, Recents and model sheet stay live, so the target or Harness can change under a Start in flight; busy is cleared only on failure
  - three components decide the same 'can't start' from different sources: notReadyOf (load+harness), StartModelControl (useStartSheet null, load, host) and canSend (why, busy)
- **Arrives asynchronously:** api.availability (cached or fresh probe); api.models; api.dispatch of the start command; Host Connection State and feed updates in the hosts prop; draft load from SecureStore; attachment staging
- **Traced bug (not run):** api.availability rejecting sets load to failed (useHarnessChoice.ts:77); harnessBlocker builds the message into `why` (useNewSession.ts:71), but NewSessionScreen reads `why` only as canSend (line 255, the sole reader), so the screen shows a horizon, a 'No harness' chip and a dead Send with no message and no retry.
- **Tests:** none found for useHarnessChoice/useNewSession/NewSessionScreen; newSession/harness.test.ts, latch.test.ts, model.test.ts and WorkspaceSheet.test.ts cover the pure parts

### 19-1 · Review of a Turn (iPhone) - session, diff and Risk Summary loading

**High** · temporal · size L · product-of-flags, sequence-in-flags

- **Component:** `useReview (rendered by ReviewScreen / ReviewView)`
- **Where:** `apps/mobile/src/review/useReview.ts:183`, `apps/mobile/src/review/useReview.ts:188`, `apps/mobile/src/review/useReview.ts:205`, `apps/mobile/src/review/useReview.ts:234`, `apps/mobile/src/review/useReview.ts:59`
- **Decided by:**
  - `live` (useLiveHost(connection): object identity doubles as the 'connection epoch' effect key): null|LiveHost (new object per connection, and per Teammate statement refresh)
  - `session` (useState<Loaded<SessionView>>, set by followSession): loading|ready|failed
  - `turn` (reviewedTurn(view.turns, turnId)): null|working|ended
  - `diff` (useState<Loaded<files>>): loading|ready|failed
  - `risk` (useState<Loaded<RiskSummary>>): loading|ready|failed
- **Intended states:** connecting, session loading, turn working (no diff yet), diff+risk loading, ready, diff failed, risk failed, session not found
- **Raw combinations:** 162
- **Unguarded:**
  - live changes identity while everything is ready (reconnect, or every 10 min on a Teammate connection when refreshing() replaces `live` with new shares): both effects run setDiff(LOADING)/setRisk(LOADING), so a fully loaded Review drops to files=null and Accept 'checking', and review.runRiskSummary is called again
  - diff back to loading while ReviewView's overlays.file is set: files becomes [] and FileDiffScreen renders its `file === undefined` blank View (no chrome, no Back) over the Review
  - live === null after ready: session/diff/risk keep their last values with nothing marking them stale; none of the effects reset
  - host connected + session 'loading' forever: followSession ends on any error other than NotFound through Effect.ignore, so a failed subscribe is indistinguishable from loading (gate shows the loading state indefinitely)
  - turn pinned by turnId and still working: diff and risk stay at their initial 'loading' (or at a previous Turn's 'ready' value) because both effects return early on !ended without resetting
  - two debounced readSession re-reads in flight: the 150 ms timer is cleared before the read resolves, so an older read can land after a newer one and overwrite session with older Turns; a read started before unmount/sessionId change still calls set()
- **Arrives asynchronously:** subscribeSession snapshot and events; debounced readSession re-reads; git.diff + blob; review.runRiskSummary then review.watchRiskSummary stream; HostConnection live/epoch changes
- **Traced bug (not run):** Open a Review, open a file full screen (overlays.file), then let the Host connection drop and return (or, on a Teammate connection, wait for the 10-minute statement refresh at hostConnection.ts:276-279, which replaces `live`): useReview.ts:210 sets diff to LOADING, ReviewScreen passes files=null, ReviewView.tsx:129 turns it into [], and FileDiffScreen (diff/FileDiffScreen.tsx:209) renders an empty screen with no Back until git.diff returns; if that reload fails it stays blank, since nothing clears overlays.file.
- **Tests:** none found for useReview; reviewedTurn/acceptState/gate are covered by model.test.ts and ReviewScreen/gate.test.ts

### 20-4 · Thread composer: field, Send/Stop button, Queue, Working strip

**High** · derived · size M · product-of-flags, split-decision

- **Component:** `Composer (mobile) with ThreadScreen's composerMode / workingSince wiring`
- **Where:** `apps/mobile/src/thread/Composer.tsx:213-230`, `apps/mobile/src/thread/Composer.tsx:254`, `apps/mobile/src/thread/Composer.tsx:272-277`, `apps/mobile/src/thread/ThreadScreen.tsx:463-468`, `apps/mobile/src/thread/ThreadScreen.tsx:498`
- **Decided by:**
  - `mode.kind` (composerMode(session.state, last turn status, pendingApprovals, canSteer)): send|steer|queue|answer|blocked
  - `workingSince` (ThreadScreen: last?.status === 'working'): null|ISO time
  - `text` (controller state.text (draft, also adopted from the Host's continuity)): empty|non-empty
  - `asOf` (useAfter(!live) && lostAt): null|clock
  - `attaching` (useAttachments().staging): true|false
  - `canSend` (prop (new session)): true|false
  - `session.state` (fold.session.state (header celestial 'working')): 9 Session States
- **Intended states:** send, steer (Send steers, Queue offered), queue a follow-up, stop (working, empty field), answer a question, blocked, away (Stop disabled)
- **Raw combinations:** 160
- **Unguarded:**
  - mode=blocked ('Answer the request above to go on') + working + text non-empty: `stop = working && text===''` is false so the button is Send, `sendDisabled` is true (blocked), and the field is not editable, so there is no Stop and no way to clear the text from the phone
  - working + attaching (or canSend=false) + empty text: `empty` is true but `stop` only reads the text, fine; with text and attaching, button is a disabled Send and Stop is unreachable until staging ends
  - session.state==='working' with last turn status !== 'working': the header celestial animates and says Working (ThreadScreen:498, headerLine) while composerMode returns 'send' and workingSince is null, so no Working strip, no Stop, and Send dispatches a SendTurn into a working session. 'Is a Turn in flight' is read from two sources
  - mode=answer + working + empty text: Stop is shown and the placeholder says 'Or answer in your own words'; with text the same button sends the Answer (one button, three meanings chosen by two independent values)
  - live=false but away not yet true (first 5 s): requests are disabled at once (`enabled: live`) while Stop stays enabled until asOf is set (two clocks for one condition)
- **Arrives asynchronously:** session feed events (approval arriving mid-Turn, state vs TurnStarted order); draft adopted from the Host; attachment staging
- **Traced bug (not run):** Type a steer while a Turn works (mode steer), do not send it; the Turn asks for a permission (non-question request). composerMode returns blocked (composer.ts ANSWER_FIRST), Composer.tsx:219 gives stop=false because the draft is non-empty, :274 disables Send, :254 makes the field read-only: the Turn cannot be stopped from the thread until the request is answered or the draft is cleared elsewhere.
- **Tests:** apps/mobile/src/thread/composer.test.ts (composerMode, submitCommand) and apps/mobile/src/composer/controlRow.test.ts (sendDisabled, sendPress) test the pieces; nothing tests the combined mode × working × text view

### 20-5 · Thread screen: opening, missing, feed-stopped and reconnecting states

**High** · derived · size M · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `ThreadScreen / useController / Missing`
- **Where:** `apps/mobile/src/thread/ThreadScreen.tsx:113-158`, `apps/mobile/src/thread/ThreadScreen.tsx:422-424`, `apps/mobile/src/thread/ThreadScreen.tsx:440-458`, `apps/mobile/src/thread/ThreadScreen.tsx:546-557`, `apps/mobile/src/thread/ThreadScreen.tsx:577`
- **Decided by:**
  - `connection` (useHost(hostId)): null|HostConnection
  - `live` (useLiveHost(connection)): null|live
  - `controller` (useState in useController (thread lease)): null|ThreadController
  - `state.fold` (controller store): null|SessionFold
  - `state.failure` (controller store, set when the feed fiber fails): null|string
  - `slowToOpen` (useAfter(state===null||fold===null)): true|false
  - `away` (useAfter(!live)): true|false
  - `state.older` (controller store): more|loading|all
- **Intended states:** host not linked, opening (quiet), connecting (slow), feed failed, thread live, thread with Host away (as of, Retry now), empty thread, loading earlier turns
- **Raw combinations:** 128
- **Unguarded:**
  - failure set with fold non-null: the early return only reads state.failure when state or fold is null, so a feed that stops after its first Snapshot leaves the last transcript on screen as if live, with an enabled composer and no message
  - live=null with controller=null (thread opened while its Host is away): `opened` is false so no lease is taken, state stays null and Missing shows '' then 'Connecting…'; the 'Reconnecting to <host>… Retry now' line exists only in the main branch, so there is no retry and no host name. A thread the registry still holds (busy with queued follow-ups) is not re-acquired either, because acquire is only called once live or already held
  - controller set, fold null, failure null, under 5 s: an empty text line (blank screen) by design; over 5 s 'Connecting…' even when live (waiting on the Snapshot, not the connection)
  - Latest: `empty = session.turnCount===0 && rows.length===0`; turnCount>0 with rows.length===0 (every held Turn renders no rows) shows nothing at all, neither 'No turns yet' nor the older-turns note unless older==='loading'
  - Missing renders belowHeader and a header with no celestial; the Rise (20-3) and ReconnectingLine siblings are decided in the other branch from other values
- **Arrives asynchronously:** Host connection going live or away; the session feed's first Snapshot; feed failure (a non-disconnect error or a decode defect ends makeFeed at any time); 5 s grace timers (useAfter)
- **Traced bug (not run):** controller.ts:329-331 sets failure 'This session's feed stopped' whenever the session feed fiber fails; ThreadScreen.tsx:450-457 shows it only while fold is null. packages/client/src/resume.ts ends a feed on any non-disconnect error or decode defect, also after the Snapshot, so a feed that dies mid-session leaves a frozen thread that looks live. Second: open a session whose Host is reconnecting and the screen shows 'Connecting…' with no Retry now (ThreadScreen.tsx:118, :450-457, :577).
- **Tests:** apps/mobile/src/thread/controller.test.ts covers the controller's failure flag; no test renders ThreadScreen's branches

### 20-6 · Thread: a sent message's bubble (sending, queued, failed · Send again) and queued follow-ups

**High** · temporal · size L · sequence-in-flags, product-of-flags

- **Component:** `openThread controller (submit / dispatchSend / sendAgain / sendFollowUp) with sends.ts and outgoingRows`
- **Where:** `apps/mobile/src/thread/controller.ts:275-298`, `apps/mobile/src/thread/controller.ts:394-428`, `apps/mobile/src/thread/controller.ts:440-493`, `apps/mobile/src/thread/controller.ts:615-621`, `apps/mobile/src/thread/sends.ts:51-68`
- **Decided by:**
  - `sends[].status` (controller state): queued|sending|sent|failed
  - `sends[].baseline vs fold.session.turnCount` (controller state / session feed): Turn not yet shown | Turn shown
  - `away` (closure flag set by hostLive()): true|false
  - `followingUp` (closure flag): true|false
  - `followUpTurns` (closure value, also overwritten by dispatchSend): null|turn count
  - `queued` (controller state): empty|follow-ups
  - `inFlight / retained` (closure maps per slot): absent|pending, absent|kept id
- **Intended states:** idle, sending, queued while the Host is away, sent, waiting for its Turn, failed (Send again), follow-up held, follow-up sending
- **Raw combinations:** 128
- **Unguarded:**
  - status='sending' with the Turn already in the fold (TurnStarted arrives before the dispatch answer): settleSends drops only 'sent', so the faded send bubble and the real prompt both show until the RPC returns
  - status='failed' (lost answer) with the Turn already in the fold: the message shows as a Turn and again as an outlined bubble with 'Couldn't send… Send again'
  - Send again after that: sendAgain sets baseline to the current turnCount and status 'sending'; the retry reuses the command id, so no new Turn starts, status becomes 'sent' and `turnCount <= baseline` keeps it forever. pendingSend() is then non-null, so every later Send in mode 'send' is queued as a follow-up, and followUpTurns=baseline stops sendFollowUp until some other Turn raises turnCount
  - follow-up in flight: it is sliced off `queued` and is in neither `sends` nor `steers`, so its bubble disappears from the thread until its Turn starts or the dispatch fails
  - follow-up refused: it returns to `queued` with note 'Queued for after this turn' though no Turn is in flight, and is retried only when the next feed item arrives
  - status='sending' when the Host goes away: hostLive(false) only sets the flag, so the bubble stays faded with no 'Queued · sends when <host> is back' footnote; only sends created while away are 'queued'
- **Arrives asynchronously:** dispatch RPC answer; session feed TurnStarted / Snapshot; Host live/away (React effect calling hostLive); connection drop mid-call (ambiguous failure)
- **Traced bug (not run):** Send a Turn, lose the connection after the Host applied it: status failed with droppedSend; on reconnect the Snapshot shows the Turn and the failed bubble. Tap Send again: controller.ts:418-427 takes baseline=turnCount, dispatch reuses the retained id (:201-204), the bubble becomes 'sent' and sends.ts:59 never drops it; submit (:458-462) then queues every new message and sendFollowUp (:281) holds them. Traced in the controller only: it assumes the Daemon answers a repeated commandId with success without starting a Turn, as source.ts:57 states. controller.test.ts:611-636 covers only the case where the Turn starts after the retry.
- **Tests:** apps/mobile/src/thread/controller.test.ts (sends, follow-ups, lost answers), outbox.test.ts, rows.test.ts

### 17-1 · App launch → Link this iPhone gate (release builds)

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `Screen (App.tsx)`
- **Where:** `apps/mobile/src/App.tsx:132`, `apps/mobile/src/App.tsx:135`, `apps/mobile/src/App.tsx:136`, `apps/mobile/src/App.tsx:138`, `apps/mobile/src/App.tsx:144`
- **Decided by:**
  - `relay.loaded` (useRelay()): false|true
  - `shared.loaded` (useShared()): false|true
  - `relay.hosts[0]` (useRelay()): undefined|Host
  - `sharing` (shared.accounts / shared.accepted lengths): false|true
  - `pairing` (useState, latched by a useEffect on mustLink, cleared by LinkScreen.onLinked): false|true
  - `__DEV__` (build): false|true
- **Intended states:** loading stores, must link, linking (stays through 'Linked this iPhone'), app (stack/tabs)
- **Raw combinations:** 64
- **Unguarded:**
  - relay.loaded=false or shared.loaded=false (cold start): mustLink=false and pairing=false, so the stack and Tabs render; there is no loading state, and a fresh phone shows Tabs with no Hosts until both stores load, then swaps to LinkScreen
  - pairing=true with mustLink=false and no Host linked (a shared account arrives while the link screen is up): LinkScreen stays with no onCancel, since only onLinked clears pairing
  - mustLink flips true again after pairing was cleared (the last Host unlinked): the effect re-latches pairing and LinkScreen replaces whatever route was on top, with the navigation stack kept underneath
- **Arrives asynchronously:** Keychain read behind relay.loaded; shared store load behind shared.loaded; relay Host list
- **Traced bug (not run):** Release build, fresh install: on the first renders relay.loaded is false (RelayProvider starts it false), so mustLink is false and Screen returns SwipeBack with Tabs; when both stores report loaded with no Host, mustLink turns true and LinkScreen replaces Tabs. The Tabs frame before the gate is reachable on every cold start of an unlinked phone.
- **Tests:** none found (app/navigationState.test.ts covers the stack only)

### 17-11 · Half-folded Duo → Monitor, needs you cards

**Medium** · temporal · size S · sequence-in-flags, product-of-flags, split-decision

- **Component:** `Monitor / Target / useSend`
- **Where:** `apps/mobile/src/duo/Monitor.tsx:74`, `apps/mobile/src/duo/Monitor.tsx:75`, `apps/mobile/src/duo/Monitor.tsx:76`, `apps/mobile/src/duo/Monitor.tsx:272`, `apps/mobile/src/duo/Monitor.tsx:277`
- **Decided by:**
  - `busy` (useState in useSend): false|true
  - `failed` (useState in useSend): false|true
  - `row.approval` (home feed): null|ApprovalRequest (which one)
  - `row.stale` (Host connection): false|true
  - `targets.length` (targetsOf(home, 4): rows with an approval): 0|n
  - `home.needsYou` (buildHome: sessions in needs-you): 0|n
  - `home.working` (buildHome): 0|n
- **Intended states:** nothing running (blank), Nothing needs you, cards: idle, card sending, card failed, card answered (waiting for the feed), Host away (dimmed)
- **Raw combinations:** 128
- **Unguarded:**
  - reply sent and acknowledged but the feed still lists the approval: busy returns to false so the buttons are live again; a second tap sends a second response to an approval already answered (there is no 'answered' state)
  - failed=true carried to a different approval: Target is keyed by Host/session, so when that session's next approval arrives the card shows 'Couldn't send. Try again.' for a request never answered
  - home.needsYou > 0 with targets.length = 0 (needs-you rows without an approval): the sky says 'n need you' and the lower half says 'Nothing needs you.' or is blank; the header count and 'n more on Home' come from needsYou, the cards from targets
  - busy=true when the row turns stale or the approval changes: the in-flight reply's result lands on whichever approval the card now shows
- **Arrives asynchronously:** respond RPC; home feed removing or replacing the approval; Connection State (row.stale)
- **Traced bug (not run):** A reply fails on a session's approval (failed=true); the approval is then answered elsewhere and the same session raises another: Target keeps its key (home.ts builds it from Host and session id) and its useSend state, so the new approval's card opens with 'Couldn't send. Try again.'
- **Tests:** apps/mobile/src/duo/monitor.test.ts covers monitor.ts (targetsOf, skyLine); useSend and Target have none

### 17-3 · Thread → Aside sheet

**Medium** · temporal · size M · product-of-flags, sibling-conditionals, sequence-in-flags, split-decision

- **Component:** `AsideSheet / useThreadAside`
- **Where:** `apps/mobile/src/aside/AsideSheet.tsx:64`, `apps/mobile/src/aside/AsideSheet.tsx:95`, `apps/mobile/src/aside/AsideSheet.tsx:112`, `apps/mobile/src/aside/AsideSheet.tsx:140`, `apps/mobile/src/aside/AsideSheet.tsx:172`
- **Decided by:**
  - `state.asking` (AsideController store (aside/controller.ts)): false|true
  - `state.failure` (AsideController store): null|AsideFailure
  - `state.draft` (AsideController store): empty|text
  - `view.answering` (asideView(fold.asides)): null|AsideEntry
  - `view.open.entries` (fold): none|some
  - `view.earlier` (fold): none|some
  - `away` (prop from ThreadScreen): false|true
  - `earlierShown` (useState in AsideSheet): false|true
  - `held.pill` (useState in useThreadAside): false|true
  - `state.shown > held.seen` (controller counter vs component state): false|true
  - `controller.asides` (ThreadController): null|controller
- **Intended states:** closed, empty (hint), asking (question on its way), answering (Stop), answered (follow-up), failed ask, Host away
- **Raw combinations:** 2048
- **Unguarded:**
  - asking=true with no open entries (first question on its way): controller.ask has cleared the draft, the fold has no entry yet, so the empty hint 'Ask without interrupting the current turn…' shows over a disabled empty field; nothing shows the question
  - failure non-null with answering non-null: the failure line of an earlier ask/stop/clear stays above the field while a later answer streams (cleared only by the next call)
  - away=true with failure non-null: the away line replaces the failure, which comes back when the Host does
  - pill shown (fold has asides) with controller.asides null: the pill sets held.pill but no sheet exists to open
  - held.pill / held.seen outlive the controller: after the screen's session changes, held.pill=true opens the new session's sheet at once, and the new controller's shown restarts at 0 below held.seen so its first /btw does not open the sheet
  - earlierShown stays true after the sheet closes and reopens, and after Clear moves the open Aside into Earlier
- **Arrives asynchronously:** asides.ask / stop / clear RPCs; the session fold (entries, answering); Connection State (away)
- **Traced bug (not run):** Open the sheet on a session with no Aside, type a question, Send: controller.ask sets asking=true and draft='' (controller.ts:70) while view.open is still null, so AsideSheet.tsx:183 renders the empty hint until the Host's event reaches the fold.
- **Tests:** apps/mobile/src/aside/aside.test.ts (model and controller; not the sheet's branches or the open latch)

### 17-8 · Constellation screen, Duo constellation span and stats sheet → loading / away / failed

**Medium** · temporal · size M · product-of-flags, split-decision, sequence-in-flags

- **Component:** `useConstellation + Live (ConstellationScreen, ConstellationSpan) + useConstellationStats`
- **Where:** `apps/mobile/src/constellation/useConstellation.ts:109`, `apps/mobile/src/constellation/useConstellation.ts:119`, `apps/mobile/src/constellation/useConstellation.ts:184`, `apps/mobile/src/constellation/useConstellation.ts:186`, `apps/mobile/src/constellation/ConstellationScreen/index.tsx:244`
- **Decided by:**
  - `feed.kind` (useState in useConstellation; never reset): connecting|live|failed
  - `feed is for constellationId` (implicit: the id the last Snapshot was for): current|previous
  - `live` (useLiveHost(connection)): null|LiveHost
  - `status.state` (useHostStatus(connection)): connected|reconnecting|offline|needs-attention
  - `away` (useAfter(status !== connected)): false|true
  - `stats.kind` (useState in useConstellationStats; never reset): loading|ready|failed
- **Intended states:** Host not linked, loading, Host away before first load, live, live but Host away (stale), constellation refused, stats loading / ready / unavailable
- **Raw combinations:** 288
- **Unguarded:**
  - feed.kind=live for the previous constellationId after the id prop changes: the state is kept until the new Snapshot lands (for good if the Host is away), so the chart, lead thread and claims of constellation A render under B's id and useVerdicts sends with B's id and A's attempts
  - feed.kind=live with live=null: nothing marks the source stale; ConstellationScreen consults awayLine only while the feed is not live, and ConstellationSpan never reads Host status
  - feed.kind=connecting with the Host offline on the Duo span: 'Loading the constellation…' with no end, where ConstellationScreen says 'The host is offline'
  - feed.kind=failed then the Host reconnects: the message stays until a Snapshot replaces it; nothing shows the retry
  - stats.kind=loading with live=null or enabled=false: the stats sheet says 'Reading the stats…' indefinitely; ready stats of a previous constellation or revision stay while the next read runs or after it is skipped
  - a readStatus or leadOf promise that resolves after cleanup still calls set(): an old subscription can publish over the new one, and a slow leadOf can overwrite a newer lead
- **Arrives asynchronously:** constellation.subscribe stream; constellation.status re-read (150 ms debounce); subscribeSession head for the lead; constellation.stats; Connection State
- **Traced bug (not run):** On constellation A, open a push for constellation B on the same Host: navigationState.opened swaps the route at stack index 1 (push/answer.ts builds constellation routes), SwipeBack keys layers by index so ConstellationScreen's Live keeps its hooks, and useConstellation's feed is still A's {kind:'live'} until B's Snapshot arrives; ChartedThread renders A's source with constellationId B.
- **Tests:** none found for the hooks (constellation/model.test.ts and stats/model.test.ts cover the pure views)

### 17-9 · Constellation → a handed claim's verdict (All tasks rail, claim sheet, Duo claim pane)

**Medium** · temporal · size L · split-decision, product-of-flags, sequence-in-flags

- **Component:** `HandedClaimActions / Reply / ClaimSheet Foot / ClaimPane Actions`
- **Where:** `apps/mobile/src/constellation/claim.tsx:102`, `apps/mobile/src/constellation/claim.tsx:103`, `apps/mobile/src/constellation/claim.tsx:107`, `apps/mobile/src/constellation/claim.tsx:109`, `apps/mobile/src/constellation/claim.tsx:181`
- **Decided by:**
  - `delivery` (verdictOutbox.find (app-lifetime store)): null|sending|failed (lost)|failed (refused)|delivered
  - `delivery.approved` (outbox): false|true
  - `row.handed / claim` (constellation fold): null|HandedClaim
  - `unsent.step` (claimChoices kept store per task (rail, Duo pane) or local useState): choose|reply accept|reply send-back
  - `unsent.draft` (same): null|text
  - `askingReason` (useState in ClaimSheet's Foot): false|true
  - `draft (sheet)` (useState in ClaimSheet's Foot): null|text
- **Intended states:** read-only (lead reviewing), choose, reply (accept / send-back) being typed, sending, lost (Retry), refused (edit or cancel), delivered
- **Raw combinations:** 480
- **Unguarded:**
  - rail step = reply(send-back) with a typed draft while the claim sheet's askingReason=false: the same claim shows a reason field in All tasks and Accept / Send back… in the claim sheet; the step and draft live in two places and neither reads the other
  - Accept differs by surface for one claim: the sheet's Accept sends at once with an empty reply (claim.tsx:331-334), the rail's and the Duo pane's 'Accept…' open the reply first
  - claim=null and delivery=null in HandedClaimActions: key is '' and Choose renders for no claim, where send() then does nothing; only the callers' own checks (rows.tsx:216, ClaimPane.tsx:79) prevent it
  - ClaimPane decides `choosing` from unsent+delivery and then HandedClaimActions decides the step again from the same values: two components choose which buttons the foot shows
  - Reply derives open, sending, failed, ready and label from Delivery field by field; failed with failure=null is representable and reads as a lost reply ('Retry')
  - delivered then the claim leaves the user: find(claim=null) skips delivered entries, so the sheet's foot goes from the delivered line to 'The lead is reviewing this claim.'
- **Arrives asynchronously:** constellation.review (approve); constellation.message (tell the lead); the constellation fold moving the claim on; reconnect retry (retryLost)
- **Traced bug (not run):** All tasks sheet: tap 'Send back…' on a handed claim and type a reason (kept in claimChoices), tap the row's title → task sheet → Review claim: ClaimSheet's Foot mounts with askingReason=false and draft=null, so it shows Send back… / Accept with none of the typed reason, and Accept there sends immediately.
- **Tests:** apps/mobile/src/constellation/outbox.test.ts, unsent.test.ts, claimSheet.test.ts (the stores and claimStep; not the three surfaces agreeing)

### 18-4 · Settings -> Hosts: Unlink this iPhone from a Host

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `HostsScreen unlink with RelayProvider.unlinkSome`
- **Where:** `apps/mobile/src/hosts/HostsScreen.tsx:246`, `apps/mobile/src/hosts/HostsScreen.tsx:256`, `apps/mobile/src/hosts/HostsScreen.tsx:298`, `apps/mobile/src/relay/RelayProvider.tsx:147`, `apps/mobile/src/relay/RelayProvider.tsx:153`
- **Decided by:**
  - `openId` (useState in HostsScreen): null|hostId
  - `unlinkLeft` (useState in HostsScreen, set when an unlink resolves, never cleared): null|note
  - `unlink in flight (per Host)` (not held anywhere: a floating promise): none|pending
  - `relay.hosts` (useState in RelayProvider, captured by the unlinkSome closure): linked Hosts before|after another unlink
  - `keys / device.current` (RelayProvider state and ref): null|keys
- **Intended states:** idle, confirming (alert), unlinking, unlinked, unlinked, Host did not answer (note), failed
- **Raw combinations:** 32
- **Unguarded:**
  - unlinking with the sheet closed: the row stays in the list as before for the revoke wait (5 s per unanswering Host plus unregister); it can be opened and unlinked again
  - two unlinks in flight: each computes `kept` from the `hosts` it captured, so the later one writes back the Host the earlier one removed
  - a second unlink that succeeds sets unlinkLeft to null and erases the first one's 'didn't answer and stayed linked' note; the note otherwise stays for the screen's life, also after linking again
  - unlinkHost rejecting (Keychain write, revoke): no catch, so nothing shows and the sheet is already closed
- **Arrives asynchronously:** relay.unlinkHost: unregister push and Live Activity, devices.unlinkSelf with a 5 s wait, Keychain writes; followed Hosts list changing as connections are removed
- **Traced bug (not run):** With Hosts [A, B, C] linked, unlink A and, before it settles (up to the 5 s revoke wait when A is slow), unlink B: both unlinkSome calls close over hosts=[A,B,C] (RelayProvider.tsx:147-175). A's finishes with keepHosts([B,C]); B's then computes kept=[A,C] from its stale list, writes it to the Keychain and setHosts([A,C]). A is linked again on this iPhone although it revoked the key and its connection was removed, and comes back on the next launch.
- **Tests:** apps/mobile/src/relay/unlink.test.ts (unlinkFrom), hosts/unlinkNote.test.ts, hosts/model.test.ts; nothing covers overlapping unlinks or the screen

### 18-5 · iPhone Duo unfolded: the context pane's diff for the focused Turn

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `useTurnFiles and useSessionContext`
- **Where:** `apps/mobile/src/duo/useSessionContext.ts:79`, `apps/mobile/src/duo/useSessionContext.ts:82`, `apps/mobile/src/duo/useSessionContext.ts:129`, `apps/mobile/src/duo/useSessionContext.ts:134`, `apps/mobile/src/duo/useSessionContext.ts:140`
- **Decided by:**
  - `files.kind` (useState in useTurnFiles): loading|working|ready|failed
  - `turn` (the focused Turn from the thread fold): null|working|ended
  - `live` (useLiveHost(connection)): null|LiveHost
  - `cwd` (fold.session.cwd): null|path
  - `workspacePath` (useState, set by controller.workspace()): null|path
- **Intended states:** loading, turn still working, ready, failed
- **Raw combinations:** 96
- **Unguarded:**
  - the focused Turn changes to another ended Turn while live or cwd is null (Host away): the effect returns at line 140 without touching `files`, so the previous Turn's ready diff and summary stay under the new Turn
  - turn becomes null: `files` keeps whatever the last Turn left (ready, failed or working)
  - workspaceId or controller becomes null: the effect returns at line 82 and workspacePath keeps the previous Workspace's path, which then names the wrong repo for the cached Risk Summary
  - Host away on first focus: `files` stays 'loading' ('Loading the diff...') with nothing loading
- **Arrives asynchronously:** git.diff and the blob read; review.riskSummary; controller.workspace(); live Host appearing and dropping; the Turn ending (checkpointAfter moving)
- **Tests:** apps/mobile/src/duo/contextRows.test.ts and context.test.ts cover the pure rows; none found for useTurnFiles

### 18-6 · Review: Send back reply in the action bar

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `ActionBar (Reply)`
- **Where:** `apps/mobile/src/review/ActionBar.tsx:44`, `apps/mobile/src/review/ActionBar.tsx:86`, `apps/mobile/src/review/ActionBar.tsx:102`, `apps/mobile/src/review/ActionBar.tsx:105`, `apps/mobile/src/review/ReviewScreen.tsx:75`
- **Decided by:**
  - `replying` (useState in ActionBar): true|false
  - `text` (useState in Reply, lost on unmount): empty|typed
  - `send back slot state` (useReviewSubmissions in ReviewScreen; not passed to the bar): none|sending|sent|failed
  - `notice` (useState in ReviewScreen, shared by every action): null|string
  - `accept.kind` (acceptState(...)): AcceptState kinds
- **Intended states:** closed, typing, sending, sent, failed with the reply kept
- **Raw combinations:** 64
- **Unguarded:**
  - send fails: the reply field closed on Send (setReplying(false) before onSendBack), so the notice shows the failure but the typed reply is gone
  - sending: nothing in the bar says so; Send back can be opened and sent again while the first is in flight
  - replying=true while Accept is confirmed or the Turn is accepted: the reply field stays open over the pill
  - the notice is one string for accept, send back, fix and verdict: a later submit clears an earlier failure that was never retried
- **Arrives asynchronously:** submissions.submit (the send back command); risk and session reads that change accept
- **Traced bug (not run):** Type a reply, tap Send while the command fails (Host drops): ActionBar unmounts Reply at line 105-106, ReviewScreen.submit sets the notice, and the text is discarded with no retry that carries it.
- **Tests:** apps/mobile/src/review/submissions.test.ts and model.test.ts cover slots and acceptState; none found for ActionBar

### 19-10 · Shared session thread - Comment composer and 'Send N comments as a turn'

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `CommentComposer / SharedCommentComposer / SendCommentsBar`
- **Where:** `apps/mobile/src/shared/ThreadParts.tsx:108`, `apps/mobile/src/shared/ThreadParts.tsx:111`, `apps/mobile/src/shared/ThreadParts.tsx:113`, `apps/mobile/src/shared/ThreadParts.tsx:148`, `apps/mobile/src/shared/ThreadParts.tsx:181`
- **Decided by:**
  - `shared.target` (useSharedThread): null|CommentTarget
  - `body` (useState<string>): empty|text
  - `sending` (useState<boolean>): false|true
  - `failure` (useState<string|null>): null|refusal
  - `composer key` (shared.target?.quote (text, not identity)): same|changed
- **Intended states:** no target (Commenter), writing, commenting, refused, sent (target cleared)
- **Raw combinations:** 16
- **Unguarded:**
  - a comment in flight when the target changes: the composer remounts under the new key, and when the first comment succeeds the wrapper's `shared.setTarget(null)` clears the NEW target
  - two targets with the same quote text share a key: the draft, sending and failure written for one message carry over to the other
  - failure stays visible while sending the retry and while the body is edited
  - SendCommentsBar: sending and failure are kept behind the `count === 0` early return, so a failure from one batch reappears when new Comments arrive; sending with count dropping to 0 hides the bar mid-send
- **Arrives asynchronously:** shared.comment() refusal or success; the Comments feed changing count/target
- **Traced bug (not run):** Press Comment, then before the Host answers long-press another message to start a second Comment: SharedCommentComposer's onComment continuation (ThreadParts.tsx:184-189) runs `shared.setTarget(null)` when the first one is accepted, which closes the second composer and drops its draft.
- **Tests:** none found (shared/model.test.ts covers commentOnLabel and the pure helpers)

### 19-2 · Review of a Turn (iPhone) - body sections and the sheets over it

**Medium** · derived · size M · sibling-conditionals, product-of-flags, split-decision

- **Component:** `ReviewView (useOverlays, Header)`
- **Where:** `apps/mobile/src/review/ReviewView.tsx:72`, `apps/mobile/src/review/ReviewView.tsx:112`, `apps/mobile/src/review/ReviewView.tsx:129`, `apps/mobile/src/review/ReviewView.tsx:182`, `apps/mobile/src/review/ReviewView.tsx:187`
- **Decided by:**
  - `props.files` (ReviewScreen (diff ready ? value : null)): null (loading or failed)|[]|rows
  - `props.diffProblem` (ReviewScreen useMemo): null|string
  - `overlays.asking` (useState<RiskFinding|null>): null|finding snapshot
  - `overlays.walkthrough` (useState<boolean>): false|true
  - `overlays.file` (useState<number|null>): null|index into files
  - `accept.confirming` (useAcceptReview): null|criticals
- **Intended states:** diff loading, diff failed, no files, files, one overlay open at a time: ask sheet | walkthrough | file | critical confirmation
- **Raw combinations:** 96
- **Unguarded:**
  - files === null (still loading) is folded into [] (`props.files ?? []`): the header reads '0 files +0 -0', no Files kicker and no loading line show; loading, failed and genuinely empty render the same apart from diffProblem
  - diffProblem, the Findings kicker, the Files kicker and the pinned pager are four independent siblings: diff failed with a ready summary shows the problem line AND finding wells whose hunks are empty
  - overlays.file is an index kept apart from files: files shrinking or reloading leaves it pointing past the end (FileDiffScreen blank, see 19-1)
  - overlays.asking holds a RiskFinding object, not an id: after the summary changes (verdict, re-review) the sheet keeps showing the old finding's title/severity, and `sent.has(asking.id)` is asked of an id that may be gone
  - overlays.walkthrough === true while walkthroughLine(summary)?.groups is null (summary re-running): the sheet closes but the flag stays set, so it reopens by itself when groups return
  - asking, walkthrough, file and confirming are four values for 'which overlay is open'; nothing makes them exclusive (askReviewer from inside the file screen opens the ask sheet over it by design, the other pairs are just unruled)
- **Arrives asynchronously:** props.files, props.summary and props.accept change under the open overlays
- **Traced bug (not run):** On every Review open the gate passes as soon as the session is ready, before git.diff returns: files is null, so Header (ReviewView.tsx:72-97) shows '<title> · 0 files +0 -0' and the hero caption is computed with fileCount 0 until the diff arrives.
- **Tests:** none found for ReviewView; ReviewView/pager.test.ts and walkthrough.test.ts cover the pure helpers only

### 19-4 · Review tab - queue hero and wells: a Turn's loading state and Accept

**Medium** · derived · size M · product-of-flags, split-decision, sequence-in-flags

- **Component:** `useQueueTurns / TurnLoader, QueueAccept, useAskToFix`
- **Where:** `apps/mobile/src/review/ReviewTab/useQueueTurns.tsx:22`, `apps/mobile/src/review/ReviewTab/useQueueTurns.tsx:84`, `apps/mobile/src/review/ReviewTab/useQueueTurns.tsx:105`, `apps/mobile/src/review/ReviewTab/useQueueTurns.tsx:121`, `apps/mobile/src/review/ReviewTab/queue.ts:48`
- **Decided by:**
  - `row (ready to review)` (readyToReview(hosts) over the Host feed): listed|not listed
  - `live` (useLiveHost per row): null|LiveHost
  - `item.turn` (turns Map filled by TurnLoader): null|QueueTurn
  - `turn.risk` (TurnRisk): loading|unreviewed|summary|failed
  - `submissions.state(accept slot)` (per-Host submissions store): null|sending|sent|failed
  - `notice` (useState in QueueAccept): null|string
  - `asks.notice` (useState in each useAskToFix instance (one in QueueAccept, one in the hero's AskToFix)): null|string
- **Intended states:** reading the Turn, not reviewed, reviewing, review failed, clean, findings, accepting, accept failed
- **Raw combinations:** 256
- **Unguarded:**
  - item.turn === null stands for four things: still reading, Host not live, the read failed (followTurn ends in Effect.ignore), and latestEnded found no ended Turn. All render the same: no files, no risk note, a dimmed Accept, forever
  - two sources decide the same row: readyToReview says the session's last Turn ended (session.state idle) while TurnLoader's latestEnded rejects a snapshot whose latest Turn is still 'working'; the row stays listed with turn null
  - accept slot 'sent' while the feed's acceptedThroughIndex has not caught up: sending=false and accepted=false, so the button goes from 'Accepting...' back to an enabled 'Accept' until the row leaves; there is no accepted render in the queue
  - accept slot 'failed' is only shown through the component-local `notice`; a virtualized row that unmounts and remounts shows a failed slot as a plain 'Accept' with no message
  - `shown = notice ?? asks.notice`: a stale 'The host isn't connected' from an earlier Ask to fix stays under Accept while it reads 'Accepting...', and the hero's AskToFix keeps a second, separate notice for the same fix slot
  - review.watchRiskSummary ending (connection loss) leaves the last summary in the Map with nothing marking it stale beyond row.stale
- **Arrives asynchronously:** subscribeSession head snapshot; git.diff file index; review.riskSummary / review.watchRiskSummary; AcceptTurns dispatch result; Host feed updating acceptedThroughIndex
- **Tests:** ReviewTab/queue.test.ts covers buildQueue/riskNote/queueAcceptState as pure functions; none found for useQueueTurns or QueueAccept

### 19-5 · Review - Ask the reviewer sheet: a question's answer

**Medium** · temporal · size M · product-of-flags, sequence-in-flags

- **Component:** `useAsks / useReviewerSession`
- **Where:** `apps/mobile/src/review/ReviewScreen/useAsks.ts:55`, `apps/mobile/src/review/ReviewScreen/useAsks.ts:59`, `apps/mobile/src/review/ReviewScreen/useAsks.ts:62`, `apps/mobile/src/review/ReviewScreen/useAsks.ts:77`, `apps/mobile/src/review/ReviewScreen/useAsks.ts:96`
- **Decided by:**
  - `ask.state` (AskState per question (a tagged union)): sending|sent|failed
  - `fold` (useState<SessionFold|null> from the reviewer session feed (turnLimit 10)): null|holds the ask's Turn|does not hold it
  - `live` (useLiveHost): null|LiveHost
- **Intended states:** sending, thinking (with step), answered, failed
- **Raw combinations:** 18
- **Unguarded:**
  - sent + live === null (Host dropped after the question went): the feed effect returns early, fold keeps its last value, and the answer reads 'Reading...' or its last step indefinitely with nothing saying the Host is away
  - sent + fold without the ask's Turn (the feed ended through Effect.ignore, or a resubscribe snapshot holds only the last 10 Turns): answerOf(null) is 'thinking', so an already answered question can go back to 'Reading...' and a lost feed never becomes 'failed'
  - the session to follow is taken from the first 'sent' ask only; an ask whose sessionId differed would never resolve
  - the review.askFinding promise is not tied to the mount or to `live`: its result is put() after the summary or connection it was asked under has changed
- **Arrives asynchronously:** review.askFinding reply; subscribeSession feed of the reviewer's session; connection changes
- **Tests:** ReviewScreen/answer.test.ts covers answerOf; none found for useAsks

### 19-6 · Host connection status (Hosts list, Host pills, Review gate, Retry now)

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `openHostConnection`
- **Where:** `apps/mobile/src/runtime/hostConnection.ts:167`, `apps/mobile/src/runtime/hostConnection.ts:187`, `apps/mobile/src/runtime/hostConnection.ts:199`, `apps/mobile/src/runtime/hostConnection.ts:276`, `apps/mobile/src/runtime/hostConnection.ts:319`
- **Decided by:**
  - `snapshot` (connectionMachine (XState), advanced by hand): connected|reconnecting|offline|needs-attention
  - `live` (closure variable, read through useLiveHost): null|LiveHost
  - `status` (cached HostStatus, recomputed only in changed()): fresh|stale
  - `nextAttemptAt` (closure variable): null|timestamp
  - `closed` (closure variable): false|true
  - `alive` (closure variable holding the pong Effect): null|Effect
- **Intended states:** connecting, connected (live set), waiting to retry (nextAttemptAt set), attempt in flight, needs attention, closed
- **Raw combinations:** 64
- **Unguarded:**
  - retryNow(): the machine moves to reconnecting but changed() is not called, so status() keeps returning the old state, failure and nextAttemptAt until the attempt settles
  - after the backoff sleep `nextAttemptAt = null` is set without changed(): while the attempt is in flight subscribers still hold a nextAttemptAt in the past
  - close(): live is set to null and listeners cleared with the snapshot left 'connected' and no notification: state 'connected' with live null
  - the Teammate statement refresh replaces `live` with a new object for new shares: consumers that key effects on `live` identity treat it as a new connection (see 19-1)
  - host, capabilities and latencyMs survive a failure by design, so status can read needs-attention with the previous connection's capabilities; nothing marks them as from an earlier epoch
- **Arrives asynchronously:** transport open + hello; connection.lost; backoff sleep / wake; account.refreshStatement every 10 min; roundTrip pong
- **Traced bug (not run):** From Needs Attention (or while waiting out a backoff) call retryNow (hostConnection.ts:378-382): connectionMachine transitions to reconnecting and the loop wakes, but neither that nor line 350 calls changed(), so useHostStatus subscribers keep rendering the previous state and countdown with no sign the retry started, for as long as the attempt takes (up to the hello timeout).
- **Tests:** apps/mobile/scripts/devBridge.test.ts, home.daemon.slow.test.ts and relay.e2e.slow.test.ts drive openHostConnection (not checked for retryNow/status notification); the machine itself is tested in packages/client

### 19-7 · Settings → Product telemetry: tier switches, notice release, per-Host rows

**Medium** · temporal · size M · sequence-in-flags, split-decision, product-of-flags

- **Component:** `useTelemetrySetting / useReleaseOnOpen / ProductTelemetryScreen`
- **Where:** `apps/mobile/src/settings/telemetry/useProductTelemetry.ts:55`, `apps/mobile/src/settings/telemetry/useProductTelemetry.ts:81`, `apps/mobile/src/settings/telemetry/useProductTelemetry.ts:84`, `apps/mobile/src/settings/telemetry/useProductTelemetry.ts:96`, `apps/mobile/src/settings/telemetry/useProductTelemetry.ts:119`
- **Decided by:**
  - `access` (useState<SettingAccess>, one copy per hook instance (Settings row, this page, each thread's notice)): loading|no-host|too-old|failed|ready
  - `write in flight` (consent.act promise, not tracked): none|one|several
  - `read in flight` (effect keyed on connected hosts + module-level `revision`): none|in flight
  - `released` (useRef<boolean> in useReleaseOnOpen): false|true
  - `rows[n].telemetry` (useHostTelemetry answers, a second read of the same Hosts): loading|offline|unsupported|failed|status
- **Intended states:** checking, blocked (no host / too old / failed), ready, saving a choice, choice saved, choice failed
- **Raw combinations:** 40
- **Unguarded:**
  - optimistic 'ready' with a write in flight has no state of its own: a failed write (consent.ts swallows it) is followed by a re-read that flips the switch back with no message
  - a re-read that started before act() can resolve after the optimistic update and overwrite it; `current` is only invalidated when key/revision change, which happens after the write
  - two writes in flight: each act() reads the Host's whole setting and writes the whole value back, with nothing serializing them
  - released=true latched on the first 'ready' read even when nothing was held: a Host that connects later with its notice pending is never released by the open page, and its row reads 'Held until you dismiss the notice'
  - a key change does not put access back to 'loading': 'Connect one of your hosts to change these.' stays up while a now-connected Host is being read
  - the switches come from access (consent.read) and the Host rows from a separate telemetry.status read: the header can say 'All your hosts' with switches on while a row for the same Host says Offline or 'Couldn't read its status'
- **Arrives asynchronously:** settings.get / telemetry.status per Host; settings.set per Host; SecureStore off-intent load; Host connect/disconnect (epoch)
- **Traced bug (not run):** Flip two tier switches in quick succession (before the first act's settings.get round trip returns): useProductTelemetry.ts:96-100 starts two consent.act calls that both read the same setting (consent.ts:113-125) and each write the whole value, so the second write restores the first tier; the page shows both changed optimistically, then the re-read reverts the first with no error. Separately, open the page with one Host connected and not held, then let a second Host with a pending notice connect: useReleaseOnOpen (ProductTelemetryScreen.tsx:51-57) has already set released, so its Reports stay held while the page that 'counts as seeing the notice' is open.
- **Tests:** settings/telemetry/consent.test.ts, actions.test.ts, model.test.ts, source.test.ts, TelemetryNotice.test.ts, LastReportSheet.test.ts cover the pure layers; none found for the hooks' ordering

### 19-8 · Thread → Share sheet (owner invites a Teammate)

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `ShareForm / usePlanLimits`
- **Where:** `apps/mobile/src/shared/ShareSheet.tsx:77`, `apps/mobile/src/shared/ShareSheet.tsx:84`, `apps/mobile/src/shared/ShareSheet.tsx:142`, `apps/mobile/src/shared/ShareSheet.tsx:143`, `apps/mobile/src/shared/ShareSheet.tsx:148`
- **Decided by:**
  - `account` (usePolarisAccounts().state): undefined|signed-in account
  - `host` (useRelay().hosts): undefined|linked
  - `busy` (useState<boolean>): false|true
  - `said` (useState<string|null>: one slot for both the success line and the failure): null|invited line|error message
  - `limits` (usePlanLimits: [] until usage.watch is collected after a 1500 ms timeout): [] (loading, failed or none)|limits
- **Intended states:** signed out, host not linked, editing, sharing, invited, failed
- **Raw combinations:** 48
- **Unguarded:**
  - busy=true with said from the previous attempt: 'Sharing...' sits under an earlier 'Invited @a...' or an earlier error
  - said (success or failure) stays after the login or role is edited, so the line describes a different invite than the form now shows; success and failure share one unstyled slot
  - limits === [] means loading, failed and 'no Plan Limits' alike, and they cannot arrive before the 1500 ms Stream.timeout: Share can be pressed before the Harness-login warning for a contributor has had a chance to show
  - the sheet closed mid-share (ShareSheet returns null, unmounting the form): the invite and Share still complete but the outcome is never shown, and reopening starts a blank form
- **Arrives asynchronously:** Account Server person/createInvite; shares.create on the Host; usage.watch Plan Limits
- **Tests:** shared/share.test.ts and login.test.ts cover shareSession and loginWarning; none found for the form

### 19-9 · Home → Shared with you: an Invite card's Open / Decline

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `InviteCard (SharedWithYou) with SharedProvider.accept / invitesOf`
- **Where:** `apps/mobile/src/shared/SharedWithYou.tsx:26`, `apps/mobile/src/shared/SharedWithYou.tsx:30`, `apps/mobile/src/shared/SharedWithYou.tsx:39`, `apps/mobile/src/shared/SharedWithYou.tsx:55`, `apps/mobile/src/shared/SharedProvider.tsx:88`
- **Decided by:**
  - `busy` (useState<boolean> in InviteCard): false|true
  - `failure` (useState<string|null> in InviteCard): null|message
  - `invite on the server` (Account Server): unanswered|accepted|declined
  - `invites` (SharedProvider state, replaced by refresh()): holds the invite|does not
  - `accepted` (SharedProvider state from the Keychain store): holds the Share|does not
- **Intended states:** unanswered, opening, declining, accepted (card gone, session listed), declined (card gone), failed
- **Raw combinations:** 24
- **Unguarded:**
  - accepted on the server and in `accepted`, but `invites` not yet refreshed (refresh is fire-and-forget): busy is already false, so the card still shows as an unanswered Invite with Open and Decline enabled, beside the same session in its owner's group
  - busy=true with failure from the previous attempt still showing
  - invitesOf maps an Account Server that did not answer to [] : after a failed refresh every pending Invite card disappears as if answered, with no error state
  - decline failed: refresh() still runs and can remove or keep the card independently of the failure line
- **Arrives asynchronously:** Account Server accept/decline; Keychain store.add; invites refresh; relay device keys
- **Traced bug (not run):** Accept an Invite whose share is not a session (isSession false, so there is no navigation): SharedProvider.accept (SharedProvider.tsx:212-215) stores the Share and returns before refresh() resolves, InviteCard sets busy=false (SharedWithYou.tsx:33), and the already accepted Invite renders with Open and Decline enabled until the invites round trip lands; a tap in that window sends a second accept or a decline for it.
- **Tests:** shared/invites.test.ts covers inviteRows/sharedGroups; none found for InviteCard or SharedProvider

### 20-2 · Thread composer notice strip (pending requests, '+n', Approve/Deny)

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `PendingRequests / Notice / Permission`
- **Where:** `apps/mobile/src/thread/PendingRequests.tsx:507-557`, `apps/mobile/src/thread/PendingRequests.tsx:148-153`, `apps/mobile/src/thread/PendingRequests.tsx:209-234`, `apps/mobile/src/thread/PendingRequests.tsx:432-442`
- **Decided by:**
  - `all` (useState in PendingRequests (the '+n' / 'Less' toggle)): true|false
  - `strip.more` (stripOf(requests…)): 0 | >0
  - `open` (useState in Notice (permission detail)): true|false
  - `wraps` (useState in Permission, set once by onTextLayout, never cleared): true|false
  - `notice.compact` (stripOf/noticesOf): true|false
  - `roomy` (useWindowDimensions().fontScale): true|false
- **Intended states:** nothing, one notice compact, one notice whole, all notices listed, working, secret settled
- **Raw combinations:** 64
- **Unguarded:**
  - all=true with more=0: the toggle is hidden and `opened` is false, but `all` is kept; when a second request arrives later (more>0) the strip opens to the full scrolling list unasked
  - wraps=true (latched) with open toggled: `whole = open || !compact || wraps || !roomy` stays true, so tapping the headline toggles `open` with no visible change, and the compact detail Text that measures wrapping is no longer rendered so it can never un-latch
  - notice.kind==='working' is decided by stripOf from `workingSince !== null` and re-checked in Notice against props.workingSince (two reads of one prop in two places)
- **Arrives asynchronously:** requests arriving and leaving on the session feed; onTextLayout measurement
- **Traced bug (not run):** Open '+1' with two pending requests, answer both (more drops to 0 while all stays true); when two requests are pending again the strip renders expanded (ScrollView at EXPANDED_SHARE of the screen) without a tap. PendingRequests stays mounted because Composer always passes `requests` in ThreadScreen.
- **Tests:** apps/mobile/src/composer/strip.test.ts and apps/mobile/src/thread/requests.test.ts cover stripOf/requestCard; nothing covers the component's all/open/wraps state

### 20-7 · A Visualization card in the thread and its expanded sheet

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `VisualizationCard`
- **Where:** `apps/mobile/src/visualization/VisualizationCard.tsx:207-237`, `apps/mobile/src/visualization/VisualizationCard.tsx:242-251`, `apps/mobile/src/visualization/VisualizationCard.tsx:255-306`
- **Decided by:**
  - `visualization.drawing` (visualizationOf(call)): true|false
  - `revised` (prop, revisedIds over every Turn): true|false
  - `openedRevision` (useState): true|false
  - `live` (prop, liveVisualizations(rows, onScreen)): true|false
  - `expanded` (useState): true|false
  - `sheeted` (useState (sheet joined the host once)): true|false
  - `stopped` (useState, set by the frame's refused navigation): true|false
  - `height` (useState / module map, reported by the frame): null|number
- **Intended states:** drawing, inline, inline overflowing (Tap to expand), expanded in sheet, revised (collapsed), revised opened, stopped, off screen (place kept)
- **Raw combinations:** 128
- **Unguarded:**
  - revised becomes true while expanded=true and openedRevision=false: the early return renders only the Revised line, so ExpandedSheet unmounts and the sheet vanishes without its close animation or flushState; `expanded` stays true
  - then openedRevision=true with the stale expanded=true: the sheet opens at once and the inline body is empty (`live && !expanded`), so tapping 'Revised below' opens a full-height sheet
  - live=false with height=null: an empty 260pt body with no placeholder (by design for off-screen cards, but also the first paint of a card that was never measured)
  - live=false with expanded=true: the sheet's frame ignores `live`, so the cap on live WebViews does not apply to it
  - stopped with revised && openedRevision: the Revised line is the title and Stopped the body; the expand affordances are gated separately by `stopped` and `revised`
- **Arrives asynchronously:** a later visualize call completing (revised); frame height messages; viewability changes (live); refused navigation (stopped)
- **Traced bug (not run):** Expand a Visualization, and while its sheet is open the agent revises it (a later visualize call with `replaces`): line 236 returns the Revised line alone, dropping the sheet; tap that line and lines 276 and 298-305 reopen the sheet because `expanded` was never cleared.
- **Tests:** apps/mobile/src/visualization/model.test.ts covers visualizationOf/revisedIds; nothing covers the card's state

### 17-10 · Constellation screen → which sheet is open

**Low** · derived · size S · product-of-flags, split-decision, css-hidden

- **Component:** `ChartedThread + ClaimSheet / TaskSheet`
- **Where:** `apps/mobile/src/constellation/ConstellationScreen/index.tsx:114`, `apps/mobile/src/constellation/ConstellationScreen/index.tsx:115`, `apps/mobile/src/constellation/ConstellationScreen/index.tsx:133`, `apps/mobile/src/constellation/ConstellationScreen/index.tsx:139`, `apps/mobile/src/constellation/ConstellationScreen/sheets.tsx:43`
- **Decided by:**
  - `sheet` (useState<OpenSheet>): null|task|tasks|claim|stats
  - `lastClaim` (useState, kept while the claim sheet closes): null|taskId
  - `star for sheet.taskId` (starChartOf(source)): found|gone
  - `claimDetail(source, lastClaim)` (fold): null|detail
- **Intended states:** none, task sheet, all tasks, claim sheet, stats sheet
- **Raw combinations:** 40
- **Unguarded:**
  - sheet={kind:'claim'} with claimDetail=null (the attempt was sent back or replaced while open): ClaimSheet computes open=false itself, the sheet slides away, `sheet` still says claim, and the sheet opens again by itself when the task's next attempt claims
  - sheet={kind:'task'} with the star gone from the chart: TaskSheet closes on detail=null, `sheet` and selectedTaskId keep the id, and it reopens if the task returns
  - sheet.kind=claim with sheet.taskId ≠ lastClaim is representable: the open flag reads `sheet`, the content reads `lastClaim`
  - four InstrumentSheets stay mounted and each derives its own open flag; task→claim closes one and opens the other in the same render
- **Arrives asynchronously:** the constellation fold (tasks, attempts, claims)
- **Tests:** none found (ConstellationScreen/wiring.test.ts covers claimNotice and chipReading)

### 17-12 · Unfolded Duo → context pane beside a thread

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `ContextPane / ContextView`
- **Where:** `apps/mobile/src/duo/ContextPane.tsx:151`, `apps/mobile/src/duo/ContextPane.tsx:159`, `apps/mobile/src/duo/ContextPane.tsx:178`, `apps/mobile/src/duo/ContextPane.tsx:179`, `apps/mobile/src/duo/ContextPane.tsx:226`
- **Decided by:**
  - `data.fold` (useSessionContext): null|fold
  - `context` (contextOf(turns, findings, focus)): null|TurnContext
  - `files.kind` (useTurnFiles): loading|working|ready|failed
  - `failure` (useState, set by each submit's result, cleared when a send starts): null|string
  - `submission state per slot` (useReviewSubmissions): none|sending|sent|failed
- **Intended states:** connecting, nothing focused, diff loading, turn working, diff ready, diff failed (findings stay), send failed
- **Raw combinations:** 128
- **Unguarded:**
  - failure non-null after the focus moves to another file or Turn: the pane-level line stays above a diff it has nothing to do with until the next send
  - two submissions in flight: each resolves into the same `failure`, so a later success (null) erases an earlier failure and a late failure appears with no pointer to its finding
  - context=null with fold non-null and failure non-null: the empty hint replaces the pane and the failure is not shown
  - connecting is read only when context is null; a fold that is present but whose Host is away has no state here
- **Arrives asynchronously:** review submissions (ask to fix, verdict); git.diff for the focused Turn; session fold and findings
- **Tests:** apps/mobile/src/duo/context.test.ts and contextRows.test.ts (pure parts only)

### 17-13 · Review → full-screen file diff pager

**Low** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `FileDiffScreen`
- **Where:** `apps/mobile/src/diff/FileDiffScreen.tsx:158`, `apps/mobile/src/diff/FileDiffScreen.tsx:162`, `apps/mobile/src/diff/FileDiffScreen.tsx:165`, `apps/mobile/src/diff/FileDiffScreen.tsx:170`, `apps/mobile/src/diff/FileDiffScreen.tsx:183`
- **Decided by:**
  - `index` (prop (caller's state)): 0..n-1|out of range
  - `shown` (useRef: the page the pager last settled on or was sent to): 0..n-1
  - `pager offset` (FlatList scroll position): page|between pages
  - `layout` (window width > height): unified|split
  - `current (FilePageHandle)` (ref bound to the page whose index equals `index` at render): null|page handle
- **Intended states:** page i settled, scrolling to page j (programmatic), swiping, rotated (pager remounted)
- **Raw combinations:** 48
- **Unguarded:**
  - files[index] undefined (the file list shrank under the screen): an empty View with no header, so no Back button
  - index ≠ shown ≠ pager offset during an animated scrollToIndex: a swipe that settles mid-way calls onIndexChange(page) from the old `index` closure and can bounce the caller's index back
  - `current` points at the page rendered for the previous index until the list re-renders: the hunk stepper steps the file that was open, or nothing (ref unset) for a page outside the render window
  - rotation changes pageWidth and remounts the list by key while `shown` keeps the old page
- **Arrives asynchronously:** momentum scroll end; rotation; caller replacing `files`
- **Tests:** apps/mobile/src/diff/rows.test.ts and align.test.ts (rows only; pageAt and the pager have none)

### 17-14 · Working dither (session tiles, constellation rail glyph)

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `Dither / useFade`
- **Where:** `apps/mobile/src/dither/Dither.tsx:46`, `apps/mobile/src/dither/Dither.tsx:47`, `apps/mobile/src/dither/Dither.tsx:50`, `apps/mobile/src/dither/Dither.tsx:68`, `apps/mobile/src/dither/Dither.tsx:105`
- **Decided by:**
  - `moving` (prop): false|true
  - `leaving` (prop): false|true
  - `dim` (prop): false|true
  - `reduceMotion` (shared clock snapshot): false|true
  - `clock value` (shared clock snapshot): null|Animated.Value
  - `opacity` (Animated.Value in a ref, driven by effects): 0|fading|1
- **Intended states:** still (Starting, dim), fading in, working, leaving (fading out), reduced motion (still first frame)
- **Raw combinations:** 32
- **Unguarded:**
  - moving true→false while the fade-in runs: the cleanup stops the animation and the effect returns early, so the still pattern stays at a partial opacity
  - leaving=true then moving=false: opacity stays at 0 (or mid-fade) and the still field is invisible; nothing resets it
  - leaving=true with moving=false from the start: no fade runs and the field stays fully visible
  - dim=true with moving=true: a half-opacity moving field, which no caller's state names
- **Arrives asynchronously:** Reduce Motion setting; shared frame clock start/stop; 200 ms fade
- **Tests:** apps/mobile/src/dither/clock.test.ts and strip.test.ts (clock and art; not the fade)

### 17-2 · iPhone Duo postures around the Link gate

**Low** · derived · size S · split-decision, css-hidden

- **Component:** `DuoShell + Screen`
- **Where:** `apps/mobile/src/duo/DuoShell.tsx:93`, `apps/mobile/src/duo/DuoShell.tsx:99`, `apps/mobile/src/duo/DuoShell.tsx:152`, `apps/mobile/src/duo/DuoShell.tsx:183`, `apps/mobile/src/duo/DuoShell.tsx:210`
- **Decided by:**
  - `arrangement.kind` (arrangementOf(usePosture(), navigation.top)): single|context|aside|span|laptop|monitor
  - `navigation.top.screen` (useNavigation()): tabs|thread|newSession|constellation|review|link|telemetry
  - `mustLink || pairing` (Screen (child), from relay/shared stores): false|true
- **Intended states:** single, thread + context pane, screen + aside note, constellation span, laptop, monitor over tabs
- **Raw combinations:** 84
- **Unguarded:**
  - monitor (half-folded, top route tabs) while Screen shows LinkScreen: DuoShell sets display:none on the primary and draws Monitor over it, so the link gate is mounted but hidden; DuoShell decides from the route, Screen from the stores
  - aside (unfolded, top route tabs) while Screen shows LinkScreen: the second half says 'Open an agent session, and what you tap in it shows here.' beside the link screen
  - span and monitor keep the primary screen mounted under display:none: its timers, subscriptions and any open sheet stay alive unseen
- **Arrives asynchronously:** posture changes; relay/shared stores loading
- **Traced bug (not run):** Half-folded Duo, release build with no Host: navigation.top is tabs, arrangementOf returns monitor, primaryStyle returns HIDDEN, so the LinkScreen that Screen returns (App.tsx:144) is not visible and the Monitor shows instead.
- **Tests:** apps/mobile/src/duo/arrangement.test.ts covers arrangementOf only

### 17-4 · Thread → message attachment thumbnails

**Low** · temporal · size S · sequence-in-flags

- **Component:** `Thumbnail / useImage`
- **Where:** `apps/mobile/src/attachments/Thumbnails.tsx:30`, `apps/mobile/src/attachments/Thumbnails.tsx:36`, `apps/mobile/src/attachments/Thumbnails.tsx:43`, `apps/mobile/src/attachments/Thumbnails.tsx:50`, `apps/mobile/src/attachments/Thumbnails.tsx:65`
- **Decided by:**
  - `state.kind` (useState<ImageState>): loading|ready|none
  - `live` (useLiveHost(useHost(hostId))): null|LiveHost
  - `disk cache hit` (diskCache.uri(attachment.id)): null|uri
- **Intended states:** loading (reserved box), ready (image), none (name chip), waiting for the Host
- **Raw combinations:** 12
- **Unguarded:**
  - kind=none with live non-null: the effect lists state.kind as a dependency, so the loading→none transition re-runs it and reads the attachment from the Host a second time before settling
  - kind=loading with live=null is 'waiting for the Host' and with live non-null is 'reading': one value for two states, told apart only inside the effect's resolver
  - kind=none is terminal until `live` changes identity; nothing retries a read that failed for a transient reason
- **Arrives asynchronously:** attachments.read + blob take; disk cache write; Host reconnect
- **Traced bug (not run):** An image the Host can no longer serve: first run resolves null → setState({kind:'none'}); state.kind changed so the effect runs again, loadImage finds no in-flight read (deleted in finally) and issues a second attachments.read, which fails again.
- **Tests:** apps/mobile/src/attachments/load.test.ts covers loadImage, not the hook

### 17-7 · Composer → mic (dictation)

**Low** · temporal · size S · product-of-flags, split-decision

- **Component:** `useVoiceInput`
- **Where:** `apps/mobile/src/composer/useVoiceInput.ts:33`, `apps/mobile/src/composer/useVoiceInput.ts:34`, `apps/mobile/src/composer/useVoiceInput.ts:48`, `apps/mobile/src/composer/useVoiceInput.ts:74`, `apps/mobile/src/composer/useVoiceInput.ts:84`
- **Decided by:**
  - `able` (live Host capabilities include voice): false|true
  - `current` (openMic per connection + stream): null|Mic
  - `state.listening` (MicState mirrored from mic.ts): false|true
  - `state.failure` (MicState): null|string
- **Intended states:** no mic (Host can't transcribe), idle, listening, stopped with a reason
- **Raw combinations:** 16
- **Unguarded:**
  - able=false with listening=true (the Host drops mid-dictation): the hook returns null, so the mic button and its Stop disappear while the Mic operation may still be current; callers' `voice?.release()` on Send/Queue is skipped because voice is null
  - able=false with failure non-null: why the dictation stopped is never shown
  - listening=true with failure non-null is representable in MicState (begin emits listening before startAudio fails, then release and failure arrive as two emits)
- **Arrives asynchronously:** microphone permission; audio stream start; dictation stream from the Host; Connection State
- **Tests:** apps/mobile/src/composer/mic.test.ts and voice.test.ts cover mic.ts; the hook's `able` gating has none

### 18-7 · Review: a Risk Finding card (inline in the diff and as a well)

**Low** · derived · size M · product-of-flags, split-decision

- **Component:** `FindingRowView/Card and FindingWell`
- **Where:** `apps/mobile/src/review/FindingCard.tsx:88`, `apps/mobile/src/review/FindingCard.tsx:90`, `apps/mobile/src/review/FindingCard.tsx:123`, `apps/mobile/src/review/FindingCard.tsx:147`, `apps/mobile/src/review/FindingCard/Well.tsx:122`
- **Decided by:**
  - `asking` (useState in Card / FindingWell): true|false
  - `sent` (parent set built from the fix slot, only when its kind is sent): true|false
  - `fix / verdict slot state` (useReviewSubmissions in ReviewScreen; sending and failed never reach the card): none|sending|sent|failed
  - `finding.status` (Risk Summary): open|dismissed|...
  - `expanded` (parent set of opened finding ids): true|false
- **Intended states:** folded, open, asking why not a problem, fix sending, fix sent, dismissed
- **Raw combinations:** 64
- **Unguarded:**
  - fix slot sending: the button still reads 'Ask <harness> to fix' and is enabled, so it can be tapped again
  - fix or verdict failed: the card shows nothing; the failure is a notice in the action bar
  - status=dismissed with asking=true or expanded: the reasons list and 'Ask to fix' still show on a finding already dismissed
  - a verdict sent: neither thumb reflects it, so both can be sent in turn
- **Arrives asynchronously:** submissions.submit for fix and verdict; the Risk Summary refreshing finding.status
- **Tests:** none found for the cards; review/submissions.test.ts covers the slots

### 18-8 · The aggregate Live Activity (Lock Screen and Dynamic Island)

**Low** · temporal · size M · sequence-in-flags

- **Component:** `useDriver and useEndOnUnlink in useLiveActivity`
- **Where:** `apps/mobile/src/live/useLiveActivity.ts:84`, `apps/mobile/src/live/useLiveActivity.ts:100`, `apps/mobile/src/live/useLiveActivity.ts:105`, `apps/mobile/src/live/useLiveActivity.ts:115`, `apps/mobile/src/live/useLiveActivity.ts:117`
- **Decided by:**
  - `running.current` (ref, starts true, set by whichever native call settles last): true|false
  - `idleSince.current` (ref written during render): null|timestamp
  - `content.busy` (liveContent(hosts)): true|false
  - `foreground` (AppState): true|false
  - `linkedNow / wasLinked` (relay identity prop and a ref): true|false each
- **Intended states:** not showing, showing and working, showing and idle, ended
- **Raw combinations:** 64
- **Unguarded:**
  - an `end` that settles after a later `show` leaves running=false while the activity shows: once idle, liveAction returns 'none' and it is neither updated nor ended
  - a rejected start/update/end keeps the old `running` (the rejection handler does nothing), so the flag and the activity can disagree until the next show
  - useEndOnUnlink's end() and the driver's show can cross on a quick relink
- **Arrives asynchronously:** native start/update/end promises; Host feeds changing content; AppState changes; the coalescing and idle timers
- **Tests:** apps/mobile/src/live/content.test.ts covers the pure liveAction/liveContent; none found for the driver

### 18-9 · Link this iPhone / Link another Mac: the scan sheet's viewfinder

**Low** · derived · size S · product-of-flags

- **Component:** `Viewfinder (Camera, Caption)`
- **Where:** `apps/mobile/src/link/Viewfinder.tsx:31`, `apps/mobile/src/link/Viewfinder.tsx:33`, `apps/mobile/src/link/Viewfinder.tsx:48`, `apps/mobile/src/link/Viewfinder.tsx:121`
- **Decided by:**
  - `permission` (useCameraPermissions()): null (not read yet)|response
  - `permission.granted` (same): true|false
  - `permission.canAskAgain` (same): true|false
  - `scanning` (step.kind === "scan"): true|false
- **Intended states:** reading permission, ask for the camera, camera off in Settings, scanning, still frame
- **Raw combinations:** 16
- **Unguarded:**
  - permission=null (not read yet) renders as 'Allow the camera to scan the code' with a live button, also for a user who already allowed it
  - granted=false, canAskAgain=true after a request is in flight: nothing marks the pending request, so the button can be pressed again
- **Arrives asynchronously:** the camera permission read and request
- **Tests:** none found (link/linking.test.ts and model.test.ts cover the steps, not the camera)

### 19-11 · Shared session thread - a queued Turn's Edit / Cancel row

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `QueuedTurns Row`
- **Where:** `apps/mobile/src/shared/QueuedTurns.tsx:38`, `apps/mobile/src/shared/QueuedTurns.tsx:41`, `apps/mobile/src/shared/QueuedTurns.tsx:53`, `apps/mobile/src/shared/QueuedTurns.tsx:69`
- **Decided by:**
  - `editing` (useState<string|null>): null|draft
  - `mayChangeQueued(queued, viewer)` (queue feed + viewer role): false|true
  - `edit/cancel command` (shared.editQueued / cancelQueued, fired with void): idle|in flight|refused
  - `queued.prompt` (queue feed): unchanged|changed under the edit
- **Intended states:** shown, editing, saving, saved, refused
- **Raw combinations:** 24
- **Unguarded:**
  - editing !== null with mayChangeQueued false (role or author changed mid-edit): the TextInput stays but the trailing slot renders null, so there is no Save and no way out but the keyboard's Done
  - editing has no cancel: the only exits are Save, which sends, or emptying the field
  - after Save the row shows the old prompt until the feed catches up, and a refused editQueued/cancelQueued is dropped (void), so saved, pending and refused look identical
  - the queued Turn is sent or edited by someone else while editing: the row unmounts or the draft silently overwrites the newer prompt
- **Arrives asynchronously:** queue feed; editQueued / cancelQueued results
- **Tests:** shared/queue.test.ts covers mayChangeQueued and pausedLine; none found for the row

### 19-3 · Accept with open Criticals - the Critical confirmation sheet (Review and the review queue)

**Low** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `useAcceptReview`
- **Where:** `apps/mobile/src/review/accept/useAcceptReview.ts:43`, `apps/mobile/src/review/accept/useAcceptReview.ts:56`, `apps/mobile/src/review/accept/useAcceptReview.ts:66`, `apps/mobile/src/review/ReviewTab/actions.tsx:58`, `apps/mobile/src/review/ReviewTab/actions.tsx:99`
- **Decided by:**
  - `asking` (useState<boolean>): false|true
  - `ready` (canAccept(state) from AcceptState): false|true
  - `criticals` (openCriticals(findings)): none|some
- **Intended states:** closed, confirming, accepted despite
- **Raw combinations:** 8
- **Unguarded:**
  - asking=true with ready=false (accept state goes to checking/sending, e.g. risk back to loading on a reconnect per 19-1): the sheet closes because `confirming` is derived, but asking stays latched, so the sheet reopens by itself when ready returns, without a tap
  - asking=true with criticals emptied (dismissed from the Desktop App) and a new Critical arriving later: the confirmation opens unprompted for a Critical the user never tapped Accept on
  - confirm() with ready=false: asking is cleared and the Criticals are remembered as acknowledged, but onAccept is not called, so the next Accept skips the confirmation without one having completed
  - the queue's onAsk (actions.tsx:99) relies on the sheet's own dismiss(), ReviewView's (ReviewView.tsx:259) calls dismiss() itself as well: two owners of the close step
- **Arrives asynchronously:** AcceptState and findings change while the sheet is open (risk summary stream, submissions store)
- **Tests:** accept/confirmation.test.ts covers needsConfirmation/acknowledge; none found for the hook

### 20-1 · Mobile App instrument sheets (every bottom sheet: open, detents, dismiss)

**Low** · temporal · size M · sequence-in-flags

- **Component:** `SheetFrame / useSheetMotion (useLifecycle, useFollowHeights)`
- **Where:** `apps/mobile/src/sheet/motion.ts:88-132`, `apps/mobile/src/sheet/motion.ts:158-236`, `apps/mobile/src/sheet/frame.tsx:125-133`
- **Decided by:**
  - `open` (InstrumentSheet prop): true|false
  - `mounted` (useState in useLifecycle, cleared only by an animation callback with finished===true): true|false
  - `index` (Reanimated shared value): -1 (dismissing) | detent index
  - `resting / goingTo` (useState, React-side copies of the detent): detent index each
  - `reduced` (useReducedMotion()): true|false
  - `animation finished` (withSpring/withTiming callback): true|false
- **Intended states:** closed (unmounted), opening, resting at detent, settling between detents, dismissing, closed
- **Raw combinations:** 32
- **Unguarded:**
  - open=false, mounted=true, dismiss animation cancelled (finished=false): the only path to setMounted(false) is the finished callback, so the frame stays mounted with pointerEvents none. goTo() from the Grabber's accessibility action calls cancelAnimation(visible) and settles to a detent without checking open or index===-1, so a closing sheet can spring back up while open=false
  - open=true, index=-1, visible=0: settleTo's dismiss branch closes the sheet on the UI thread and only asks the parent via onClose; a parent that keeps open=true leaves an invisible mounted sheet whose root has pointerEvents 'auto' (scrim) over the screen
  - reduced flips between close and reopen: a reduced close fades opacity and leaves visible at the detent height, so the next non-reduced open springs from that height (no slide-in)
  - three copies of the detent (index shared value, resting, goingTo) are written from different places (open effect, settleTo, finished callback); layoutHeight reads resting/goingTo while the gesture reads index
- **Arrives asynchronously:** Reanimated animation-finished callbacks (scheduleOnRN); keyboard show/hide events changing heights; pan gesture release
- **Tests:** apps/mobile/src/sheet/detents.test.ts covers detent maths only; nothing covers the open/close lifecycle

### 20-3 · New session's first send: the celestial rising into the thread header (MX-AS)

**Low** · temporal · size S · sequence-in-flags, split-decision

- **Component:** `useRise / RiseLayer / RiseHorizon`
- **Where:** `apps/mobile/src/thread/Rise.tsx:81-99`, `apps/mobile/src/thread/Rise.tsx:102-120`, `apps/mobile/src/thread/Rise.tsx:123-140`, `apps/mobile/src/thread/Rise.tsx:160-171`
- **Decided by:**
  - `rise` (ThreadScreen prop (route param)): true|false
  - `reduced` (useReducedMotion(), read once for landed and live for horizon): true|false
  - `landed` (useState, set only by the animation's finished callback): true|false
  - `slot (to)` (Header onLayout): null|point
  - `top (from)` (transcript onLayout): null|point
- **Intended states:** no rise, waiting for both measurements, rising, landed (horizon fading), landed
- **Raw combinations:** 32
- **Unguarded:**
  - rise=true, landed=false, slot=null forever: RiseLayer renders nothing until both ends are measured and nothing else lands it, so with a caller-supplied `header` (no Header slot onLayout) the horizon stays over the transcript's top and `rising` stays true. Not reachable today: only ThreadRoute passes rise and it passes no header
  - rise=true, animation ends with finished!==true: land() is never called and there is no fallback, so the header slot stays at opacity 0 and the horizon never fades
  - landed=true from `reduced` at mount, then reduced turns off: `horizon = rise && !reduced` becomes true, FadingHorizon mounts at opacity 1 and fades, flashing a horizon over a thread that never rose
  - `rising` hides the header slot (Header) while RiseLayer decides separately from from/to whether anything is drawn in its place: slot empty and no rising celestial while a measurement is missing
- **Arrives asynchronously:** onLayout of the header slot and the transcript; Reanimated finished callback; Reduce Motion changes
- **Tests:** none found

## Desktop App · session

### 10-1 · Session composer: steers and queued follow-ups (the outbox bubbles under the conversation)

**High** · temporal · size L · sequence-in-flags, product-of-flags

- **Component:** `useOutbox / deliver / useSendQueued / settleOutbox`
- **Where:** `apps/desktop/src/renderer/features/session/outbox.ts:63`, `apps/desktop/src/renderer/features/session/outbox.ts:99`, `apps/desktop/src/renderer/features/session/outbox.ts:136`, `apps/desktop/src/renderer/features/session/model/outbox.ts:20`, `apps/desktop/src/renderer/features/session/model/outbox.ts:111`
- **Decided by:**
  - `entry.kind` (SessionUi.outbox (zustand, state.ts)): steer|queued
  - `entry.status` (SessionUi.outbox): waiting|sending|sent|failed
  - `entry.turnId / entry.baseline` (set at send time from model.turns): TurnId|null x number (UserMessage count for a steer, loaded Turn count for a follow-up)
  - `entry.commandId / entry.asTurn / entry.error` (patched by deliver, retry, subagentSteers): string|undefined x bool|undefined x string|null
  - `ready / canSteer` (composerMode() in SessionIntent): bool x bool
  - `recall (held id)` (SessionUi.recall): id|null
  - `model.turns` (session feed (events, Snapshot, older pages)): array whose length is the LOADED Turns, not the session's count
  - `Intent column mounted` (React (effects only run while SessionIntent shows this session)): bool
- **Intended states:** steer: sending, steer: sent, waiting to land, steer: landed (dropped), steer: failed (refused or Turn ended), follow-up: waiting for the Turn in flight, follow-up: sending, follow-up: sent, waiting for its Turn, follow-up: started (dropped), follow-up: failed, held in the composer for editing
- **Raw combinations:** 512
- **Unguarded:**
  - follow-up 'sent' + model.turns shrinks or grows by anything other than its own Turn: settleOutbox drops it only when turns.length > baseline (model/outbox.ts:150), but turns.length counts loaded Turns; a Snapshot (last page only) can leave length <= baseline so the entry stays 'sent' forever, and an older page merging in (older.ts) raises length so it is dropped before its Turn exists
  - any follow-up stuck in sending/sent makes nextQueued return null (model/outbox.ts:170), so every later 'waiting' follow-up never sends
  - follow-up 'waiting' + this session not shown in an Intent column: useSendQueued is an effect of the mounted view (outbox.ts:107, only caller SessionIntent.tsx:133), so the Turn ends and nothing sends until the user comes back
  - retry(id) (outbox.ts:136) acts on an entry in any status and reads the render's outbox; the Subagent pane needed claimFailed (state.ts:148) for the same flow, the main composer path does not use it
  - failed steer retried after its Turn ended becomes kind 'queued' with turnId null but keeps the steer's commandId (outbox.ts:151): a queued entry that still names a steer command
  - deliver's dispatch promise patches status by id whenever it resolves (outbox.ts:79): a result that lands after the entry was re-queued, retried or settled overwrites the newer status
  - steer 'sending' when its Turn ends: settleSteer ignores it until the dispatch answers (model/outbox.ts:116); the bubble shows sending on a finished Turn
- **Arrives asynchronously:** dispatch() result per entry; session feed events (UserMessage landing, Turn start/end); Snapshot after reconnect replacing model.turns; session.turns older page merged into model.turns; composerMode flipping ready/canSteer
- **Traced bug (not run):** Believed reachable, traced in code, not run: a queued follow-up is dispatched with baseline = model.turns.length (outbox.ts:111). If a resync Snapshot arrives before its Turn shows as an event (applySessionItem Snapshot replaces turns with the feed's last page, store/sessionModel.ts:680), turns.length can be <= baseline (e.g. 25 loaded Turns, Snapshot carries 20 including the new one), so the entry never settles: it stays as a pending 'sent' bubble and nextQueued stays busy, so later follow-ups are never sent. Separately: queue a follow-up with Cmd+Enter during a Working Turn, select another session, and it is not sent when the Turn ends (effect unmounted).
- **Tests:** model/outbox.test.ts (settleOutbox, nextQueued), outbox.test.tsx (hook); neither covers a Snapshot or paged Turns changing turns.length, nor an unmounted view

### 10-11 · New session page (composer, Harness and model choice, placement, permission mode, Fork a turn, submit)

**High** · temporal · size L · product-of-flags, sequence-in-flags, sibling-conditionals

- **Component:** `NewSessionPage`
- **Where:** `apps/desktop/src/renderer/features/session/ui/NewSessionPage.tsx:81`, `apps/desktop/src/renderer/features/session/ui/NewSessionPage.tsx:91`, `apps/desktop/src/renderer/features/session/ui/NewSessionPage.tsx:133`, `apps/desktop/src/renderer/features/session/ui/NewSessionPage.tsx:209`, `apps/desktop/src/renderer/features/session/ui/NewSessionPage.tsx:221`
- **Decided by:**
  - `picked / choice` (useState + fallback from async availability): null|harness|fork
  - `option.startable` (useAvailability (async; undefined for a fork choice)): undefined|true|false
  - `loading` (useAvailability): bool
  - `fork / forkSession` (useState (see 10-10)): null|value x null|id
  - `gated.waiting / gated.note` (useGrantedChoice (async model listing)): bool x null|string
  - `busy` (useState): bool
  - `placement / permissionPick / models` (useState, not keyed by Host or Workspace): null|choice each
  - `workspace` (host model): undefined|Workspace
- **Intended states:** Workspace not loaded, checking harnesses, no harness ready, Harness chosen and startable, Harness chosen, needs setup, Fork a turn: choosing a source, Fork a turn: ready, waiting on a gated model, submitting, started, refused
- **Raw combinations:** 864
- **Unguarded:**
  - choice 'fork' + fork null (no source yet) + availability loaded: hue is null (NewSessionPage.tsx:308), so the picker renders NoHarnessChip, which says 'No harness ready' (harness/ui/HarnessChip.tsx:252); one null stands for 'checking', 'none ready' and 'fork source not chosen'
  - choice 'fork' + the forked session's Harness not startable: startable is `option?.startable ?? choice.kind === 'fork'` (:298), true for every fork; Send is enabled and no SetupNote shows (ForkDialog handles the same case with `blocked`)
  - fork submit where ForkSession lands and SendTurn is refused: sendAll returns true (:139), so the draft and attachments are cleared and the page navigates as if the prompt went
  - busy + navigation away: the promise still clears this Workspace's draft and calls onStarted, selecting the new session wherever the user is now
  - props change to another Host or Workspace on the same instance (Columns.tsx:80 has no key; HostMenu/WorkspaceMenu switch in place): picked, models, permissionPick, placement, forkSession, fork and busy carry over, e.g. a placement or fork source picked for one Workspace applied to a start in another
  - option not startable + noneReady: SetupNote hidden (:452) and the chip disabled; what explains it lives in HarnessChoiceRow, a different component deciding from the same options
- **Arrives asynchronously:** Harness availability; model listing for a gated saved model; send(StartSession) / send(ForkSession) then send(SendTurn); uploads; source session feed (via ForkSource); Workspace arriving in the host model
- **Traced bug (not run):** Believed reachable, traced in code, not run: (1) choose 'Fork a turn' before picking a source session, with Harnesses ready: the composer's picker reads 'No harness ready'. (2) Fork a turn with a prompt: if the Daemon accepts ForkSession and refuses the following SendTurn, sendAll reports started, the draft is cleared and the fork opens; the prompt is gone and only a 'Couldn't send' toast says so.
- **Tests:** ui/newSessionFocus.test.tsx, ui/newSessionGated.test.tsx, model/newSession.test.ts; no test found for the fork path's partial failure or for fork without a source

### 11-2 · Agent Session → composer (what ↵, ⌘↵ and esc do)

**High** · temporal · size L · product-of-flags, split-decision, sequence-in-flags

- **Component:** `SessionComposer`
- **Where:** `apps/desktop/src/renderer/features/session/ui/SessionComposer.tsx:100`, `apps/desktop/src/renderer/features/session/ui/SessionComposer.tsx:138`, `apps/desktop/src/renderer/features/session/ui/SessionComposer.tsx:149`, `apps/desktop/src/renderer/features/session/ui/SessionComposer.tsx:239`, `apps/desktop/src/renderer/features/session/ui/SessionComposer.tsx:274`
- **Decided by:**
  - `mode.kind` (composerMode() over session.state, lastTurn.status, pendingApprovals, question, canSteer): send|steer|queue|answer|blocked
  - `chrome.composer` (useSessionChrome() (another surface owns the composer)): undefined|owner
  - `shell.active` (useShellMode()): true|false
  - `aside` (asideQuestion(ui.draft)): null|question
  - `ui.recall` (useSessionUi() store): null|held message
  - `isWorking` (model.turns.at(-1).turn.status === 'working'): true|false
  - `session.state === 'working'` (session store): true|false
  - `attachments && !steersAttachments` (ui.attachments, Harness models, Host capability): true|false
- **Intended states:** send a Turn, steer, queue a follow-up, answer a question, blocked, recalled message being edited, shell command, aside (/btw), draft handed to another owner
- **Raw combinations:** 640
- **Unguarded:**
  - canSubmit and submit decide separately: canSubmit is true whenever ui.recall !== null (line 450), but submit() skips recall.submit when chrome.composer is set (line 275), so with a held message and another owner ↵ is enabled and sends the draft elsewhere while the held message stays held
  - lastTurn.status === 'working' while session.state !== 'working' (needs-you, limited): no working strip and no Stop button (line 354 needs both), yet esc still calls stopper.stop (line 472 reads isWorking alone) and useElapsed/useWorkingVerbs keep running
  - mode.kind === 'answer' with the request gone or typedStep() null: answerQuestion returns null and submit falls back to the precomputed `command` (line 299), a second decider for the same answer
  - the order of the early returns in submit()/queue() (recall → routed → mode.queue → command null → steer-with-attachments → steer → answer → send) is the only thing ranking nine outcomes; nothing names which one a given draft is in
- **Arrives asynchronously:** send() result that restores the kept draft on failure; askFromComposer() result; chrome.composer.onSubmit promise; Session State and Turn status events from the Host arriving between keystroke and dispatch
- **Tests:** model/intent.test.ts, model/sendRoute.test.ts, ui/useRecall.test.tsx, ui/DraftComposer.test.tsx, ui/stopping.test.tsx cover the parts; nothing found that tests SessionComposer's submit() routing as a whole

### 09-11 · Sidebar session menu → Fork… (opens the session's fork dialog)

**Medium** · temporal · size S · sequence-in-flags, split-decision

- **Component:** `requestFork / useForkRequest (with SessionMenu and SessionIntent)`
- **Where:** `apps/desktop/src/renderer/features/session/forkRequest.ts:10`, `apps/desktop/src/renderer/features/session/forkRequest.ts:12`, `apps/desktop/src/renderer/features/session/forkRequest.ts:16`, `apps/desktop/src/renderer/features/session/forkRequest.ts:20`, `apps/desktop/src/renderer/features/sessions/ui/SessionMenu.tsx:112`
- **Decided by:**
  - `pending` (module store: one session key for the whole app, cleared only when open() returns true): null|this session|another session
  - `menu offers Fork…` (SessionMenu: turnCount > 0 && !archived && session.fork capability): true|false
  - `canFork` (SessionIntent: known Harness && a Turn that is not working && session.fork capability): true|false
  - `session view mounted for the key` (shell selection): true|false
- **Intended states:** none, requested (waiting for the view), dialog open
- **Raw combinations:** 24
- **Unguarded:**
  - menu offers Fork… × canFork false (the only Turn is still working, or an unknown Harness): the click does nothing visible and the request stays pending with no expiry
  - pending × user moves on: the dialog opens whenever that session is next shown with canFork true, minutes or sessions later
  - pending for A × Fork… on B: A's request is overwritten silently
  - the effect has no dependency list, so open() is polled on every render while pending
- **Arrives asynchronously:** session feed (a Turn ending makes canFork true)
- **Traced bug (not run):** Right-click a session whose first Turn is still running → Fork…: SessionMenu shows the item (turnCount > 0), SessionIntent's canFork is false (lastDone undefined), so useForkRequest keeps `pending`; when the Turn ends the next render runs open() and the Fork dialog appears on its own.
- **Tests:** none found (no test references requestFork or useForkRequest)

### 09-9 · Session → Output → Aside tab

**Medium** · temporal · size M · product-of-flags, sequence-in-flags, sibling-conditionals

- **Component:** `AsideOutput + AsideUi store (+ aside/requests.ts)`
- **Where:** `apps/desktop/src/renderer/features/session/aside/AsideOutput.tsx:204`, `apps/desktop/src/renderer/features/session/aside/AsideOutput.tsx:225`, `apps/desktop/src/renderer/features/session/aside/AsideOutput.tsx:254`, `apps/desktop/src/renderer/features/session/aside/AsideOutput.tsx:282`, `apps/desktop/src/renderer/features/session/aside/AsideOutput.tsx:291`
- **Decided by:**
  - `ui.asking` (AsideUi store flag, set around the aside.ask request): false|true
  - `view.answering` (asideView(model.asides) from the session feed): null|entry
  - `away` (Host Connection State → awayText): null|text
  - `ui.refusal` (AsideUi store: last ask/stop/clear refusal): null|text
  - `ui.viewing / past` (AsideUi store id resolved against view.history): null|cleared Aside|stale id
  - `session.asides capability` (Host (checked only on the /btw path)): true|false
- **Intended states:** empty, ready to ask, asking, answering (Stop), refused, Host away, viewing a cleared Aside
- **Raw combinations:** 96
- **Unguarded:**
  - refusal set × viewing a cleared Aside: the refusal about the open Aside prints under the history view, whose composer is hidden, so nothing can dismiss it there (only typing clears it)
  - asking true × the request never settling: the flag lives in a module store with no reset, the composer stays 'Asking…' across session switches
  - asking true × answering already on the feed (entry arrives before the RPC returns) and the reverse order: the composer flips Ask(disabled) → Stop by whichever lands first; order is assumed, not modelled
  - answering × away: Stop is withheld (onStop null) and the disabled Ask shows instead, with no word that an answer is still streaming
  - capability missing × refusal: /btw is refused client-side, the tab is kept visible by `refused`, and its own composer is enabled and asks the Host anyway (two gates for one fact)
  - viewing = id no longer in history: silently back to the open Aside while the store keeps the id
- **Arrives asynchronously:** aside.ask / aside.stop / aside.clear answers; Aside entries on the session feed; Host Connection State
- **Tests:** apps/desktop/src/renderer/features/session/aside/AsideOutput.test.tsx, apps/desktop/src/renderer/features/session/aside/model.test.ts

### 10-10 · New session page: 'Fork a turn' source (session and Turn selects)

**Medium** · temporal · size S · split-decision, sequence-in-flags, sibling-conditionals

- **Component:** `ForkSource / TurnSelect (with NewSessionPage's fork state)`
- **Where:** `apps/desktop/src/renderer/features/session/ui/ForkSource.tsx:36`, `apps/desktop/src/renderer/features/session/ui/ForkSource.tsx:51`, `apps/desktop/src/renderer/features/session/ui/ForkSource.tsx:55`, `apps/desktop/src/renderer/features/session/ui/ForkSource.tsx:59`, `apps/desktop/src/renderer/features/session/ui/ForkSource.tsx:62`
- **Decided by:**
  - `forkSession` (NewSessionPage useState): null|SessionId
  - `fork` (NewSessionPage useState, written by TurnSelect's effect and by its Select): null|{session, turnId}
  - `model.session` (useSession (object identity changes on every session field update and on Snapshot)): null|SessionData
  - `first` (derived: latest finished Turn): null|TurnId
  - `Select value` (Radix uncontrolled state (defaultValue, key=first)): TurnId|''
- **Intended states:** no session to fork, no session chosen, loading turns, no finished turns, default Turn (latest finished), Turn picked by the user
- **Raw combinations:** 48
- **Unguarded:**
  - Turn picked by the user + model.session changes identity: the effect (ForkSource.tsx:51) runs again and writes {session, turnId: first} to the parent, while the uncontrolled Select still shows the picked Turn; what is shown and what will be forked differ
  - session null forever (Host away, feed never syncs): 'Loading turns…' with no away or failed state
  - the Turn the parent holds and the Turn the Select shows live in two places (parent state vs Radix state) joined only by an effect and a key
  - forkSession set while the parent's choice leaves and returns to 'fork': TurnSelect remounts and re-defaults, dropping the picked Turn
- **Arrives asynchronously:** session feed for the source session (Snapshot, field updates, Turns finishing)
- **Traced bug (not run):** Believed reachable, traced in code, not run: on New session choose Fork a turn, pick a session that is still receiving updates (Working, or its context usage/title changing), pick an earlier Turn. The next update replaces model.session ({...model.session, ...fields} in store/sessionModel.ts:202), the effect fires and resets the parent's fork to the latest finished Turn; the select still reads the earlier Turn, and Send forks from the latest.
- **Tests:** none found

### 10-2 · Transcript: 'load older turns' row at the top of the conversation, and opening a requested Turn (Origins card, memory lessons)

**Medium** · temporal · size M · sequence-in-flags, product-of-flags, split-decision

- **Component:** `useOlderTurns / useRequestedTurn`
- **Where:** `apps/desktop/src/renderer/features/session/older.ts:36`, `apps/desktop/src/renderer/features/session/older.ts:38`, `apps/desktop/src/renderer/features/session/older.ts:45`, `apps/desktop/src/renderer/features/session/older.ts:47`, `apps/desktop/src/renderer/features/session/older.ts:76`
- **Decided by:**
  - `state` (useState in useOlderTurns, NOT keyed by session): idle|loading|failed
  - `exhausted` (useState, keyed by {key,index}): null|{key,index}
  - `more` (derived: enabled && first>0 && not exhausted): bool
  - `partial` (derived: continuesOlder(turns)): bool
  - `turns[0].turn.index` (session model (changes on page merge and on Snapshot)): number
  - `pending TurnRequest` (turnRequests zustand store): null|request for this session|request for another session
  - `row found` (derived from rows): bool
- **Intended states:** nothing older, idle (older row offered), loading, failed (retry), exhausted, revealing: paging until the Turn appears, reveal done, reveal unavailable (missing | load-failed)
- **Raw combinations:** 144
- **Unguarded:**
  - state 'loading' or 'failed' + sessionId changes: Transcript is not keyed (SessionIntent.tsx:272, Columns.tsx:102; only Conversation has key=uiKey), so session B shows session A's loading/failed row; while 'loading' B's own load() is refused (older.ts:48)
  - session A's response lands while B shows: it merges into A's model (correct, key captured) but setState('idle') and setExhausted({key:A}) overwrite B's view of the hook, so B's exhausted record is lost and its older row comes back
  - inherited 'failed' + pending TurnRequest for B whose Turn is not loaded: useRequestedTurn reports 'load-failed' at once (revealTurn.ts:59) without asking B's Host
  - 'failed' + partial (a shown Turn split by the page boundary): the auto-load effect only runs from 'idle' (older.ts:77), so the Turn stays cut and is counted and numbered as partial until a manual retry
  - a Snapshot replaces the model during 'loading': the page for the old first index is merged into the new model and exhausted may be recorded for an index that is no longer first
  - pending TurnRequest for a session that is not shown stays in the store; it fires whenever that session is next opened, however much later
- **Arrives asynchronously:** polaris().request('session.turns') result; Snapshot / feed events changing turns[0]; turnRequests store set from other features
- **Traced bug (not run):** Believed reachable, traced in code, not run: let an older-page fetch fail in session A (row says it failed), then select session B whose model is already loaded. The same Transcript instance keeps state='failed', so B opens with the failed row for a fetch it never made, never auto-pages at the top (Transcript.tsx:138 needs 'idle'), and a requested Turn in B fails as 'load-failed' immediately.
- **Tests:** revealTurn.test.tsx (reveal flow with a given OlderTurns); none found for useOlderTurns itself or for switching sessions

### 10-3 · Output rail (Output collapsed): auto-opening Output on the session's first edit

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `OutputRail / useLiveTurn`
- **Where:** `apps/desktop/src/renderer/features/session/output/OutputRail.tsx:43`, `apps/desktop/src/renderer/features/session/output/OutputRail.tsx:47`, `apps/desktop/src/renderer/features/session/output/OutputRail.tsx:67`, `apps/desktop/src/renderer/features/session/output/OutputRail.tsx:78`, `apps/desktop/src/renderer/features/session/output/OutputRail.tsx:83`
- **Decided by:**
  - `baseline` (useRef, set once per component instance when model.synchronized): undefined|null|TurnId
  - `model.synchronized` (session feed): bool
  - `latest Turn id / status` (session model): none|working|ended
  - `edits` (latest Turn has a FileChange item): bool
  - `diff` (useTurnDiff (async git.diff)): loading|ready|too-large|error
  - `autoOpen` (settings sessions.openOutputOnEdit (default true)): bool
  - `memory.toggled / memory.opened` (output/open.ts store): bool x bool
- **Intended states:** arrived on a finished Turn: never opens, watching: a Turn running since arrival, no edit yet, edit seen: open Output once, user chose for this session: never auto-open
- **Raw combinations:** 384
- **Unguarded:**
  - baseline from session A + props now session B: the rail is not keyed (OutputLane.tsx:119), so B's finished latest Turn differs from A's baseline and counts as a live Turn
  - baseline undefined because the model is not synchronized yet, then set after the Turn already ended: a Turn that started and finished before Synchronized is treated as 'already over' even though the rail was showing
  - diff 'error' or 'too-large' for a Turn that edited through commands: edited stays false, so no auto-open and no sign why
  - reconnect (synchronized false then true) keeps the old baseline: fine today, but only by accident of the ref never being reset
- **Arrives asynchronously:** session feed (Synchronized, Turn start/end, FileChange items); git.diff for the live Turn; files tick
- **Traced bug (not run):** Believed reachable, traced in code, not run: with Output collapsed, select session A, then session B (also collapsed, never toggled or auto-opened before) whose latest Turn already ended with file edits. useLiveTurn returns B's Turn id because the baseline ref still holds A's, so the effect calls openForEdit and Output opens on arrival, against the hook's own contract ('A Turn already over when you arrive opens nothing').
- **Tests:** output/OutputRail.test.tsx (fresh mounts; no session switch found)

### 10-4 · Output rail: Changes block

**Medium** · derived · size S · product-of-flags, split-decision

- **Component:** `ChangesBlock / headline / useSteadyDiff`
- **Where:** `apps/desktop/src/renderer/features/session/output/rail/changes.tsx:104`, `apps/desktop/src/renderer/features/session/output/rail/changes.tsx:114`, `apps/desktop/src/renderer/features/session/output/rail/changes.tsx:148`, `apps/desktop/src/renderer/features/session/output/rail/changes.tsx:156`, `apps/desktop/src/renderer/features/session/output/rail/changes.tsx:193`
- **Decided by:**
  - `state` (useTurnDiff via useSteadyDiff (last non-loading state per session)): loading|ready(empty)|ready(files)|too-large|error
  - `git` (useGitFacts prop from OutputRail (a different request, git.status)): loading|none|ready(changed=0)|ready(changed>0)
  - `model.turns.length === 0` (session model): bool
  - `span` (useDiffScope / useSessionSpan (may be null while the session's start is fetched)): null|span
  - `narrowed` (useDiffScope (depends on Host capability git.diff-turns)): null|Turn group
- **Intended states:** loading, no changes yet, file list (this agent session | turn N), too many changes to list, diff unavailable
- **Raw combinations:** 80
- **Unguarded:**
  - state 'error' + git loading/none/ready(0): headline says 'No changes yet' (changes.tsx:121), an error shown as empty
  - state 'error' + git ready(changed>0): says 'N changes', the working tree's count from git.status standing in for the session's diff
  - a failed refetch after a listed diff: useSteadyDiff only holds the list across 'loading', so an 'error' answer replaces the file list with 'No changes yet'
  - span null with Turns present (session start still being fetched, sessionScope.ts:122): useTurnDiff returns 'loading' indefinitely and the row reads just 'Changes'
  - steady state from the whole-session scope shown under a 'turn N' caption (or the reverse) when narrowed flips as the Host's capabilities arrive: the files and the caption come from different scopes
- **Arrives asynchronously:** git.diff (useTurnDiff); git.status (useGitFacts); session.turns first page (useSessionSpan); Host capabilities
- **Traced bug (not run):** Believed reachable, traced in code, not run: with files listed in the rail, a git.diff refetch that answers with an error (Host unreachable mid-Turn, repository gone) makes state.kind 'error'; headline() then returns 'No changes yet' (or the git.status count) and the list disappears, although the block's own comment says a refetch never blanks the list.
- **Tests:** output/OutputRail.test.tsx, output/rail/model.test.ts (railChanges, middleCut); headline's error branch not found in tests

### 10-7 · Composer footer / session header: Context readout and its hover card

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `ContextReadout / useSessionSpend`
- **Where:** `apps/desktop/src/renderer/features/session/ui/ContextCard.tsx:54`, `apps/desktop/src/renderer/features/session/ui/ContextCard.tsx:177`, `apps/desktop/src/renderer/features/session/ui/ContextCard.tsx:179`, `apps/desktop/src/renderer/features/session/ui/ContextCard.tsx:182`, `apps/desktop/src/renderer/features/session/ui/ContextCard.tsx:188`
- **Decided by:**
  - `open` (useState (also driven by Radix onOpenChange)): bool
  - `focusIn` (useState): bool
  - `armed` (useState counter): 0|n
  - `spend` (useState, async usage.query, not keyed by session): null|value (maybe another session's)
  - `can (Compact now)` (useCompact (async Harness commands)): bool
- **Intended states:** closed, armed (pointer near, data requested), open by hover (focus stays put), open by click or Enter (focus in the card)
- **Raw combinations:** 16
- **Unguarded:**
  - closed + focusIn true: the two direct setOpen(false) calls (card onBlur, ContextCard.tsx:270; Compact now, :288) do not clear focusIn; only Radix's onOpenChange(false) does (:235)
  - open by hover + focusIn true (left over): the effect at :188 focuses the card, the state the comment at :178 rules out
  - spend from the previous session (or the previous arm) shows after session changes or when the new usage.query fails: the hook never resets it and ignores failures (:69)
  - armed increments on pointer enter while closed even when the card never opens: one usage.query per pass of the pointer
- **Arrives asynchronously:** usage.query; Harness commands list (useCompact); Harness models list; Radix hover open/close timers
- **Traced bug (not run):** Believed reachable, traced in code, not run: click the context chip (focusIn=true, card focused), press 'Compact now' (setOpen(false) only), go back to typing in the composer, then let the pointer rest on the chip. Radix opens the card by hover, open && focusIn is true, and the effect moves keyboard focus from the prompt into the card. Tabbing out of a click-opened card leaves the same stale flag.
- **Tests:** model/context.test.ts and model/contextDetails.test.ts (model only); no component test found

### 11-1 · Conversation → Secret Request card

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `SecretCard`
- **Where:** `apps/desktop/src/renderer/features/session/ui/SecretCard.tsx:50`, `apps/desktop/src/renderer/features/session/ui/SecretCard.tsx:56`, `apps/desktop/src/renderer/features/session/ui/SecretCard.tsx:114`, `apps/desktop/src/renderer/features/session/ui/SecretCard.tsx:119`
- **Decided by:**
  - `typed → secretDraft(typed)` (useState + model/secret.ts): empty|invalid|ok
  - `saving` (useState, set around the onProvide promise): true|false
  - `problem` (useState, set from the promise's result): null|string
- **Intended states:** editing, editing-invalid, saving, save-failed, saved (card replaced by SettledSecretCard from the model)
- **Raw combinations:** 12
- **Unguarded:**
  - saving with Decline still enabled: Decline has no `disabled={saving}`, so a provide in flight and a decline can both be sent for one request
  - saved but not yet settled: onProvide resolved null, so saving=false, typed='' and problem=null render the same empty editable form as before anything was typed until the Host's event swaps in the settled card; there is no 'saved' state
  - the promise resolves after the card unmounted (request ended or declined meanwhile): setSaving/setProblem run on a dead component and the failure words are dropped
- **Arrives asynchronously:** onProvide(value) promise (secret.provide to the Host); the Host's settle event that replaces the card; request.expiresAt countdown
- **Traced bug (not run):** Click 'Save securely', then 'Decline' before onProvide resolves: submit() only disables the field and the Save button (SecretCard.tsx:99, :114), Decline at :119 stays live, so onDecline is dispatched while the provide is still in flight. Traced inside this component only; which of the two the Host honours was not traced.
- **Tests:** apps/desktop/src/renderer/features/session/ui/SecretCard.test.tsx; model/conversation.secrets.test.ts

### 11-4 · Agent Session → Intent column (loading placeholder and the composer's slot)

**Medium** · derived · size S · sibling-conditionals, product-of-flags

- **Component:** `SessionIntent`
- **Where:** `apps/desktop/src/renderer/features/session/ui/SessionIntent.tsx:175`, `apps/desktop/src/renderer/features/session/ui/SessionIntent.tsx:295`, `apps/desktop/src/renderer/features/session/ui/SessionIntent.tsx:300`, `apps/desktop/src/renderer/features/session/ui/SessionIntent.tsx:305`
- **Decided by:**
  - `model.session` (useSession() store (emptySessionModel when absent)): null|session
  - `harness` (isKnownHarness(session.harness)): null|Harness
  - `commenter` (useSharedRole()): true|false
  - `ended` (useShareEndedNotice()): null|string
- **Intended states:** loading, session with composer, commenter (comments only), share ended, unknown Harness
- **Raw combinations:** 16
- **Unguarded:**
  - session === null covers loading, an unknown session id and a removed session alike: all three show 'Loading the session…' with no way out, though the model carries `synchronized` to tell them apart
  - harness === null, not a commenter, share not ended: the telemetry notice and the composer are both skipped and nothing says why the session can't be written to
  - commenter with ended === null and commenter with ended set are told apart only by which of three separate conditionals fire; a fourth reason would need all three edited
- **Arrives asynchronously:** the session feed's Snapshot; share role and share-ended events
- **Tests:** none found for SessionIntent itself

### 11-5 · Agent Session → Output (which pane is under the tab strip)

**Medium** · derived · size M · split-decision, sibling-conditionals

- **Component:** `SessionOutput`
- **Where:** `apps/desktop/src/renderer/features/session/ui/SessionOutput.tsx:547`, `apps/desktop/src/renderer/features/session/ui/SessionOutput.tsx:573`, `apps/desktop/src/renderer/features/session/ui/SessionOutput.tsx:640`, `apps/desktop/src/renderer/features/session/ui/SessionOutput.tsx:648`, `apps/desktop/src/renderer/features/session/ui/SessionOutput.tsx:674`
- **Decided by:**
  - `on` (frontMachine via useShownTab(), nulled while a Subagent shows): changes|constellation|logbook|data|traces|browser|simulator|aside|null
  - `subagent` (useShownSubagent()): null|shown
  - `session` (useSession().session): null|session
  - `dataTab.props` (useDataTab()): null|props
  - `tracesTab.props` (useTracesTab()): null|props
  - `lead` (prop): undefined|OutputLead
- **Intended states:** Changes, a Lead's pane, Data, Traces, Browser, Simulator, Aside, a Subagent's pane
- **Raw combinations:** 576
- **Unguarded:**
  - on is 'browser' or 'simulator' while session === null: toolPane returns null (line 586), pickedPane returns null, and the body falls through to Changes, which shows 'No changes yet' under a pressed Browser tab
  - on === 'data' with dataTab.visible true but dataTab.props null (current === null), or on === 'traces' with tracesTab.props null: the tab is pressed, the body is Changes with useTurnDiff given a null span (line 652), so a blank 'loading' pane
  - the pressed tab is decided by the machine plus FrontAvailable, the body by a second chain of null checks (tool ?? pickedPane ?? subagent ?? Changes); Changes is the silent fallback for every miss rather than a named state
- **Arrives asynchronously:** the session feed (session null until its Snapshot); useTurnData and useTracesTab results; agent.opened events moving the front tab
- **Tests:** output/front/machine.test.ts covers the tab machine; ui/sessionScope.test.tsx and ui/subagentOutput.test.tsx cover parts; nothing found for the pane fallthrough

### 11-6 · Subagent in Output's tab, its pane and its inline card (is it working, is it current)

**Medium** · derived · size M · split-decision, product-of-flags

- **Component:** `PaneBody / PolarisPane / TabMoon / Subagent`
- **Where:** `apps/desktop/src/renderer/features/session/ui/SubagentOutput.tsx:163`, `apps/desktop/src/renderer/features/session/ui/SubagentOutput.tsx:270`, `apps/desktop/src/renderer/features/session/ui/SubagentOutput.tsx:297`, `apps/desktop/src/renderer/features/session/ui/SubagentOutput.tsx:327`, `apps/desktop/src/renderer/features/session/ui/SubagentOutput.tsx:394`
- **Decided by:**
  - `subagent.status` (parent session's roster): working|completed|failed|interrupted
  - `card.feed` (polarisFeed() for a Polaris Subagent; undefined for a Harness's): undefined|loading|empty|live|stale|away
  - `away` (useHostAway() (Connection State)): null|text
  - `gate.ready` (useSubagentGate()): true|false
  - `own session working` (own.session.state / own last Turn status): true|false
  - `subagent.endedAt` (roster): null|time
- **Intended states:** working and live, working but stilled (Host away or catching up), finished, failed, stopped, loading its transcript, nothing yet
- **Raw combinations:** 384
- **Unguarded:**
  - a Harness's own Subagent (feed undefined) working while its Host is away: TabMoon stills on `away === null` (line 180) but PaneBody stills only on feedStill(card.feed) (line 329), so the tab's moon stands still while the pane's moon, 'working' status and clock keep running; the inline card's LiveMark and Elapsed (entries.tsx:108, :119) keep running too
  - shownWorking true while stale: Stop is offered (line 405 reads shownWorking, not `working`) beside a status that says the Host is away or catching up
  - roster status completed with ownWorking true (a finished Polaris Subagent sent a new message): header says working and offers Stop while data-status and the inline card say done
  - status not working with endedAt null: Elapsed shows a clock frozen at mount time (entries.tsx:120)
  - feed 'away' with away === null (Host back, feed not yet recomputed): FeedNote falls to 'Nothing yet'
- **Arrives asynchronously:** the parent session's roster events; the Polaris Subagent's own session feed and its Synchronized mark; Connection State changes
- **Traced bug (not run):** A Harness's (non-Polaris) Subagent that is working when its Host goes away: card.feed is undefined so feedStill is false; SubagentTab's TabMoon gets working=false from `away === null` (SubagentOutput.tsx:180) while PaneBody computes working = shownWorking && !stale = true (line 331), so the pane header's moon moves, the status reads 'working' and SubagentElapsed ticks beside a still tab moon.
- **Tests:** ui/subagentOutput.test.tsx, ui/polarisSubagentOutput.test.tsx, ui/polarisSubagentGate.test.tsx, ui/entries.test.tsx, ui/subagentActions.test.tsx

### 11-7 · Conversation → a command row (its mark, label, fold and actions)

**Medium** · temporal · size M · product-of-flags, sequence-in-flags

- **Component:** `Command / useFold / useSettled`
- **Where:** `apps/desktop/src/renderer/features/session/ui/command.tsx:33`, `apps/desktop/src/renderer/features/session/ui/command.tsx:48`, `apps/desktop/src/renderer/features/session/ui/command.tsx:97`, `apps/desktop/src/renderer/features/session/ui/command.tsx:108`, `apps/desktop/src/renderer/features/session/ui/command.tsx:217`
- **Decided by:**
  - `item.live` (ItemView (no TurnItemCompleted yet)): true|false
  - `item.status` (ItemView): running|completed|failed|declined
  - `item.exitCode` (ItemView): null|0|nonzero
  - `item.inBackground` (ItemView): true|false
  - `item.output` (ItemView): empty|text
  - `settled` (useSettled: doneAtMount ref, elapsed timer, hovered): true|false
  - `choice` (collapseChoice() module map + useState): null|open|closed
- **Intended states:** running, done and open (just finished), done and folded, failed (open), declined, moved to the background, opened or closed by the user
- **Raw combinations:** 576
- **Unguarded:**
  - status 'running' with live false: `running` is true (no fold toggle, label 'running', Run in background offered) but StatusMark reads item.live alone (line 98) and draws the done check
  - status 'declined': label 'declined' beside the success check, since `failed` only knows status 'failed' or a non-zero exit
  - live true with a non-zero exitCode: `failed` and `running` both true; the mark is the live dither, the output is forced open and GitSucceeded is withheld only by `!running`
  - inBackground true with a non-zero exitCode: label 'in the background' beside the failed mark and the forced-open output
  - the fold's timing is three values (doneAtMount ref, elapsed, hovered): hovering at the moment the 2 s timer fires leaves the row open until the pointer leaves, with nothing naming that waiting state
- **Arrives asynchronously:** item deltas and TurnItemCompleted; COLLAPSE_DELAY_MS timer; pointer enter/leave
- **Tests:** model/collapse.test.ts covers outputOpen; ui/commandCard.test.tsx, ui/backgroundAction.test.tsx; no test found for command.tsx's mark/label combinations

### 11-8 · Computer use → live view of a session's window (hover popover and sidebar peek)

**Medium** · temporal · size M · sequence-in-flags, sibling-conditionals, split-decision

- **Component:** `LiveView / Picture / useSessionPreview`
- **Where:** `apps/desktop/src/renderer/features/session/ui/computerUse/usePreview.ts:103`, `apps/desktop/src/renderer/features/session/ui/computerUse/usePreview.ts:125`, `apps/desktop/src/renderer/features/session/ui/computerUse/usePreview.ts:162`, `apps/desktop/src/renderer/features/session/ui/computerUse/LiveView.tsx:76`, `apps/desktop/src/renderer/features/session/ui/computerUse/LiveView.tsx:127`
- **Decided by:**
  - `status.kind` (useState in useSessionPreview): waiting|frames|idle|empty
  - `live` (useState in useSessionPreview (NoLive / stream error)): null|true|false
  - `painted` (useState, set on the first frame and never cleared): true|false
  - `state.kind` (liveState() over run.failure, holder, live, idle): live|last-frame|in-use|locked
- **Intended states:** waiting for the first frame, live frames, last frame (no live capture), idle with the last frame, screen locked, in use by another session, no frame
- **Raw combinations:** 96
- **Unguarded:**
  - painted true with status 'empty': the earlier frame stays on the canvas with 'No frame yet' under it (Picture renders canvas and note as siblings)
  - status 'waiting' with painted false: the well is empty, with neither a picture nor a note, while the kicker already reads LIVE because hostLive is `live !== false` and live is still null
  - live is sticky across a target change: hostKey/sessionId changing keeps the previous `live` and `painted`, so the previous session's frame shows under the new title until the first new frame
  - the kicker/footer read state.kind while Picture reads status.kind again; the two unions can disagree (state 'live', status 'empty')
- **Arrives asynchronously:** computerUse.preview.watch items (Frame, Idle, NoLive) and its end(error); computerUse.preview.latest request per `refresh`; the Host's ControlledApps feed
- **Traced bug (not run):** On a Host without live capture (NoLive → live=false): the first `computerUse.preview.latest` paints a frame (painted=true); when `refresh` changes after the next action and that request fails or returns null, usePreview.ts:171 sets status 'empty' without clearing `painted`, so Picture shows the old frame with 'No frame yet' beneath it.
- **Tests:** ui/computerUse/DesktopRunRow.test.tsx, ui/computerUse/frames.test.ts; none found for useSessionPreview's sequence

### 12-1 · Conversation → how the last Turn ended (interrupted / failed / usage-limit card)

**Medium** · derived · size S · product-of-flags, sibling-conditionals

- **Component:** `Ending / InterruptedOrFailed`
- **Where:** `apps/desktop/src/renderer/features/session/ui/rows.tsx:674`, `apps/desktop/src/renderer/features/session/ui/rows.tsx:686`, `apps/desktop/src/renderer/features/session/ui/rows.tsx:695`, `apps/desktop/src/renderer/features/session/ui/rows.tsx:707`
- **Decided by:**
  - `row.status` (Row 'ending' from model/turnRows.ts): failed|interrupted
  - `row.canContinue` (turnRows.ts:199 (isLast && interrupted)): true|false
  - `row.canRetry` (turnRows.ts:200 (isLast && failed)): true|false
  - `ctx.limit` (RowContext (session is Limited)): null|UsageLimit
- **Intended states:** limit card, interrupted, can continue, failed, can retry, ended earlier (no action)
- **Raw combinations:** 16
- **Unguarded:**
  - limit !== null with canContinue false (the Limited session's last Turn ended 'failed', or the ending row is not the last): the LimitCard is skipped and the row reads 'Turn N failed' with Retry, although RowContext says the last Turn ends with the usage-limit card
  - canContinue && canRetry: Continue and Retry both render (the icon slot also draws the failed mark and the needs-you tile together when status is failed and canContinue is true); only turnRows.ts keeps the two flags exclusive, the component renders them as independent siblings
  - status failed with canContinue true: text says 'Turn N failed' beside a Continue button
- **Tests:** none found (no *.test file under apps/desktop/src names turn-ending)

### 12-2 · Conversation → inline approval card (which card an Approval shows)

**Medium** · derived · size M · product-of-flags

- **Component:** `Approval / CommandApproval`
- **Where:** `apps/desktop/src/renderer/features/session/ui/rows.tsx:576`, `apps/desktop/src/renderer/features/session/ui/rows.tsx:589`, `apps/desktop/src/renderer/features/session/ui/rows.tsx:601`, `apps/desktop/src/renderer/features/session/ui/rows.tsx:611`, `apps/desktop/src/renderer/features/session/ui/rows.tsx:649`
- **Decided by:**
  - `request.kind` (ApprovalRequest (protocol)): grant|command|file-change|tool|question|app|headed-input|secret|computer-use
  - `request.dataWrite` (ApprovalRequest): undefined|DataWrite
  - `dataSourceTarget(request)` (data/approval/model.ts): null|target
  - `request.origin` (ApprovalRequest): undefined|origin
  - `request.grant` (ApprovalRequest): undefined|grant
  - `request.profileAttach` (ApprovalRequest): undefined|set
  - `ctx.harness` (RowContext, or the asking Subagent's via askingContext): null|Harness
- **Intended states:** secret, computer-use request, data write, question, data source, origin send, app / headed input, grant, command / edit / tool
- **Raw combinations:** 576
- **Unguarded:**
  - ctx.harness === null on a command / file-change / tool request: CommandApproval draws only the title in needs-you colour, with no Approve, Always or Deny, so the Approval cannot be answered from its card
  - a request carrying two payloads (dataWrite and origin, or a question with a data source target): the if-chain's order silently picks one card; nothing says the others are excluded
  - kind 'secret' or 'computer-use' with dataWrite / origin / grant set: the kind wins and the payload is never shown
  - request.grant on a kind other than 'grant' still reaches GrantApprovalCard, after the data-source and origin checks
- **Arrives asynchronously:** the roster that names a Polaris Subagent's own Harness arrives after the request (askingContext swaps the Harness mid-card)
- **Tests:** features/session/ui/subagentApproval.test.tsx covers the Subagent tag; none found for the card choice itself

### 12-3 · Conversation → a tool call row and its details

**Medium** · temporal · size S · sequence-in-flags, sibling-conditionals

- **Component:** `Tool / Details / Result`
- **Where:** `apps/desktop/src/renderer/features/session/ui/tool.tsx:154`, `apps/desktop/src/renderer/features/session/ui/tool.tsx:155`, `apps/desktop/src/renderer/features/session/ui/tool.tsx:208`, `apps/desktop/src/renderer/features/session/ui/tool.tsx:89`, `apps/desktop/src/renderer/features/session/ui/tool.tsx:93`
- **Decided by:**
  - `item.status` (ItemView (model/items.ts)): running|completed|failed|declined
  - `open` (useState, seeded once from collapseChoice(key) ?? status === 'failed'): true|false
  - `raw` (useState in Details): true|false
  - `item.result` (ItemView): null|all parts empty|has text, link or images
- **Intended states:** running (cannot open), completed, folded, completed, open, failed, open on its error, declined, open on raw
- **Raw combinations:** 48
- **Unguarded:**
  - status goes running → failed on a mounted row: open was seeded while running (false) and is never re-derived, so the failed call stays folded although the comment says a failed call opens on its error
  - result !== null with text null, link null and no images: Details shows an empty well with only 'Show raw' (the 'No result' line is only for result === null)
  - status declined: the mark is the failed icon and the row also says 'declined'; declined does not open by default while failed does
- **Arrives asynchronously:** the tool call's status moving from running to completed/failed/declined on the session feed
- **Traced bug (not run):** A tool call that is on screen while it runs and then fails stays folded: rows are keyed by row key (Conversation.tsx:267) and items by id (entries.tsx:85), so the same Tool instance lives through the status change and useState's initializer (tool.tsx:154) does not run again. Only a failed call first mounted already failed opens.
- **Tests:** features/session/ui/tool.test.tsx (image tools); none found for the open-on-failure rule

### 12-4 · Conversation → Visualization card (inline frame, Expanded, Revised below, Stopped, Open this link?)

**Medium** · temporal · size M · product-of-flags, sequence-in-flags, css-hidden

- **Component:** `ShownCard / Body / Frame / Expanded`
- **Where:** `apps/desktop/src/renderer/features/session/ui/visualization/index.tsx:221`, `apps/desktop/src/renderer/features/session/ui/visualization/index.tsx:232`, `apps/desktop/src/renderer/features/session/ui/visualization/index.tsx:252`, `apps/desktop/src/renderer/features/session/ui/visualization/index.tsx:253`, `apps/desktop/src/renderer/features/session/ui/visualization/index.tsx:264`
- **Decided by:**
  - `scope.revised.has(view.id)` (VisualizationScopeContext): true|false
  - `reopened` (useState): true|false
  - `stopped` (useState, set by Frame's onStopped): true|false
  - `expanded` (useState): true|false
  - `link` (useState, gated by linkConfirms): null|url
  - `source` (useSource (visualization.serve reply)): null|src|srcDoc
  - `loaded / loads.current` (useState + ref counter in Frame): not loaded|loaded once|loaded again
- **Intended states:** revised line, shown inline, expanded, asking to open a link, stopped
- **Raw combinations:** 128
- **Unguarded:**
  - expanded === true when the id becomes revised: the early return swaps the whole card for RevisedLine, the full-window overlay vanishes with no close, and expanded stays true, so clicking 'Revised below' reopens it straight into the full-window view
  - link !== null when the id becomes revised or stopped: the dialog unmounts (revised) without confirms.settled, or stays up over the Stopped notice asking to open a link for a frame Polaris just removed
  - expanded && !stopped mounts a second Frame for the same id while the inline one stays live: both write pv.state under one id, both can ask to open a link and either one's second load stops the card
  - Frame: a new source for a mounted frame (html, title or mode changes, or the serve reply arriving after a srcDoc) fires onLoad a second time; loads.current > 1 reads that as 'it tried to open another page' and the card goes to Stopped
  - Frame: loaded is never reset when the source changes, so the opacity-0 guard against the white canvas only covers the first document
- **Arrives asynchronously:** visualization.serve reply; iframe load events; pv height / open-link / state messages from the frame; a later Turn revising the Visualization; the shared frame budget taking a frame live or away
- **Tests:** visualization/budget.test.ts, messages.test.ts, state.test.ts cover the helpers; none found for ShownCard's flags (no *.test names visualization-stopped or visualization-expand)

### 12-5 · Output → Subagent tab composer and its steers (Send / Steer / Queue, retry of a steer that did not land)

**Medium** · temporal · size M · split-decision, sequence-in-flags, product-of-flags

- **Component:** `SubagentComposer / useCanSteer / useSubagentSteers`
- **Where:** `apps/desktop/src/renderer/features/session/ui/subagentComposer.tsx:65`, `apps/desktop/src/renderer/features/session/ui/subagentComposer.tsx:97`, `apps/desktop/src/renderer/features/session/ui/subagentComposer.tsx:105`, `apps/desktop/src/renderer/features/session/ui/subagentComposer.tsx:108`, `apps/desktop/src/renderer/features/session/ui/subagentSteers.tsx:64`
- **Decided by:**
  - `gate.reason / gate.still()` (useSubagentGate (render-time value and click-time recheck)): open|closed
  - `working` (prop from SubagentOutput.tsx:272 (session.state === 'working' OR last Turn working)): true|false
  - `canSteer` (useCanSteer: Host capability, harness !== null, listing.loading, listing.steersAttachments): true|false
  - `live.turn.status` (model.turns.at(-1) in useSubagentSteers): working|other|no Turn
  - `draft.sending` (subagentDrafts store): null|revision
  - `entry.status / entry.asTurn` (session outbox entry): sending|failed|sending as next Turn
- **Intended states:** away (gate closed), send a Turn, steer the running Turn, queue after it, steer pending, steer failed (Edit / Retry), retry sent as next Turn
- **Raw combinations:** 96
- **Unguarded:**
  - composer mode 'steer' (working true because session.state is 'working', canSteer true) while useSubagentSteers' last Turn is not 'working' or does not exist yet: steer() returns false, submit() returns without taking the draft, and Enter or the Steer button does nothing with no reason shown
  - working true while the Harness listing still loads: canSteer is false so the button and placeholder say Queue, then flip to Steer under the user; a message sent in that window queues instead of steering
  - mode is read from the render's closure in the async submit: a queue send started while working resolves after the Turn ended and still reports with the queue failure copy
  - retry while canSteer and the Turn is working: the failed row is claimed and dropped before steer() runs its own live/gate check; if that check fails the row is gone and nothing was sent
- **Arrives asynchronously:** the Subagent's own session feed (SessionState and Turns arrive as separate events); harness models listing (steersAttachments); send / dispatch replies; the gate's feed epoch
- **Tests:** features/session/ui/polarisSubagentOutput.test.tsx, polarisSubagentGate.test.tsx, subagentActions.test.tsx

### 10-5 · Output Changes: whole-session diff scope and the note above it ('Couldn't reach the session's first turns', 'From turn N')

**Low** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `useSessionSpan / useDiffScope / ScopeNoteLine`
- **Where:** `apps/desktop/src/renderer/features/session/output/sessionScope.ts:39`, `apps/desktop/src/renderer/features/session/output/sessionScope.ts:70`, `apps/desktop/src/renderer/features/session/output/sessionScope.ts:94`, `apps/desktop/src/renderer/features/session/output/sessionScope.ts:99`, `apps/desktop/src/renderer/features/session/output/sessionScope.ts:120`
- **Decided by:**
  - `known` (module Map `starts` + loaded turns): undefined (not fetched)|null (no checkpoint on what was read)|ScopeStart
  - `fetched` (useState {key, ok}): null|ok|failed
  - `attempt` (useState counter (Retry)): number
  - `fetching` (derived: loaded !== null && known === undefined): bool
  - `loaded first Turn index` (session model): 0|>0
- **Intended states:** no Turns, start known from loaded Turns, fetching the first page, fetched: start known, fetched: no checkpoint, fetch failed: loaded Turns stand in, Retry offered, retrying
- **Raw combinations:** 36
- **Unguarded:**
  - known === null cannot tell 'no Turn in the session has a checkpoint' from 'none on the first 20 Turns': fetchStart reads only indices 0..19 (sessionScope.ts:62); when the first checkpoint is later and not loaded, the span starts at the earliest LOADED checkpointed Turn and the note claims 'From turn N: earlier turns have no checkpoint'
  - failed + retry in flight: `failed` stays true until the new answer, so the partial note and Retry stay up with no pending state and each click starts another request
  - a cached start in the module Map is never invalidated for the life of the window: a session whose start was cached keeps it across reconnects and Snapshots
  - known === undefined && !failed returns span null with no loading signal of its own; consumers (10-4) read it as 'loading' forever if the effect is cancelled and not restarted
- **Arrives asynchronously:** polaris().request('session.turns') for the first page; new Turns arriving (re-run of a failed fetch)
- **Tests:** ui/sessionScope.test.tsx

### 10-6 · Live file and git watch behind Output, the rail and the explorer (the refetch tick)

**Low** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `acquireWatch / open / makeWatch (Watch record)`
- **Where:** `apps/desktop/src/renderer/features/session/output/watch.ts:20`, `apps/desktop/src/renderer/features/session/output/watch.ts:64`, `apps/desktop/src/renderer/features/session/output/watch.ts:80`, `apps/desktop/src/renderer/features/session/output/watch.ts:99`, `apps/desktop/src/renderer/features/session/output/watch.ts:116`
- **Decided by:**
  - `users` (mutable Watch field): 0|>0
  - `close` (mutable (files.watch subscription)): null|open
  - `closeGit` (mutable (git.watch subscription)): null|open
  - `missing` (store subscription (workspacePathMissing)): bool
  - `epoch / git` (Host status at acquire): number x bool
  - `settle / retry / linger` (three timers): null|pending each
  - `attempt` (counter): number
- **Intended states:** closed, open (files only), open (files + git), backing off after an error, Workspace missing (stopped), lingering with no users, released
- **Raw combinations:** 256
- **Unguarded:**
  - files feed ends with error === null while users > 0 and the Host's epoch does not change: close becomes null and nothing reopens it (watch.ts:120); the tick stops and Output goes stale with no signal
  - git feed ended (not a repository yet) while the files feed stays healthy: closeGit stays null until the files feed happens to reopen, so staging and commits made after `git init` do not tick
  - missing flips back to present while the Host's epoch differs from the watch's: the presence subscriber does not reopen (watch.ts:170) and relies on the React effect re-acquiring
  - retry timer and linger timer both pending with users back above 0: correctness depends on each callback re-checking users/missing/close by hand
- **Arrives asynchronously:** files.watch items/end; git.watch items/end; app store (Workspace presence, Host epoch); three timers
- **Tests:** output/watch.test.ts, output/watch.presence.test.tsx

### 10-8 · Conversation: following the end, the jump-to-latest arrow, keeping place when older Turns land, reveal

**Low** · temporal · size M · sequence-in-flags, product-of-flags, css-hidden

- **Component:** `Conversation / createPin / JumpToLatest`
- **Where:** `apps/desktop/src/renderer/features/session/ui/Conversation.tsx:65`, `apps/desktop/src/renderer/features/session/ui/Conversation.tsx:69`, `apps/desktop/src/renderer/features/session/ui/Conversation.tsx:89`, `apps/desktop/src/renderer/features/session/ui/Conversation.tsx:112`, `apps/desktop/src/renderer/features/session/ui/Conversation.tsx:123`
- **Decided by:**
  - `pin.on` (closure variable in createPin (told to the virtualizer imperatively)): bool
  - `pinned` (useState mirror of pin.on (also feeds scrollEndThreshold on render)): bool
  - `jumping` (closure variable): bool
  - `fresh` (useState): bool
  - `working` (ctx.liveTurnId): null|Harness
  - `anchor / shownFirst / tail / revealed` (four refs updated by separate effects): position bookkeeping
- **Intended states:** following the end, released (arrow shown), released with new rows below (dot), released while the agent works with new rows (dither), jumping back to the end, revealing a row
- **Raw combinations:** 32
- **Unguarded:**
  - jumping stays true after a jump arrives: it is only cleared inside set() on a change (Conversation.tsx:82), so the next time the user scrolls away set(false) runs the 'stop the jump' scrollToOffset(scrollOffset) although no jump is in flight
  - pin.on (closure) and pinned (React) are two copies kept equal only by onChange; the threshold is written both imperatively (:75) and from render (:123)
  - reveal for a key not in rows yet waits with no expiry (:233): the scroll fires whenever that row later appears, wherever the user has scrolled since
  - fresh && pinned is unreachable only because setFresh(false) rides on the pin callback; the arrow itself stays mounted and is hidden by opacity/inert (JumpToLatest.tsx:45)
- **Arrives asynchronously:** rows streaming in; older Turns landing above; user wheel/drag (watchFollow); smooth scroll completion (never observed); REVEAL_APPROVAL DOM event
- **Tests:** ui/Conversation.follow.test.tsx

### 10-9 · Fork dialog (Fork from turn N)

**Low** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `ForkForm`
- **Where:** `apps/desktop/src/renderer/features/session/ui/ForkDialog.tsx:53`, `apps/desktop/src/renderer/features/session/ui/ForkDialog.tsx:55`, `apps/desktop/src/renderer/features/session/ui/ForkDialog.tsx:67`, `apps/desktop/src/renderer/features/session/ui/ForkDialog.tsx:69`, `apps/desktop/src/renderer/features/session/ui/ForkDialog.tsx:84`
- **Decided by:**
  - `busy` (useState): bool
  - `target (dialog open)` (parent prop): null|ForkTarget
  - `harness / choice` (useState): Harness x (null|ModelChoice)
  - `blocked` (derived from async useAvailability (chosen undefined while loading)): unknown|startable|blocked
- **Intended states:** choosing, blocked (Harness needs setup), forking, failed (toast, still open), forked (closed, fork opens)
- **Raw combinations:** 12
- **Unguarded:**
  - busy + closed: Cancel, Esc and the overlay stay live while the ForkSession dispatch is pending; the promise then calls onClose() and onForked() regardless (ForkDialog.tsx:84-89)
  - busy + harness/model changed: the segmented control and chip stay enabled during the send, so the dialog can show a choice the fork did not use
  - availability still loading: chosen is undefined so blocked is false and Fork is enabled for a Harness that may not be startable
- **Arrives asynchronously:** send(ForkSession) result; Harness availability; sign-in flow
- **Traced bug (not run):** Believed reachable, traced in code, not run (needs a slow Host): press Fork, then Cancel before the Daemon answers. The dialog closes, the fork is still created, and onForked selects the new session.
- **Tests:** none found

### 11-10 · Shared session → queued Turns in the composer

**Low** · derived · size S · product-of-flags

- **Component:** `QueuedRow / Editing`
- **Where:** `apps/desktop/src/renderer/features/session/ui/QueuedTurns.tsx:49`, `apps/desktop/src/renderer/features/session/ui/QueuedTurns.tsx:109`, `apps/desktop/src/renderer/features/session/ui/QueuedTurns.tsx:125`
- **Decided by:**
  - `editing` (useState per row): true|false
  - `changes` (mayChange(queued, viewer)): true|false
  - `blocked` (prop (a Subagent's feed catching up)): null|reason
  - `queued.prompt vs text` (Host queue vs the editor's local copy taken at mount): same|changed underneath
- **Intended states:** read-only row, row with Edit and Cancel, editing, editing, Save waiting
- **Raw combinations:** 16
- **Unguarded:**
  - editing true with changes false (the viewer's role changed mid-edit): the editor and an enabled Save stay, since `editing` is checked before `changes`
  - editing while queued.prompt changes on the Host (the owner edits the same Turn): the editor keeps its stale copy and Save overwrites the newer prompt
- **Arrives asynchronously:** the Host's queue events; onEdit's synchronous gate result
- **Tests:** apps/desktop/src/renderer/features/session/ui/QueuedTurns.test.tsx, model/queue.test.ts

### 11-11 · Conversation → overlay scrollbar

**Low** · temporal · size S · product-of-flags, css-hidden, sequence-in-flags

- **Component:** `OverlayScrollbar / useScrolling`
- **Where:** `apps/desktop/src/renderer/features/session/ui/overlayScrollbar.tsx:35`, `apps/desktop/src/renderer/features/session/ui/overlayScrollbar.tsx:85`, `apps/desktop/src/renderer/features/session/ui/overlayScrollbar.tsx:114`, `apps/desktop/src/renderer/features/session/ui/overlayScrollbar.tsx:121`
- **Decided by:**
  - `scrollable` (useState from geometry()): true|false
  - `scrolling` (useState + LINGER_MS timer): true|false
  - `hover` (useState): true|false
  - `dragging` (useState + drag ref): true|false
- **Intended states:** not scrollable (hidden), at rest, shown while scrolling, shown on hover, dragging
- **Raw combinations:** 16
- **Unguarded:**
  - dragging true when scrollable turns false (content shrinks mid-drag): the edge gets `hidden`, no pointerup reaches the thumb, and `dragging` stays true so the bar is shown permanently once scrollable again
  - hover true when the edge is hidden under the pointer: pointerleave never fires, so the bar stays shown after it returns
- **Arrives asynchronously:** scroll events; ResizeObserver; LINGER_MS timer; pointer capture
- **Tests:** none found

### 11-12 · Conversation → Turn rail

**Low** · derived · size S · split-decision, css-hidden

- **Component:** `TurnRail (with Transcript's `rail`)`
- **Where:** `apps/desktop/src/renderer/features/session/ui/Transcript.tsx:128`, `apps/desktop/src/renderer/features/session/ui/Transcript.tsx:158`, `apps/desktop/src/renderer/features/session/ui/TurnRail.tsx:115`, `apps/desktop/src/renderer/features/session/ui/TurnRail.tsx:176`, `apps/desktop/src/renderer/features/session/ui/TurnRail.tsx:219`
- **Decided by:**
  - `rail` (Transcript: turns.length >= RAIL_MIN_TURNS): true|false
  - `room` (TurnRail useRoom (ResizeObserver, 0 until it reports)): 0|height
  - `pointed` (useState {turn, tick, by}; tick computed with the layout at point time): null|pointer|keyboard
- **Intended states:** no rail, rail at rest, rail pointed by the pointer, rail pointed by the keyboard
- **Raw combinations:** 12
- **Unguarded:**
  - rail true with room 0 (a short pane, or before the first resize report): Transcript gives the conversation its gutter while TurnRail hides itself with `hidden`
  - pointed kept across a layout change (the pane resizes or Turns are added): pointed.tick was computed for the old tick count, so the preview's top and aria-activedescendant point at the wrong or a missing tick
- **Arrives asynchronously:** ResizeObserver; row range pushed by the conversation on scroll
- **Tests:** model/rail.test.ts; none found for TurnRail.tsx

### 11-13 · Markdown → code block highlighting and Mermaid diagrams

**Low** · temporal · size S · sequence-in-flags

- **Component:** `usePlugins / CodeBlock`
- **Where:** `apps/desktop/src/renderer/features/session/ui/markdown/plugins.ts:17`, `apps/desktop/src/renderer/features/session/ui/markdown/plugins.ts:45`, `apps/desktop/src/renderer/features/session/ui/markdown/plugins.ts:67`, `apps/desktop/src/renderer/features/session/ui/markdown/code/CodeBlock.tsx:93`, `apps/desktop/src/renderer/features/session/ui/markdown/code/CodeBlock.tsx:134`
- **Decided by:**
  - `loaded[name]` (module variable in plugins.ts): undefined|plugin
  - `loading.has(name)` (module Set in plugins.ts): true|false
- **Intended states:** not asked for, loading, loaded, failed
- **Raw combinations:** 4
- **Unguarded:**
  - loaded undefined and not loading after a failed import: indistinguishable from 'not asked for'; mounted blocks never ask again (their effect's deps don't change), so they stay plain text until some new block mounts
  - CodeBlock's Diagram reads `drawn === null` for three cases at once (Pele not loaded, load failed, diagram doesn't parse) and shows the source as code in all of them
- **Arrives asynchronously:** dynamic import of the highlighter chunk; dynamic import of Pele and the diagram guard
- **Tests:** ui/markdown/diagrams.test.ts, ui/markdown/Streamed.test.tsx; none found for the load-failure path

### 11-14 · Conversation → a steer or follow-up still on its way

**Low** · derived · size S · product-of-flags

- **Component:** `OutgoingMessage`
- **Where:** `apps/desktop/src/renderer/features/session/ui/outgoing.tsx:87`, `apps/desktop/src/renderer/features/session/ui/outgoing.tsx:96`, `apps/desktop/src/renderer/features/session/ui/outgoing.tsx:117`, `apps/desktop/src/renderer/features/session/ui/outgoing.tsx:126`, `apps/desktop/src/renderer/features/session/ui/outgoing.tsx:133`
- **Decided by:**
  - `entry.kind` (Outgoing (model/outbox.ts)): steer|queued
  - `entry.status` (Outgoing): waiting|sending|sent|failed
  - `entry.asTurn` (Outgoing): true|false
  - `held` (useSessionUi().recall): null|outbox|steer(asking)
  - `canSteer` (prop from composerMode): true|false
- **Intended states:** queued for after this Turn, sending, steering, taking a steer back, editing in the composer, sending as next Turn, failed (Retry / Send as next turn)
- **Raw combinations:** 96
- **Unguarded:**
  - asTurn true with status 'waiting': the label reads 'Sending as next turn…' with a Cancel button beside it (line 126 checks status and editing only)
  - asTurn true while ↑ holds the entry: `editing` is true and Cancel is hidden, but waitingLabel returns the asTurn line first, so nothing says it is in the composer
  - kind 'steer' with status 'waiting': 'Steering…' with a Cancel button whose handler is onEdit
  - status 'failed' with asTurn true: the failed branch offers 'Send as next turn' again for a message already going as one
- **Arrives asynchronously:** the outbox's dispatch results; the Turn ending or the steer landing; RecallSteer's answer
- **Tests:** apps/desktop/src/renderer/features/session/ui/outgoing.test.tsx, ui/useRecall.test.tsx

### 11-3 · Composer → notice strip

**Low** · derived · size S · split-decision, product-of-flags

- **Component:** `NoticeStrip`
- **Where:** `apps/desktop/src/renderer/features/session/ui/NoticeStrip.tsx:289`, `apps/desktop/src/renderer/features/session/ui/NoticeStrip.tsx:597`, `apps/desktop/src/renderer/features/session/ui/NoticeStrip.tsx:604`, `apps/desktop/src/renderer/features/session/ui/NoticeStrip.tsx:614`, `apps/desktop/src/renderer/features/session/ui/SessionComposer.tsx:384`
- **Decided by:**
  - `notices[0].kind` (notices() in model/notices.ts, built by SessionComposer): approval|working|todo|queued|context|usage|limited|fanout|none
  - `props.working` (SessionComposer's workingStrip(), passed beside the notices): undefined|strip
  - `open` (useState in NoticeStrip): true|false
  - `folds` (rest.length > 0 || top.kind === 'queued'): true|false
- **Intended states:** no strip, one notice, one notice with +n folded, expanded
- **Raw combinations:** 72
- **Unguarded:**
  - a 'working' notice with props.working undefined: Working returns null (line 300), so the strip's container renders with no row; only the one call site building both from the same variable prevents it
  - open=true with folds=false: the chevron is gone but `open` stays set, so the border-b branch (line 614) applies under a lone working line and the strip is already expanded when a second notice next arrives
  - open=true while the top notice changes kind (queued → working): the queued list the user opened is replaced by every other notice expanded
- **Tests:** apps/desktop/src/renderer/features/session/ui/NoticeStrip.test.tsx, model/notices.test.ts, ui/usageLowComposer.test.tsx

### 11-9 · Conversation → computer use run row's thumbnail

**Low** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `RunThumbnail / useLatestThumbnail`
- **Where:** `apps/desktop/src/renderer/features/session/ui/computerUse/usePreview.ts:195`, `apps/desktop/src/renderer/features/session/ui/computerUse/usePreview.ts:218`, `apps/desktop/src/renderer/features/session/ui/computerUse/usePreview.ts:225`, `apps/desktop/src/renderer/features/session/ui/computerUse/DesktopRunRow.tsx:32`, `apps/desktop/src/renderer/features/session/ui/computerUse/DesktopRunRow.tsx:51`
- **Decided by:**
  - `run.running` (DesktopRun): true|false
  - `open` (useState (hover card)): true|false
  - `url` (useState in useLatestThumbnail): null|current|revoked
- **Intended states:** no thumbnail (cursor glyph), loading, thumbnail shown
- **Raw combinations:** 12
- **Unguarded:**
  - enabled true again with url still holding an object URL the previous effect's cleanup revoked: the <img> mounts on a dead blob URL until the new request lands
  - refresh changed with the request failing: the previous action's thumbnail stays with nothing saying it is stale
- **Arrives asynchronously:** computerUse.preview.latest request; hover open/close; run.running flipping per action
- **Traced bug (not run):** A running run: hover the thumbnail (enabled → fetch → url A), leave (enabled false → cleanup revokes A, state keeps A, hook returns null), hover again: line 225 returns the revoked A, so the image is blank instead of the cursor glyph until the next response replaces it.
- **Tests:** ui/computerUse/DesktopRunRow.test.tsx

### 12-6 · Composer → Working strip Stop / Stopping… / didn't stop · Force stop

**Low** · temporal · size S · sequence-in-flags

- **Component:** `useStop`
- **Where:** `apps/desktop/src/renderer/features/session/ui/useStop.tsx:18`, `apps/desktop/src/renderer/features/session/ui/useStop.tsx:29`, `apps/desktop/src/renderer/features/session/ui/useStop.tsx:30`, `apps/desktop/src/renderer/features/session/ui/useStop.tsx:41`
- **Decided by:**
  - `pressed` (useState<StopPress | null>): null|stop on this Turn|force on this Turn
  - `turnInterrupt(view).requestedAt` (session model (InterruptRequested event)): null|time
  - `turnInterrupt(view).unconfirmedAt` (session model): null|time
  - `send() promise` (dispatch reply, one per press, not tied to which press it answers): pending|ok|refused
- **Intended states:** running, stopping (pressed, not yet recorded), stopping (recorded), unconfirmed, force stopping
- **Raw combinations:** 24
- **Unguarded:**
  - a refused first Stop that answers after Force stop was pressed: its `if (!ok) setPressed(null)` clears the force press, the strip returns to 'didn't stop' with Force stop enabled while the force Interrupt is still in flight, and a second press restarts the Harness server again
  - forceStop has no phase guard (stop() checks phase === 'running', forceStop does not): two quick presses send two force Interrupts
- **Arrives asynchronously:** Interrupt dispatch reply; InterruptRequested and the grace timeout arriving on the session feed
- **Tests:** features/session/ui/stopping.test.tsx

## Desktop App · editor

### 05-2 · Editor -> Rename symbol (F2) field

**High** · temporal · size S · sequence-in-flags

- **Component:** `RenameField / Form`
- **Where:** `apps/desktop/src/renderer/features/editor/navigation/RenameField.tsx:24`, `apps/desktop/src/renderer/features/editor/navigation/RenameField.tsx:31`, `apps/desktop/src/renderer/features/editor/navigation/RenameField.tsx:46`, `apps/desktop/src/renderer/features/editor/navigation/RenameField.tsx:81`, `apps/desktop/src/renderer/features/editor/navigation/store.ts:25`
- **Decided by:**
  - `phase` (useState in Form): editing|asking|none
  - `navigationStore.rename` (zustand store (mounts/unmounts Form)): null|RenameField
  - `input focused` (DOM focus, read through onBlur): focused|blurred
  - `lookup in flight` (un-aborted queries.lookup promise(s) started by submit()): 0|1|2+
- **Intended states:** editing, asking, nothing to rename, closed, handed to edit acceptance
- **Raw combinations:** 36
- **Unguarded:**
  - asking + Esc: the field closes but the lookup is not aborted (a fresh AbortController is never aborted) and its first runnable row still runs
  - asking + Enter again: submit() has no guard on phase, so a second lookup starts and both results call run()
  - asking + blur, then the answer is 'none': onBlur skipped the close because phase was asking, so the field stays open with no focus and no blur left to close it
  - phase none + typing: back to editing (intended); phase none + Enter with the same name closes (intended)
- **Arrives asynchronously:** queries.lookup(key, 'rename', name) from the language server
- **Traced bug (confirmed by a second read, not run):** F2, type a new name, Enter, then Esc before the language server answers: close() unmounts Form, but submit() continues after the await and calls close(); runnable[0].run(), so the cancelled rename is still handed on. Pressing Enter twice while 'Renaming…' shows runs it twice.
- **Tests:** navigation/navigation.test.tsx covers Escape closing and the lookup result; nothing found for Escape or a second Enter while asking

### 05-7 · Editor -> an open file's banner and save state (deleted, read-only, draft, unkept)

**High** · temporal · size L · product-of-flags, sequence-in-flags

- **Component:** `BufferView flags beside BufferStatus (editorStore.buffers, buffers.ts)`
- **Where:** `apps/desktop/src/renderer/features/editor/runtime/store.ts:18`, `apps/desktop/src/renderer/features/editor/runtime/store.ts:26`, `apps/desktop/src/renderer/features/editor/runtime/buffers.ts:144`, `apps/desktop/src/renderer/features/editor/runtime/buffers.ts:346`, `apps/desktop/src/renderer/features/editor/runtime/buffers.ts:358`
- **Decided by:**
  - `status.kind` (editorStore.buffers[key].status): loading|ready|binary|too-large|missing|error
  - `deleted` (patchBuffer from onDiskChange, load and a refused save): false|true
  - `readOnly` (patchBuffer at open, setReadOnly, and an 'unsupported' save): false|true
  - `draft` (set at open from the draft store, cleared on mount or binary): false|true
  - `unkept` (keepDraft()): false|true
  - `grammar` (loadLanguage resolution): false|true
  - `model (ready only)` (BufferModel stepped by step(): dirty, saving, conflict, error): reducer state
- **Intended states:** loading, loading with a kept draft, ready clean, ready dirty, saving, conflict, deleted on disk, save failed, read-only Daemon, unkept edit, binary, too large, missing, error
- **Raw combinations:** 192
- **Unguarded:**
  - deleted=true + the file is back with the same bytes: onDiskChange returns at the sameVersion check (size and hash) before patchBuffer({deleted:false}), so deleted never clears
  - deleted=true + ready: the SaveCoordinator snapshot returns null (status.deleted), so no save path runs while the 'Deleted on disk' banner offers only Close tab
  - readOnly=true set by an 'unsupported' save: only the flag is patched; setReadOnly() also reconfigures the CodeMirror read-only compartment, so flag and editor disagree (text still editable, banner says the Daemon can't save)
  - draft=true + status missing|too-large|error: the flag is cleared only on mount or binary, so dirtyKeys() keeps listing a file that never loaded as unsaved
  - deleted=true + status loading (editImageAsText) or + conflict: bannerFor picks by priority, the other state is not shown
  - unkept=true while not dirty: keepDraft toggles it only when the stored value equals `kept`; bannerFor re-checks model.dirty to hide it
- **Arrives asynchronously:** files.read; files.watch disk versions; files.write results; draft store reads; loadLanguage; autosave and settle timers
- **Traced bug (not run):** A file open in the Editor is deleted on disk (deleted=true, banner 'Deleted on disk…') and then restored with identical content (git stash and pop, or a branch switch and back): when the watch reports the restored version, onDiskChange returns at `sameVersion(model.version, version)` (buffers.ts:358) before line 363 clears the flag. The banner stays and the save snapshot keeps returning null (buffers.ts:629) until the tab is closed and reopened or the bytes on disk change.
- **Tests:** runtime/buffers.test.ts covers deleted-while-open and a save refused as deleted; nothing found for delete-then-restore with the same content, or readOnly after an unsupported save

### 05-9 · Editor pane -> which tab's body shows (file, diff or log) and the Save changes dialog

**High** · derived · size M · split-decision, sibling-conditionals, product-of-flags

- **Component:** `EditorPane / useStrip / tabActions + CloseDialog`
- **Where:** `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:83`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:145`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:163`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:270`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:279`
- **Decided by:**
  - `logs.active` (logTabStore): null|log tab id
  - `diffs.active` (diff tab store (diff/data/tabs.ts)): null|diff tab id
  - `activeId / active` (editorStore.tabs via useEditorTabs): null|file tab
  - `fileTabs.length` (editorStore.tabs): 0|>0
  - `closing` (editorStore.closing): null|file awaiting Save / Don't save / Cancel
- **Intended states:** no file open, file shown, diff shown, log shown, file shown with close prompt
- **Raw combinations:** 32
- **Unguarded:**
  - log or diff shown + closing set: the `shown !== null` early return renders only the strip and the log/diff body, so CloseDialog is not mounted and the prompt is invisible; `closing` stays set
  - log active + diff active: nothing in one place forbids it; three stores each hold an `active` and are kept exclusive by cross-store subscriptions (logTabs.ts:84, diff/data/tabs.ts) and by shownOf()'s log-first order
  - log shown + click on the already-active file tab: select() clears the log and diff by hand because activateTab() changes nothing the subscriptions would see
  - closing the shown log with file tabs open returns `active: null`; with a diff still marked active that diff shows instead of the file
  - shown or the no-file branch: RenameField, SymbolSearch, RefactorPreview (shown branch) and CloseDialog are simply not rendered, whatever their stores hold
- **Traced bug (not run):** With a language server log tab (or a diff tab) shown, click the close button of a file tab that has unsaved edits: closeTab() sets editorStore.closing and returns without changing the tabs, EditorPane stays in the `shown !== null` branch (EditorPane.tsx:270) where CloseDialog is not rendered, so nothing happens. The 'Save changes to …?' dialog then opens later, when a file tab is next selected.
- **Tests:** ui/Tabs.test.tsx and runtime/close.test.ts cover the strip and the close flow; nothing found that closes a dirty file tab while a log or diff tab is shown

### 04-10 · Editor tab strip -> which tab's body shows (file, diff or log)

**Medium** · derived · size M · split-decision, sequence-in-flags

- **Component:** `diffTabStore + its editorStore / logTabStore subscriptions`
- **Where:** `apps/desktop/src/renderer/features/editor/diff/data/tabs.ts:19`, `apps/desktop/src/renderer/features/editor/diff/data/tabs.ts:60`, `apps/desktop/src/renderer/features/editor/diff/data/tabs.ts:67`, `apps/desktop/src/renderer/features/editor/diff/data/tabs.ts:82`, `apps/desktop/src/renderer/features/editor/diff/data/tabs.ts:101`
- **Decided by:**
  - `diffs.active` (diffTabStore per Workspace): null|diff id
  - `logs.active` (logTabStore per Workspace): null|log id
  - `file TabSet (active and identity)` (editorStore.tabs[workspaceKey]): no tabs|active path
- **Intended states:** a file tab shown, a diff tab shown, a log tab shown, nothing open
- **Raw combinations:** 8
- **Unguarded:**
  - diff active and the Workspace's file TabSet changes for a reason other than activating a file (a background tab closed, a preview pinned, a Markdown preview locked, a rename): the subscription hides the diff, because it compares the TabSet's identity, not its active tab
  - diff active and log active both set: each store nulls the other through side effects (openDiff calls activateLogTab(null); a log activation calls hideDiff), and EditorPane's shownOf() holds the tie-break in a third place
  - closing the shown diff with file tabs present sets active=null and trusts the file store's own active tab to be what shows; with zero file tabs it picks a neighbouring diff: the fallback is split across two stores
- **Traced bug (not run):** View a diff tab and close a different, background file tab: closeTab (editor/runtime/actions.ts:101) writes a new TabSet for the Workspace, tabs.ts:106-111 sees `set !== previous.tabs[key]` and calls hideDiff, so the diff being read is replaced by the active file tab.
- **Tests:** apps/desktop/src/renderer/features/editor/diff/data/tabs.test.ts (withOpened/withClosed; the cross-store subscriptions are not covered)

### 04-12 · Editor -> language tooling state per file (Language panel rows, spinner, status and its sentence)

**Medium** · temporal · size L · product-of-flags, sequence-in-flags

- **Component:** `LanguageViewState (languageStore) as written by EditorLanguageCoordinator`
- **Where:** `apps/desktop/src/renderer/features/editor/lsp/state.ts:15`, `apps/desktop/src/renderer/features/editor/lsp/state.ts:32`, `apps/desktop/src/renderer/features/editor/lsp/integration.ts:188`, `apps/desktop/src/renderer/features/editor/lsp/integration.ts:216`, `apps/desktop/src/renderer/features/editor/lsp/integration.ts:249`
- **Decided by:**
  - `status` (languageStore.files[key]): unavailable|loading|ready
  - `fact` (languageStore (free text that carries the reason)): empty|no tooling|checking|needs trust|unavailable|unavailable or synchronizing
  - `providers` (languageStore): none|some
  - `panel` (languageStore): null|title
  - `rows` (languageStore): none|some
  - `busy` (languageStore): true|false
- **Intended states:** no tooling on this Host, checking, awaiting trust, failed, synchronizing, ready, panel loading, panel results, panel notice
- **Raw combinations:** 288
- **Unguarded:**
  - busy=true with status=unavailable: a provider change with a panel open sets busy to wait for the replacement (integration.ts:592-595); if configuring then fails, the catch at 372 patches status, fact and providers only, so the panel waits with no end
  - status=loading is overwritten as soon as the first provider attaches: its `changed` callback writes status 'unavailable' with 'unavailable or synchronizing' until the first sync is acknowledged, so the order shown is loading -> unavailable -> ready
  - status='unavailable' stands for five cases (no capability, needs trust, discovery failed, synchronizing, no provider) told apart only by the `fact` string
  - panel set with rows cleared: `edited()` clears rows and busy but not panel, so a 'Completion' or 'Edit acceptance' notice panel is left open and empty after the next keystroke
  - status=ready with a stale `fact`/`rows` from a previous patch: each of the ~9 call sites patches its own subset of the six fields
- **Arrives asynchronously:** configuration and discovery per file; language context watch events (via each group's changed callback); trust store changes; Host Connection State and identity; feature query results (lsp/queries.ts)
- **Tests:** apps/desktop/src/renderer/features/editor/lsp/recheck.test.ts, apps/desktop/src/renderer/features/editor/lsp/queries.rerun.test.ts, apps/desktop/src/renderer/features/editor/lsp/observations.test.ts (no test found that enumerates the view-state combinations)

### 04-6 · Edit mode -> Explorer -> Changes tab (which panel shows)

**Medium** · derived · size S · split-decision, sibling-conditionals, product-of-flags

- **Component:** `Explorer / ChangesList`
- **Where:** `apps/desktop/src/renderer/features/editor/explorer/ui/Explorer.tsx:43`, `apps/desktop/src/renderer/features/editor/explorer/ui/Explorer.tsx:139`, `apps/desktop/src/renderer/features/editor/explorer/ui/Explorer.tsx:209`, `apps/desktop/src/renderer/features/editor/explorer/ui/Explorer.tsx:212`, `apps/desktop/src/renderer/features/editor/explorer/ui/Explorer.tsx:224`
- **Decided by:**
  - `state.view` (explorer store): files|changes
  - `host.status.state` (HostView prop): connected|reconnecting|offline|needs-attention
  - `capabilities has git.write` (HostView prop): true|false
  - `state.git` (explorer store): null|none|GitFacts
  - `sync` (useSync (git, git.sync capability, SyncRun)): null|controls
  - `data.changes.length` (changeRows(marks)): 0|n
- **Intended states:** files tree, changes loading, not a repository, read-only changes list, no changes, commit panel (git.write), dimmed while the Host is away
- **Raw combinations:** 384
- **Unguarded:**
  - view=changes, git.write, GitFacts, Host reconnecting/offline: canWriteGit folds Connection State into the capability, so the commit panel (message, running hooks, failed output, Staged/Changes, an open Discard popover or delete confirm) is swapped for the flat read-only ChangesList, while the SyncBar above stays and only dims
  - view=changes, git=null: ChangesList returns null and no SyncBar renders, so the tab body is empty with no loading line
  - Explorer picks the panel from host+git, then ChangesList picks its own empty/none/loading branch from a second `git` enum and `rows`: two components decide the same region from different inputs
  - The Changes badge counts data.changes (marks) while GitPanel lists stageLists(entries): two sources for 'how many changes'
- **Arrives asynchronously:** Host Connection State; git.status refreshes
- **Traced bug (not run):** On a Host with git.write, open Changes with a typed commit message (or while hooks run) and let the Host drop to reconnecting: Explorer.tsx:224 fails `canWriteGit(host)` (Explorer.tsx:43-44 requires state === 'connected'), so GitPanel unmounts and ChangesList renders until the Host is back; GitPanel's local `confirming`/`forGood` state is lost and the 'Committing…' indicator disappears mid-commit, contradicting the comment at Explorer.tsx:205 (last known view, dimmed).
- **Tests:** apps/desktop/src/renderer/features/editor/explorer/data/useExplorer.test.tsx (data only); no component test found for Explorer or ChangesList

### 04-7 · Edit mode -> Explorer git facts (Changes list, tree letters, status-bar branch)

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `refreshGit / useRefresh / toplevelOf (WorkspaceExplorer.git)`
- **Where:** `apps/desktop/src/renderer/features/editor/explorer/data/store.ts:41`, `apps/desktop/src/renderer/features/editor/explorer/data/fetch.ts:45`, `apps/desktop/src/renderer/features/editor/explorer/data/fetch.ts:50`, `apps/desktop/src/renderer/features/editor/explorer/data/fetch.ts:65`, `apps/desktop/src/renderer/features/editor/explorer/data/fetch.ts:75`
- **Decided by:**
  - `git` (explorer store, per Workspace key (not per root)): null|none|GitFacts
  - `toplevels cache entry` (module Map of promises, dropped only when the explorer is disabled): absent|pending|dir|null
  - `git.status result` (polaris().request): ok|refused
  - `refreshes in flight` (useRefresh tick, each stage/unstage/discard/commit/sync end): 0|1|several, unordered
  - `state.root` (explorer store (Worktree or Review Checkout override)): null|path
- **Intended states:** unknown, not a repository, facts for the shown root
- **Raw combinations:** 72
- **Unguarded:**
  - git.status refused (Host busy, link dropped mid-request): written as git='none', so Changes says "This folder isn't a git repository." and the status bar loses its branch; there is no failed state and the last good facts are thrown away
  - files.stat for `.git` failing once for any reason is read as 'not here': findToplevel walks to '/' and the cached promise holds null, so git stays 'none' for that root until the explorer is disabled and enabled again
  - Two refreshGit calls in flight (a file-watch tick and the refresh after Stage): no request identity, so the older status can land last and put the pre-stage lists back until the next tick
  - Root switched (Worktree shown, then 'Back to …') with a refresh in flight: results are stored under the Workspace key, so the previous root's branch and marks can overwrite the new root's
- **Arrives asynchronously:** files.stat walk for the top level; git.status; files.watch ticks; every git write's follow-up refresh
- **Traced bug (not run):** Any not-ok answer to git.status goes through fetch.ts:86-99 as `git: "none"`; Explorer's gitState maps that to 'none' and ChangesList.tsx:22 renders "This folder isn't a git repository." for a repository whose status merely failed to read.
- **Tests:** apps/desktop/src/renderer/features/editor/explorer/data/useExplorer.test.tsx; none found for the refused or out-of-order cases

### 04-8 · Edit mode -> Changes -> Commit box (message, Write a message, Commit, hook output) and Staged/Changes rows

**Medium** · temporal · size L · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `GitPanel / CommitBox / MessageField / WriteFailed / RunOutput (CommitDraft store)`
- **Where:** `apps/desktop/src/renderer/features/editor/explorer/data/draft.ts:7`, `apps/desktop/src/renderer/features/editor/explorer/data/git.ts:79`, `apps/desktop/src/renderer/features/editor/explorer/data/git.ts:104`, `apps/desktop/src/renderer/features/editor/explorer/data/git.ts:116`, `apps/desktop/src/renderer/features/editor/explorer/ui/GitPanel.tsx:68`
- **Decided by:**
  - `draft.run.kind` (drafts store): idle|running|failed
  - `draft.suggestion.kind` (drafts store): idle|writing|replaced|failed
  - `draft.committed` (drafts store): null|subject
  - `draft.message` (drafts store): empty|text
  - `staged / unstaged counts` (stageLists(git.entries)): 0|n each
  - `confirming` (useState in GitPanel (row key)): null|row
  - `forGood` (useState in GitPanel): null|path
- **Intended states:** clean, clean, just committed, composing, writing a message, message replaced (Undo), write failed, committing (rows locked), commit failed, confirming discard, confirming delete for good
- **Raw combinations:** 768
- **Unguarded:**
  - run=failed with nothing staged or changed: the Clean view is skipped unless run is idle, nothing but a new commit resets run, and Commit is disabled at 0 staged, so 'Commit failed' and its output stay with no way to dismiss them
  - run=running and the git.commit feed ends without a Committed or Failed item (`end` with no error returns early): 'Committing…' and the locked rows never clear; commit() also discards the feed's close function, so there is no cancel
  - run=failed and suggestion=failed together: WriteFailed, Unsaved and RunOutput are independent siblings, so two failure blocks and the unsaved line stack under the button
  - confirming set when run becomes running: the row's hover actions hide for `locked`, but an open Discard popover stays live and can run git.discard during the commit
  - confirming names a row that a refresh removed: the key stays set, and the popover reopens by itself if the row comes back
  - CommitBox (`ready`) and MessageField (`blocked`, `writing`, `committing`) each derive what is allowed from the same draft with different predicates
- **Arrives asynchronously:** git.commit feed (Output, Committed, Failed, end); 'Write a message' stream; git.status refresh after each write; git.discard / files.delete answers
- **Traced bug (not run):** Commit with a failing hook (run becomes 'failed', git.ts:95-98), then discard or otherwise clear every change: GitPanel.tsx:178 only shows the clean view when run is idle, canCommit needs staged > 0 (model/stage.ts:98) and no other code path sets run back to idle, so the box keeps 'Commit failed (exit N)' and its output until the window reloads.
- **Tests:** apps/desktop/src/renderer/features/editor/explorer/model/stage.test.ts, apps/desktop/src/renderer/features/editor/explorer/model/suggest.test.ts, apps/desktop/src/renderer/features/editor/explorer/data/suggest.test.ts; none found for GitPanel or the commit run

### 04-9 · Editor -> diff tab body (loading, notice, diff)

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `DiffTabBody Body / Notice / useDiff`
- **Where:** `apps/desktop/src/renderer/features/editor/diff/data/useDiff.ts:80`, `apps/desktop/src/renderer/features/editor/diff/data/useDiff.ts:84`, `apps/desktop/src/renderer/features/editor/diff/data/useDiff.ts:94`, `apps/desktop/src/renderer/features/editor/diff/data/useDiff.ts:106`, `apps/desktop/src/renderer/features/editor/diff/data/useDiff.ts:122`
- **Decided by:**
  - `state.diff.kind` (useState in useDiff): loading|error|binary|too-large|same|ready
  - `state.file === file` (useState key vs current target): same|other
  - `connected` (useApp host status): true|false
  - `composed.fallback` (early line diff vs final syntax diff): null|pending|other
  - `late` (useLate 400 ms timer in Notice): true|false
- **Intended states:** loading (quiet), loading (late), ready, ready, matching by token, binary, too large, same, error, Host away with the last diff kept
- **Raw combinations:** 144
- **Unguarded:**
  - connected=false with nothing loaded yet: the effect returns before loading, the state stays LOADING and the Notice turns into 'Reading the diff…' for as long as the Host is away; there is no away state
  - a ready diff on screen and a reread that throws: the catch sets error unconditionally, replacing the shown diff, although the stated rule is that the last diff stays while the Host is away
  - error on screen, then connected flips false: no reload runs, so 'Couldn't read the diff' stays until the Host is back and git moves
  - the 'pending' early line diff: its timer is cleared in finally, but a syntaxPatch that never settles leaves 'Matching by token…' in the toolbar with no timeout
- **Arrives asynchronously:** loadSides (git show / file reads); syntaxPatch in the worker pool; 300 ms early timer and 400 ms late timer; git facts changes and Host Connection State
- **Traced bug (not run):** With two diff tabs open and the Host reconnecting or offline, switch to the other diff tab: DiffTabBody keys Body by tab id (DiffTab.tsx:218) so useDiff starts at {file:'', LOADING}; useDiff.ts:94 returns before load() because `connected` is false, useDiff.ts:122 returns LOADING, and after 400 ms the Notice shows 'Reading the diff…' until the Host returns, though nothing is being read.
- **Tests:** none found for useDiff or DiffTabBody (apps/desktop/src/renderer/features/editor/diff/data/compose.test.ts and openChanges.test.ts cover the data it loads)

### 05-10 · Editor pane -> the body under the tabs (Compare, file notice, code, Markdown preview, banner)

**Medium** · derived · size M · product-of-flags, sibling-conditionals, css-hidden, split-decision

- **Component:** `EditorPane body + FileSurface + FileNotice`
- **Where:** `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:215`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:231`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:300`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:303`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:341`
- **Decided by:**
  - `comparing` (useState in EditorPane, not keyed by the active file): false|true
  - `theirs` (buffer.status.model.conflict): null|disk text
  - `buffer` (useBuffer(hostKey, active)): null|loading|ready|binary|too-large|missing|error
  - `rendered` (useEditorTabs (activeView === 'markdown')): false|true
  - `banner` (bannerFor(buffer)): null|conflict|deleted|save-failed|unkept|read-only
  - `agent` (editorStore.agentEdits for the active path): null|AgentEdit
- **Intended states:** opening, notice (too large, missing, error), binary viewer, code, code with banner, comparing, Markdown preview, agent editing
- **Raw combinations:** 672
- **Unguarded:**
  - comparing=true + switch to another tab that also has a conflict: theirs never passes through null, so the reset effect does not fire and Compare opens on the second file with 'Back to editing' pressed
  - comparing: the code area is kept mounted and hidden with a `hidden` class while Compare is a separate sibling; `mine` is read from the view once per render, not subscribed
  - status not ready + rendered: FileNotice and MarkdownBuffer are both rendered as siblings; status not ready + code: FileNotice and the (empty) CodeHost both take flex-1
  - status binary: FileSurface replaces all children with BinaryViewer, so FileNotice's own 'binary' line and BinaryNotice are decided in a different component from the one that shows them
  - agent set + rendered: Breadcrumbs instead of AgentStrip, so Stop and Follow are unavailable in the Markdown preview while the agent edits the file
  - banner set: the Trust banner is replaced, whatever the Workspace's trust state
- **Arrives asynchronously:** file load status; disk conflict arriving; agent edits
- **Traced bug (not run):** Two open files both show 'Changed on disk'. Press Compare on the first, then click the second tab: `comparing` is pane-level state and is only reset when theirs becomes null (EditorPane.tsx:231), so the second file opens straight into Compare.
- **Tests:** none found for Compare or the pane body (no test references comparing or editor-compare); runtime/markdown.test.ts covers the preview's tab state

### 05-3 · Editor -> Go to symbol in workspace (Cmd-T)

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `SymbolResults / useSymbols`
- **Where:** `apps/desktop/src/renderer/features/editor/navigation/SymbolSearch.tsx:29`, `apps/desktop/src/renderer/features/editor/navigation/SymbolSearch.tsx:41`, `apps/desktop/src/renderer/features/editor/navigation/SymbolSearch.tsx:84`
- **Decided by:**
  - `query` (useState): empty|non-empty
  - `rows` (useState, set only when a lookup resolves): null|[]|rows
  - `request` (implicit: 150 ms debounce timer plus lookup promise, failure swallowed by catch): idle|debouncing|in-flight|failed
  - `queries` (prop / editorLanguageQueries): null|Symbols
- **Intended states:** hint (no query), searching, no match, results, failed
- **Raw combinations:** 48
- **Unguarded:**
  - query typed, first lookup debouncing or in flight, rows null: shows 'Type a symbol's name' although a name is typed (no searching state)
  - query typed, lookup rejected, rows null: the catch drops the error, 'Type a symbol's name' stays for good
  - query changed, new lookup in flight or failed: the previous query's rows stay listed under the new query and Enter opens one of them
  - queries null: same hint forever
- **Arrives asynchronously:** queries.lookup(key, 'workspaceSymbols', query); 150 ms debounce timer
- **Traced bug (not run):** Open Cmd-T and type a name: until the first answer arrives (150 ms plus the server's time), and for good if the lookup rejects, CommandEmpty reads 'Type a symbol's name' because rows is still null.
- **Tests:** navigation/navigation.test.tsx asserts the 'Type a symbol's name' hint; nothing found for in-flight, failed or stale-rows states

### 05-4 · Editor -> inline blame annotation and its Origins hover card

**Medium** · temporal · size M · sequence-in-flags, split-decision

- **Component:** `originsPlugin + cardField/leave/stay`
- **Where:** `apps/desktop/src/renderer/features/editor/origins/extension.tsx:41`, `apps/desktop/src/renderer/features/editor/origins/extension.tsx:107`, `apps/desktop/src/renderer/features/editor/origins/extension.tsx:145`, `apps/desktop/src/renderer/features/editor/origins/extension.tsx:176`, `apps/desktop/src/renderer/features/editor/origins/extension.tsx:235`
- **Decided by:**
  - `enabled` (module variable (Settings -> Inline blame)): false|true
  - `shown` (plugin field): null|CardSpec
  - `decorations` (plugin field, rebuilt in redraw()): none|annotation
  - `settle` (plugin timer (150 ms)): null|pending
  - `hover` (plugin timer (300 ms)): null|pending
  - `asked` (plugin counter that drops stale blame answers): current|stale
  - `cardField` (CodeMirror StateField): null|spec opened by hover|spec opened by Alt-B (focus)
  - `hovering` (WeakMap per view in cardTooltip.tsx): false|true
  - `leaving` (WeakMap timer per view (200 ms grace)): none|pending
- **Intended states:** idle, settling, blaming, annotation shown, hover pending, card open (hover), card open (keys), closing grace
- **Raw combinations:** 768
- **Unguarded:**
  - card opened by Alt-B with focus inside + pointer crosses the annotation and leaves: leave() closes it after 200 ms because hovering was never true; keyboard-opened and hover-opened cards are not distinguished
  - hover timer pending + the cursor moves by keyboard: hide() does not clear the hover timer and the removed widget fires no mouseleave, so 300 ms later openCard(false) can open the card for the new line's annotation the pointer never hovered
  - card open + reset() (HEAD changed, or inline blame turned off): the annotation goes but cardField is untouched, so the card stays open for a commit that is no longer shown
  - card open + annotation hidden by an inline diagnostic (redraw gives Decoration.none): card stays anchored to nothing
- **Arrives asynchronously:** git.blame answer; settle/hover/grace timers; explorer store HEAD changes; origins.match answers per Host
- **Traced bug (not run):** Open the card with Alt-B (first row focused), then move the pointer across the annotation and off it within 300 ms: hoverEnd() calls leave(), and 200 ms later the card is closed (hovering is not true, cardField is set) while keyboard focus was inside it.
- **Tests:** origins/data.test.ts, model.test.ts and unsaved.test.tsx cover the data and card model; no test references the hover, leave or Alt-B paths

### 05-5 · Status bar -> Tab completion item and its card

**Medium** · temporal · size M · product-of-flags, sequence-in-flags, split-decision

- **Component:** `PredictionStatus + CompletionCard (+ useServerReport/useMemoryLine/useMetrics, predictionStore)`
- **Where:** `apps/desktop/src/renderer/features/editor/prediction/Status.tsx:42`, `apps/desktop/src/renderer/features/editor/prediction/Status.tsx:51`, `apps/desktop/src/renderer/features/editor/prediction/Status.tsx:73`, `apps/desktop/src/renderer/features/editor/prediction/Status.tsx:110`, `apps/desktop/src/renderer/features/editor/prediction/Status.tsx:118`
- **Decided by:**
  - `loaded` (predictionStore (never read by the card)): false|true
  - `enabled` (predictionStore, false until prediction.enabled.get answers): false|true
  - `configured` (predictionStore): false|true
  - `host.status.state` (useApp): connected|reconnecting|other
  - `inspections[hostKey]` (predictionStore): undefined|inspection
  - `failures[hostKey]` (predictionStore): undefined|''|message
  - `results[hostKey]` (predictionStore): undefined|result
  - `open` (useState): false|true
  - `focusIn` (useState): false|true
  - `running` (useState): null|{id}
  - `outcome` (useState): null|status text|failed text
  - `memory (probed)` (useMemoryLine useState, never cleared): null|line
- **Intended states:** loading settings, offline, reconnecting, offer, off, off-host, finding, setup, downloading, loading, setup-failed, no-server, failed, ready, serving, action running, action done, action failed
- **Raw combinations:** 13824
- **Unguarded:**
  - loaded=false + enabled=false (store defaults): cardKind returns 'off' ('Completions off', 'Tab completion is off · Off on all hosts', Turn on tab completion) before the setting has been read; there is no loading kind and `loaded` is not a CardInput
  - open=false + outcome set: outcome is cleared only by the next run()/chooseModel(), so 'Copied the llama-server command.' or a failed action's alert is still in the card when it is reopened, under whatever kind it now has
  - open=false + focusIn=true: openSettings() and the content's onBlur call setOpen(false) directly, not onOpenChange, so focusIn stays true and the next hover-open moves focus out of the editor into the card
  - running set + chooseModel(): the model list is not gated by running; a model change and an action race on outcome (last writer wins)
  - kind 'failed': model.ts working() includes it (facts, memory, target computed) while CompletionCard.tsx working() does not (Readout never renders them): two definitions of the same predicate
  - ownsTarget with managed memoryBytes null: memory falls back to the probed line from an earlier target, since useMemoryLine never clears it when `wanted` turns false
- **Arrives asynchronously:** prediction.enabled.get / clientEndpoints.get; prediction.inspect; prediction.complete / prediction.edit feed (results, failures); prediction.managed.watch; runCardAction promises; prediction.server, prediction.metrics, prediction.resources.get while open
- **Traced bug (not run):** (1) Until prediction.enabled.get answers (and for good if it fails, since `loaded` stays false), a connected Host's status item reads 'Completions off' and the card offers 'Turn on tab completion', because the store starts with enabled=false and the card never reads `loaded`. (2) Click the item, run 'Copy llama-server command', close the card: on any later open the line 'Copied the llama-server command.' is still shown. (3) Open by click, choose 'Tab completion settings': setOpen(false) leaves focusIn=true, so the next hover over the item pulls keyboard focus into the card.
- **Tests:** prediction/card/model.test.ts and instrument.test.ts cover the derived card per kind; prediction/prediction.test.ts covers the store; nothing found for loaded=false, a stale outcome or focusIn

### 05-6 · Editor -> refactor preview and the refactor recovery strip

**Medium** · temporal · size M · product-of-flags, sequence-in-flags

- **Component:** `RefactorController (RefactorState)`
- **Where:** `apps/desktop/src/renderer/features/editor/refactors/controller.ts:8`, `apps/desktop/src/renderer/features/editor/refactors/controller.ts:34`, `apps/desktop/src/renderer/features/editor/refactors/controller.ts:42`, `apps/desktop/src/renderer/features/editor/refactors/controller.ts:51`, `apps/desktop/src/renderer/features/editor/refactors/controller.ts:72`
- **Decided by:**
  - `preview` (controller zustand state): null|Preview
  - `group` (controller zustand state): null|needs user|other
  - `busy` (controller zustand state): false|true
  - `error` (controller zustand state): null|message
  - `restore in flight` (implicit: restore() awaits without setting busy): false|true
- **Intended states:** idle, previewing (loading), preview offered, accepting, applied (group), needs recovery, recovering, failed
- **Raw combinations:** 48
- **Unguarded:**
  - group needs user + offer(): offer() only refuses on preview/busy, then writes group: null with the new preview, so the recovery strip's group is dropped from view until restore() runs again
  - applyAction(): the awaited coordinator.preview() between the two availablePreview() checks runs without busy; two actions can both pass, and run() returns silently when busy, so the second is dropped with no error
  - restore() + run() concurrently: restore sets group null, awaits, then writes its own group last, overwriting the group run() just produced (or the reverse)
  - error + busy: dismissError() is a no-op while busy; error + preview: reject() clears both, accept failure keeps the preview with the error (intended)
  - offer() failure: error is set and the promise also rejects, so the caller and the strip both report it
- **Arrives asynchronously:** coordinator.preview; coordinator.accept/status/recover; coordinator.store.list and port.authority in restore(); server workspace/applyEdit proposals (lsp/serverEdits.ts, refactorComposition.ts)
- **Traced bug (not run):** With a refactor group that needs the user shown in RefactorRecovery, a server-apply-edit proposal (or any multi-file code action) calls offer(): it passes the preview/busy check and line 42 sets group: null. RefactorRecovery hides while the preview shows and has nothing to show after Accept or Cancel; the group is only in the draft store until restore() is called again.
- **Tests:** refactors/refactors.test.ts covers offer/accept/undo sequences one at a time; ui/RefactorRecovery.test.tsx covers the strip; nothing found for offer over an open group or concurrent actions

### 05-8 · Status bar -> language pill popover (Restart, Check again, Trust…)

**Medium** · temporal · size S · sequence-in-flags, sibling-conditionals, product-of-flags

- **Component:** `LanguageStatus + StatusPopover`
- **Where:** `apps/desktop/src/renderer/features/editor/status/LanguageStatus.tsx:138`, `apps/desktop/src/renderer/features/editor/status/LanguageStatus.tsx:161`, `apps/desktop/src/renderer/features/editor/status/LanguageStatus.tsx:243`, `apps/desktop/src/renderer/features/editor/status/LanguageStatus.tsx:262`, `apps/desktop/src/renderer/features/editor/status/LanguageStatus.tsx:304`
- **Decided by:**
  - `open` (useState): false|true
  - `running` (useState): null|{id}
  - `failure` (useState): null|text
  - `feedback` (useState): null|text
  - `view.kind` (useLanguageStatus (statusView)): syntax|setting-up|ready|bundled|prerequisite|trust|restarting|stopped|crashed|unavailable
- **Intended states:** closed, open idle, action running, action failed, checked again, closed after action
- **Raw combinations:** 160
- **Unguarded:**
  - open=false + running: closing the popover clears failure/feedback, but the action's catch/then sets them afterwards, so the next open shows a failure or 'Checked again…' from the previous opening
  - running resolves after close-and-reopen for trust/use-bundled/show-log/settings: the then() calls setOpen(false) and closes the popover the user just reopened
  - failure set + view.kind moves on (e.g. Restart failed, then the server reaches ready): the alert stays under a 'ready' title; whether it shows is decided by substring checks against view.why and view.stderr
  - feedback set + kind != the one checked: 'Checked again. Host language-tool facts are up to date.' stays under any later kind; for kind prerequisite it is replaced by a fixed 'Still not found…' sentence
  - progress, feedback, stderr, commands, facts, failure and actions are seven sibling blocks, two of them from local state rather than the view
- **Arrives asynchronously:** runAction promise (restart, trust, recheck…); statusStore discovery/runtime updates; trust store
- **Traced bug (not run):** Open the pill, click Restart (or Check again), press Esc before it settles: onOpenChange(false) clears failure and feedback, then the promise's catch calls setFailure (or then calls setFeedback). Reopening the popover later shows that alert or 'Checked again…' line, though nothing was run in this opening.
- **Tests:** status/LanguageStatus.test.tsx renders StatusPopover with fixed failure/feedback props and covers actionFailure; nothing found for an action settling after close

### 06-1 · Edit → multi-file rename preview and the refactor recovery strip

**Medium** · temporal · size M · product-of-flags, split-decision, sequence-in-flags

- **Component:** `RefactorPreview / RefactorRecovery (RefactorController.state)`
- **Where:** `apps/desktop/src/renderer/features/editor/ui/RefactorPreview.tsx:11`, `apps/desktop/src/renderer/features/editor/ui/RefactorPreview.tsx:24`, `apps/desktop/src/renderer/features/editor/ui/RefactorPreview.tsx:48`, `apps/desktop/src/renderer/features/editor/ui/RefactorRecovery.tsx:12`, `apps/desktop/src/renderer/features/editor/ui/RefactorRecovery.tsx:16`
- **Decided by:**
  - `state.preview` (RefactorController zustand store): null|Preview
  - `state.group` (RefactorController zustand store): null|needs-user group|settled group
  - `state.error` (RefactorController zustand store): null|string
  - `state.busy` (RefactorController zustand store): true|false
  - `controller.coordinator.port.connected()` (read at render, not subscribed): true|false
- **Intended states:** idle, preparing preview, preview, applying, preview with accept failure, recovery needed, recovery needed with failure, failure only
- **Raw combinations:** 48
- **Unguarded:**
  - busy with preview=null, group=null, error=null (offer in flight): neither component renders anything, so there is no 'preparing preview' state
  - preview set and error set for any reason: RefactorPreview words it as an accept failure chosen by port.connected() at render time ('A file changed since this preview…' vs 'Can't reach <host>…'); the stored error text is ignored and the line does not change when the connection does
  - preview set and failure set: Accept is disabled for good (disabled={busy || failure !== null}), only Cancel is left; nothing clears error while the preview stays
  - preview set and a needs-user group loaded meanwhile: RefactorRecovery hides its strip because preview !== null, so the unresolved outcome is invisible until the preview closes
  - group needs user and error set: the strip concatenates recovery copy and failure copy and takes the group's actions only, so Dismiss (the error's action) is not offered
- **Arrives asynchronously:** coordinator.preview(); coordinator.accept(); coordinator.status()/recover(); controller.load() from the draft store; Host connection state
- **Tests:** editor/ui/RefactorRecovery.test.tsx, editor/ui/RenamePreview.test.tsx (each component alone; none for the two deciding together)

### 06-2 · Edit → hex viewer (binary file tab)

**Medium** · temporal · size S · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `HexViewer`
- **Where:** `apps/desktop/src/renderer/features/editor/viewers/hex/index.tsx:32`, `apps/desktop/src/renderer/features/editor/viewers/hex/index.tsx:43`, `apps/desktop/src/renderer/features/editor/viewers/hex/index.tsx:54`, `apps/desktop/src/renderer/features/editor/viewers/hex/index.tsx:92`, `apps/desktop/src/renderer/features/editor/viewers/hex/index.tsx:158`
- **Decided by:**
  - `selected` (useState): true|false
  - `message` (useState): ''|copied|copy failed|bad offset
  - `copying` (useState + copyController ref): true|false
  - `reader.error` (ChunkReader via useHex): true|false
  - `file.size` (prop): 0|>0
- **Intended states:** empty file, nothing selected, selection, copying, copied, copy failed, bad offset, read failed
- **Raw combinations:** 64
- **Unguarded:**
  - message='Copied as hex' and the selection then moves: select() never clears message, so the footer keeps the old message and hides the new selection's count and offset
  - copying and Escape: selection is cleared and the Copy buttons unmount, the copy is not aborted, and 'Copied as hex' later appears with nothing selected
  - reader.error with rows: the 'Couldn't read these bytes' alert and the grid of '··' placeholders both show, and selection and Copy stay enabled over bytes that were not read
  - copy failed and count > COPY_LIMIT: footer reads 'Couldn't copy selection. Try again. · Copy up to 1 MiB at a time'
- **Arrives asynchronously:** selectionText() range reads; navigator.clipboard.writeText; ChunkReader chunk reads
- **Traced bug (not run):** Select bytes, press Copy hex, then click another byte: message is still 'Copied as hex' (only Escape, a new copy or Go clears it), so the footer never shows the new selection (hex/index.tsx:43-52, 250).
- **Tests:** editor/viewers/hex/viewer.test.tsx, copy.test.ts, reader.test.ts

### 06-4 · Edit → PDF viewer, opening a document

**Medium** · temporal · size S · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `pdf Viewer`
- **Where:** `apps/desktop/src/renderer/features/editor/viewers/pdf/index.tsx:13`, `apps/desktop/src/renderer/features/editor/viewers/pdf/index.tsx:29`, `apps/desktop/src/renderer/features/editor/viewers/pdf/index.tsx:33`, `apps/desktop/src/renderer/features/editor/viewers/pdf/index.tsx:58`, `apps/desktop/src/renderer/features/editor/viewers/pdf/index.tsx:69`
- **Decided by:**
  - `pdf` (useState): null|PDFDocumentProxy
  - `error` (useState): ''|string
  - `password` (useState): null|{incorrect:false}|{incorrect:true}
- **Intended states:** opening, password needed, incorrect password, open, failed
- **Raw combinations:** 12
- **Unguarded:**
  - error and password both set (a range read fails while the prompt shows; openPdf calls failed() then close()): 'Couldn't read <file>' with its reason AND a live password form; submitting goes to a destroyed task and then clears the prompt
  - error set after pdf is set (a later range read fails): the whole Document unmounts (find, zoom and scroll lost) for a notice with only 'Close tab', no retry
  - after a password submit: password=null, pdf=null, error='' reads as 'Opening…' again; the wrong-password answer arrives as a new onPassword, so order is implied
- **Arrives asynchronously:** pdf.js loading task promise; task.onPassword; range reads failing through openPdf's failed()
- **Tests:** editor/viewers/pdf/model.test.ts and the smoke.testing.ts evidence harness; none for error with password

### 04-11 · Editor status bar -> Host item (name, latency or Connection State)

**Low** · derived · size S · product-of-flags

- **Component:** `StatusBar / hostNote`
- **Where:** `apps/desktop/src/renderer/features/editor/explorer/ui/StatusBar.tsx:31`, `apps/desktop/src/renderer/features/editor/explorer/ui/StatusBar.tsx:93`, `apps/desktop/src/renderer/features/editor/explorer/ui/StatusBar.tsx:121`
- **Decided by:**
  - `host.status.state` (HostView prop): connected|reconnecting|offline|needs-attention
  - `host.kind` (HostView prop): local|remote
  - `latencyMs` (HostView prop (measured when the connection opened)): null|number
  - `fit.drops has latency` (useStatusFit): true|false
- **Intended states:** connected, no note, connected with latency, latency dropped for room, reconnecting, offline, needs attention
- **Raw combinations:** 32
- **Unguarded:**
  - state=needs-attention: hostNote only names reconnecting and offline, so it falls through to the latency branch; `away` is true, so a remote Host with a remembered latency shows 'NN ms' dimmed and never hidden by the fit, and any other Host shows no word at all
  - `away` (state !== connected) and hostNote (two named states) split the same Connection State in two different ways
- **Arrives asynchronously:** Host Connection State
- **Tests:** none found for StatusBar

### 04-13 · Editor -> one language server context's lifecycle (behind completions, hover, diagnostics)

**Low** · temporal · size L · sequence-in-flags

- **Component:** `EditorLanguageSession`
- **Where:** `apps/desktop/src/renderer/features/editor/lsp/sessions.ts:26`, `apps/desktop/src/renderer/features/editor/lsp/sessions.ts:61`, `apps/desktop/src/renderer/features/editor/lsp/sessions.ts:84`, `apps/desktop/src/renderer/features/editor/lsp/sessions.ts:167`, `apps/desktop/src/renderer/features/editor/lsp/sessions.ts:179`
- **Decided by:**
  - `opening` (private field): null|promise
  - `context / ack` (private fields): null|set
  - `capabilities` (private field): null|set
  - `runtimeReady` (private field): true|false
  - `unwatch` (private field): null|subscribed
  - `stopped` (private field): true|false
  - `lifetime.signal.aborted` (AbortController): true|false
  - `epoch / staleWatches / queued` (counters): integers
- **Intended states:** unopened, acquiring, open, runtime not ready, ready, reacquiring after Replaced or a stale watch, unavailable (terminal), disposed
- **Raw combinations:** 128
- **Unguarded:**
  - unavailable(): lifetime aborted but stopped=false, opening still set and context/ack kept; a later attach() takes the 'already open' branch and queues an Open against the dead context instead of acquiring again (the coordinator avoids it only by checking isDisposed() first)
  - unavailable() never releases the context on the Daemon; only dispose() does, and it is a different flag
  - reacquire() clears capabilities and the watch but keeps context and ack, so 'which context is current' rests on the epoch counter rather than a state
  - runtime(): 'became ready' is detected as capabilities null -> set while unwatch is set, a transition inferred from two fields
- **Arrives asynchronously:** languages.context.acquire; languages.context.watch items and end; languages.document.sync acknowledgments; microtask-coalesced edits
- **Tests:** apps/desktop/src/renderer/features/editor/lsp/sessions.test.ts, apps/desktop/src/renderer/features/editor/lsp/reuse.test.ts, apps/desktop/src/renderer/features/editor/lsp/groups.test.ts

### 04-14 · Editor -> Markdown preview image

**Low** · derived · size S · product-of-flags

- **Component:** `PreviewImage`
- **Where:** `apps/desktop/src/renderer/features/editor/markdown/Image.tsx:16`, `apps/desktop/src/renderer/features/editor/markdown/Image.tsx:22`, `apps/desktop/src/renderer/features/editor/markdown/Image.tsx:26`, `apps/desktop/src/renderer/features/editor/markdown/Image.tsx:56`, `apps/desktop/src/renderer/features/editor/markdown/Image.tsx:64`
- **Decided by:**
  - `image` (useState, keyed by source and pool): null|current|for another source
  - `failed` (useState, not keyed; reset in an effect): true|false
  - `pool` (prop): null|pool
- **Intended states:** loading, shown, unavailable (failed or no pool)
- **Raw combinations:** 12
- **Unguarded:**
  - failed=true from the previous source when `source` changes: `image` is keyed to its source but `failed` is cleared only in the effect, so the new image renders 'Image unavailable' for one commit before 'Loading image…'
  - failed=true with a current image (the <img> errored): terminal for that source and pool, with no retry
- **Arrives asynchronously:** pool.acquire(source); <img> onError
- **Tests:** apps/desktop/src/renderer/features/editor/markdown/media.test.ts, apps/desktop/src/renderer/features/editor/markdown/preview.test.tsx

### 05-1 · Editor -> Markdown preview: the image policy line above the preview

**Low** · temporal · size S · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `Preview (MarkdownPreview)`
- **Where:** `apps/desktop/src/renderer/features/editor/markdown/index.tsx:19`, `apps/desktop/src/renderer/features/editor/markdown/index.tsx:32`, `apps/desktop/src/renderer/features/editor/markdown/index.tsx:63`, `apps/desktop/src/renderer/features/editor/markdown/index.tsx:76`, `apps/desktop/src/renderer/features/editor/markdown/index.tsx:102`
- **Decided by:**
  - `api` (prop (undefined while the Host has no language API / is not connected)): undefined|LanguageApi
  - `policy` (useState, set by languages.preview.policy.get and by allow()): null|ask|allow|deny
  - `notice` (useState): null|'Images unavailable on this host'|'Couldn't remember external image choice'
  - `saving` (useState around languages.preview.policy.set): false|true
  - `externals > 0` (useState counter fed by rendered images): false|true
  - `pool` (useState, derived in an effect from api and policy): null|PreviewMediaPool
- **Intended states:** host unavailable, loading policy, policy failed, ask (button), saving consent, consent failed, allowed, denied
- **Raw combinations:** 192
- **Unguarded:**
  - policy null while policy.get is in flight with external images present: the bar is empty, no loading state, images silently absent
  - allow() in flight when api becomes undefined: the effect clears notice, then allow's catch sets 'Couldn't remember external image choice' next to 'Images unavailable on {host}' (two lines)
  - allow() resolving after api changed: setPolicy(decoded) writes a policy while api is undefined or after the new policy.get already answered (last writer wins)
  - saving is never reset when api changes, so the button can stay disabled for the new api until the old request settles
  - notice from a failed allow stays beside the still-enabled 'Load external images' button until the next successful click
- **Arrives asynchronously:** languages.preview.policy.get; languages.preview.policy.set; api prop changing with Connection State
- **Tests:** markdown/preview.test.tsx asserts the ask/deny button and line; nothing found for the allow-in-flight or failed-consent combinations

### 05-11 · Editor -> Trust card and Trust banner

**Low** · derived · size S · split-decision

- **Component:** `trustBannerScope / useTrustBanner vs useTrustAsk (EditorTrust)`
- **Where:** `apps/desktop/src/renderer/features/editor/trust/store.ts:171`, `apps/desktop/src/renderer/features/editor/trust/store.ts:212`, `apps/desktop/src/renderer/features/editor/trust/store.ts:218`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:332`, `apps/desktop/src/renderer/features/editor/ui/EditorPane.tsx:351`
- **Decided by:**
  - `asks[files[file]]` (trustStore, keyed by the open file's scope (Workspace or Review Checkout)): none|asking|submitting|failed
  - `trusts[workspaces[workspace]]` (trustStore, keyed by the Workspace scope): unknown|undecided|trusted|declined
  - `dismissed[scope]` (trustStore): false|true
  - `banner (file)` (bannerFor(buffer) in EditorPane): null|set
  - `rendered` (useEditorTabs): false|true
- **Intended states:** nothing to ask, card asking, banner asking, banner dismissed, decided
- **Raw combinations:** 128
- **Unguarded:**
  - open file in a Review Checkout with an open ask + its Workspace undecided: the banner hides only when asks[workspace scope key] exists, the card reads asks[file's scope key], so card and banner both ask at once (the banner's rule is 'no card is asking')
  - card asking + file banner set (conflict, deleted…): the Trust banner is replaced by the file banner while the card still shows; with no card the trust question is not shown at all until the file banner clears
  - card asking + rendered (Markdown preview): EditorTrust is not rendered, and the banner is hidden because an ask exists, so nothing asks
  - ask phase submitting: trustStatusArrived drops any newer status for that scope until the submit settles
- **Arrives asynchronously:** discovery trustRequest; languages.trust.get/set answers
- **Tests:** trust/TrustBanner.test.tsx and trust/TrustCard.test.tsx cover each alone (TrustCard with a Review Checkout scope); nothing found that renders both for one pane

### 06-21 · Edit → rendered Markdown preview and its controls bar

**Low** · derived · size S · split-decision, product-of-flags

- **Component:** `MarkdownBuffer / PreviewControls / useMarkdownDocument`
- **Where:** `apps/desktop/src/renderer/features/editor/ui/MarkdownHost.tsx:136`, `apps/desktop/src/renderer/features/editor/ui/MarkdownHost.tsx:148`, `apps/desktop/src/renderer/features/editor/ui/MarkdownHost.tsx:170`, `apps/desktop/src/renderer/features/editor/ui/MarkdownHost.tsx:172`, `apps/desktop/src/renderer/features/editor/ui/MarkdownHost.tsx:181`
- **Decided by:**
  - `ready` (EditorPane prop (buffer loaded)): true|false
  - `visible` (EditorPane prop (the tab is rendered)): true|false
  - `document` (useMarkdownDocument: Host and model registered): null|PreviewDocument
  - `connectionState` (useApp hosts): connected|reconnecting|offline|needs-attention
- **Intended states:** source view, preview loading, preview, preview unavailable, preview while the Host is away
- **Raw combinations:** 32
- **Unguarded:**
  - visible and not ready: the controls bar ('Preview · <host>', Lock to document) shows over a body that renders null; MarkdownBuffer has no loading or failed branch of its own
  - ready and document=null: 'Preview unavailable…' sits under a bar that still offers 'Lock to document'
  - connectionState is part of MarkdownHost's key, so every Connection State change remounts the preview (scroll and focus reset) with or without the language API
- **Arrives asynchronously:** buffer load; Host registration and Connection State
- **Tests:** none found beside the component

### 06-3 · Edit → image viewer

**Low** · derived · size S · product-of-flags, css-hidden

- **Component:** `image Viewer`
- **Where:** `apps/desktop/src/renderer/features/editor/viewers/image/index.tsx:12`, `apps/desktop/src/renderer/features/editor/viewers/image/index.tsx:16`, `apps/desktop/src/renderer/features/editor/viewers/image/index.tsx:139`, `apps/desktop/src/renderer/features/editor/viewers/image/index.tsx:212`, `apps/desktop/src/renderer/features/editor/viewers/image/index.tsx:248`
- **Decided by:**
  - `image` (useState): null|{ready:false}|{ready:true}
  - `error` (useState): null|string
  - `zoom` (useState): null (fit)|number
- **Intended states:** opening, shown, failed
- **Raw combinations:** 12
- **Unguarded:**
  - image set and ready=false: the 'Opening image…' notice is already gone and the <img> is visibility:hidden, so the pane is blank until decode
  - opening or failed with the toolbar: Fit, Actual size, zoom and '100%' stay live and change zoom for an image that is not there
  - error and image are kept exclusive only by each setter remembering to clear the other (onError releases, nulls image, then sets error)
- **Arrives asynchronously:** images.read; <img> load/error
- **Tests:** editor/viewers/image/lifetime.test.tsx, geometry.test.ts

### 06-5 · Edit → PDF viewer, find bar and page rendering

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `pdf Document / Page`
- **Where:** `apps/desktop/src/renderer/features/editor/viewers/pdf/index.tsx:110`, `apps/desktop/src/renderer/features/editor/viewers/pdf/index.tsx:152`, `apps/desktop/src/renderer/features/editor/viewers/pdf/index.tsx:205`, `apps/desktop/src/renderer/features/editor/viewers/pdf/index.tsx:330`, `apps/desktop/src/renderer/features/editor/viewers/pdf/Page.tsx:48`
- **Decided by:**
  - `findOpen` (useState): true|false
  - `query` (useState): ''|text
  - `finding` (useState): true|false
  - `results` (useState): []|hits
  - `selected` (useState): -1|index
  - `searchError` (useState): ''|string
  - `Page.error` (useState in Page): ''|string
  - `Page.ready` (useState counter in Page): 0|n
- **Intended states:** find closed, find open, no query, debouncing/searching, matches, no matches, search failed, page rendering, page rendered, page failed
- **Raw combinations:** 256
- **Unguarded:**
  - find open with empty query: status reads '0 of 0'
  - search finished with no hits: '0 of 0' rather than a no-matches state; with hits and nothing selected: '0 of N'
  - Page.error set and a later render succeeds (scale changes, effect re-runs): error is never reset, so the error line stays over the rendered page
  - results come from getTextContent() joined per page while Page highlights from its DOM text layer, gated by its own ready counter: activeOffset can name a hit the page has not laid out yet
- **Arrives asynchronously:** 250 ms debounce timer; per-page getTextContent(); page.render / text layer / annotations
- **Traced bug (not run):** Page.tsx sets error in the catch and never clears it: a page whose render rejects once keeps its error overlay after zooming re-renders it successfully (Page.tsx:48, 100-103, 191).
- **Tests:** editor/viewers/pdf/model.test.ts (matches only)

## Desktop App · review

### 08-10 · Review → centre pane tabs (Overview, Conversation, Commits, Checks) while the pull request's detail or the Risk Summary is not ready

**High** · derived · size M · split-decision, sibling-conditionals, product-of-flags

- **Component:** `CentrePane / PullPanels / PullOverviewPanel / SessionOverview / useWalkthroughs`
- **Where:** `apps/desktop/src/renderer/features/review/overview/ui/CentrePane.tsx:221`, `apps/desktop/src/renderer/features/review/overview/ui/CentrePane.tsx:253`, `apps/desktop/src/renderer/features/review/overview/ui/CentrePane.tsx:290`, `apps/desktop/src/renderer/features/review/overview/ui/CentrePane.tsx:350`, `apps/desktop/src/renderer/features/review/overview/ui/CentrePane.tsx:353`
- **Decided by:**
  - `detail` (details store through useLoadedPullDetail, which folds loading and failed into null): loading|ok|failed
  - `tab` (tabStore per Review): overview|changes|conversation|commits|checks
  - `subject.kind` (route): pull|session
  - `risk.kind` (useRisk(subjectKey), folded to NONE unless ready): not ready|ready|failed
  - `walkthroughs.full` (Risk Summary): null|present
- **Intended states:** reading the pull request, overview, re-review overview, conversation, commits, checks, session overview with prompts and walkthrough, walkthrough pending
- **Raw combinations:** 180
- **Unguarded:**
  - detail failed on Overview: 'Reading the pull request…' with no end; the failed case is not rendered by this pane or by PullReview
  - detail loading or failed on Conversation, Commits or Checks: PullPanels returns null, so the selected tab shows an empty pane; the tab bar has no figures
  - Risk Summary failed or off on an Agent Session: 'The walkthrough appears here once the reviewer has read these turns', the same words as pending
  - Risk Summary not ready on a pull request: the walkthrough card is absent with nothing in its place
- **Arrives asynchronously:** github.pull.detail and the github.details feed; Risk Summary / walkthrough from the Host
- **Traced bug (not run):** github.pull.detail fails on a Review's first load (no earlier ok): refreshPullDetail stores {kind:'failed'}, useLoadedPullDetail returns null, and Overview shows 'Reading the pull request…' indefinitely while Conversation, Commits and Checks render nothing.
- **Tests:** review/overview/ui/OverviewTab.test.tsx, review/data/pullDetail.tear.ts; no CentrePane test found

### 09-1 · Review → diff: jump to a finding / path (reveal)

**High** · temporal · size M · sequence-in-flags, split-decision

- **Component:** `revealStore + useReviewModel + DiffPane (+ CentrePane)`
- **Where:** `apps/desktop/src/renderer/features/review/surface.ts:152`, `apps/desktop/src/renderer/features/review/surface.ts:159`, `apps/desktop/src/renderer/features/review/ui/useReviewModel.ts:296`, `apps/desktop/src/renderer/features/review/ui/useReviewModel.ts:300`, `apps/desktop/src/renderer/features/review/ui/DiffPane.tsx:174`
- **Decided by:**
  - `revealStore.request` (module zustand store, global (not per subject), never cleared): null|{path,side,line,nonce}
  - `revealed (state)` (useReviewModel useState, starts null on every mount): null|nonce handled
  - `revealed (ref)` (DiffPane useRef, starts null on every mount): null|nonce handled
  - `seen` (CentrePane useState, starts at the CURRENT nonce): nonce
  - `files has reveal.path` (diff sections minus hidden tests): yes|no|hidden test
  - `target item present and expanded` (model.items): yes|no
- **Intended states:** no request, requested: file not open yet, opened (toggled/section/openFile set), scrolled, done
- **Raw combinations:** 48
- **Unguarded:**
  - request already handled in a previous mount × fresh mount (another subject, or the same one reopened; PullReview/SessionReview are keyed): useReviewModel and DiffPane both start at null and replay it (file force-expanded, folded Turn opened, list-only openFile set, diff scrolled), while CentrePane starts at the current nonce and does NOT switch to Changes: three trackers of one request disagree
  - request for a path the Review does not hold (finding outside the diff): stays 'pending' forever, then fires whenever a later diff (new commits, another subject) contains that path
  - list-only Review: DiffPane unmounts whenever items drop to 0 (pane.kind message) and remounts with its ref null, so opening the revealed file from the list later scrolls to the stale line again
  - request for a hidden test: setTestsHidden(false) is flipped globally and the request is retried by effect re-run; nothing restores it
- **Arrives asynchronously:** diff sections/items arriving batch by batch; tests-hidden store
- **Traced bug (not run):** Click a finding in the risk column (revealInDiff), open another queue row, come back to the first subject: on mount useReviewModel.ts:300 sees reveal.nonce !== revealed(null) and re-expands the file, and DiffPane.tsx:215 scrolls to the old line, though the user asked for nothing. Same on any other subject whose diff has that path. Nothing ever sets revealStore.request back to null outside tests.
- **Tests:** apps/desktop/src/renderer/features/review/ui/useReviewModel.test.ts ('revealing a place') covers a fresh request only; its setup resets revealStore by hand. No test of a stale request on mount; DiffPane has no test.

### 09-2 · Review → pull request with no Review Checkout (placeholder in the diff pane)

**High** · derived · size S · split-decision, product-of-flags

- **Component:** `PullReview / placeholderOf`
- **Where:** `apps/desktop/src/renderer/features/review/ui/PullReview.tsx:42`, `apps/desktop/src/renderer/features/review/ui/PullReview.tsx:57`, `apps/desktop/src/renderer/features/review/ui/PullReview.tsx:80`, `apps/desktop/src/renderer/features/review/ui/PullReview.tsx:82`, `apps/desktop/src/renderer/features/review/ui/PullReview.tsx:168`
- **Decided by:**
  - `state.wait` (pullSource(pull, hostModels, places, lastHost)): none(hosts=0)|none(hosts>0)|fetching|failed
  - `detail` (usePullDetail(pull)): loading|ok(open)|ok(closed/merged)|error
  - `placeToOpen(...)` (places × hosts connection state × lastHost): null|place
  - `checkOutOnce already ran` (data/autoCheckout.ts module memory): no|yes
- **Intended states:** no workspace has the repository, waiting for a host to connect, checking out, blocked, ready
- **Raw combinations:** 32
- **Unguarded:**
  - wait none × hosts>0 × detail ok but merged/closed: the effect refuses to check out, the placeholder still says 'Waiting for a host · X checks it out once it’s connected'
  - wait none × hosts>0 × detail error or still loading: same sentence, though the block is GitHub's answer, not a Host
  - wait none × hosts>0 × host already connected × checkout just removed (checkOutOnce won't run again): 'Waiting for a host' for a connected Host
  - the sentence names wait.hosts[0] while the effect picks placeToOpen(places, lastHost, connected): they can name different Hosts
- **Arrives asynchronously:** pull detail from GitHub; Review Checkouts in Host models; Host Connection State
- **Traced bug (not run):** Open a merged or closed pull request that has no Review Checkout while a connected Host holds its repository (QueueDone's 'Show #N' after a merge once the checkout is removed, or 'Review a PR by URL'): PullReview.tsx:84 returns early because loaded.state !== 'open', and placeholderOf (line 62) renders 'Waiting for a host · <host> checks it out once it’s connected' indefinitely.
- **Tests:** none found for PullReview/placeholderOf (review/data/source.test.ts covers pullSource only)

### 08-11 · Review header → Merge button and Reviewers control

**Medium** · derived · size S · sibling-conditionals, split-decision

- **Component:** `HeaderActions / MergeAction / Reviewers / usePullActions`
- **Where:** `apps/desktop/src/renderer/features/review/merge/ui/HeaderActions.tsx:76`, `apps/desktop/src/renderer/features/review/merge/ui/HeaderActions.tsx:77`, `apps/desktop/src/renderer/features/review/merge/ui/HeaderActions.tsx:82`, `apps/desktop/src/renderer/features/review/merge/ui/HeaderActions.tsx:92`, `apps/desktop/src/renderer/features/review/merge/ui/MergeAction.tsx:28`
- **Decided by:**
  - `state.kind` (usePullActions (actionsStore)): loading|ok|failed
  - `signature` (signatureOf(detail); '' while detail is null): empty|set
  - `merge.state` (actions.merge): open|not open
  - `mergeButton(...).kind` (merge model): hidden|ready|blocked|auto|auto-on
  - `reviewers.canRequest` (actions.reviewers): false|true
- **Intended states:** loading, no merge for this account, merge ready, merge blocked (why), auto-merge, auto-merge on, not open
- **Raw combinations:** 120
- **Unguarded:**
  - actions failed: Merge and Reviewers are both absent, exactly as when the account can't merge; no error and no retry (a refetch waits for the detail's signature to change)
  - detail null (signature ''): the fetch never starts, the state stays loading and both stay hidden
  - ok kept after a later refresh fails: the old merge state is shown as current, with nothing marking it stale
- **Arrives asynchronously:** github.pull.actions; pull detail poll (signature)
- **Tests:** review/merge/model/merge.test.ts (pure model); none found for the header components

### 08-12 · Review header → Reviewers popover (search, ask, stop asking)

**Medium** · derived · size S · product-of-flags, sibling-conditionals

- **Component:** `Reviewers Body / useReviewerSearch`
- **Where:** `apps/desktop/src/renderer/features/review/merge/ui/Reviewers.tsx:40`, `apps/desktop/src/renderer/features/review/merge/ui/Reviewers.tsx:57`, `apps/desktop/src/renderer/features/review/merge/ui/Reviewers.tsx:61`, `apps/desktop/src/renderer/features/review/merge/ui/Reviewers.tsx:64`, `apps/desktop/src/renderer/features/review/merge/ui/Reviewers.tsx:83`
- **Decided by:**
  - `query` (useState): empty|typed
  - `search.kind` (useReviewerSearch (debounced 200 ms)): idle|searching|ok|failed
  - `candidates` (candidatesOf(view, results or null)): none|some
  - `busy` (useState): false|true
  - `error` (useState (last change's refusal)): null|message
  - `view.canRequest` (actions.reviewers): false|true
- **Intended states:** asked / reviewed / suggested, searching, matches, no match, search failed, changing a reviewer, change refused, read-only
- **Raw combinations:** 128
- **Unguarded:**
  - query typed while search is searching or failed and GitHub has suggestions: candidatesOf(view, null) falls back to view.suggested, listed under the heading 'Matches'; 'Searching…' and the failure text live in CommandEmpty, which only shows with no rows, so a failed search is never said
  - error set by one change stays under the list through the next search and the next change's busy time (it is replaced only when a change answers)
  - busy=true: rows look and act selectable; selections are dropped without a sign
- **Arrives asynchronously:** github.reviewers.search (debounced); github.reviewers.request / remove, then github.pull.actions
- **Traced bug (not run):** Type in the Reviewers search with suggestions present: for the debounce and the request's duration (and for good if the search fails) the list shows GitHub's suggested reviewers, unfiltered, under 'Matches'.
- **Tests:** review/merge/model/reviewers.test.ts (candidatesOf and labels); none found for the popover

### 08-13 · Review → Overview → a review bot's commands menu (Re-run, Retry, Teach)

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `BotMenu`
- **Where:** `apps/desktop/src/renderer/features/review/overview/ui/BotMenu.tsx:48`, `apps/desktop/src/renderer/features/review/overview/ui/BotMenu.tsx:54`, `apps/desktop/src/renderer/features/review/overview/ui/BotMenu.tsx:61`, `apps/desktop/src/renderer/features/review/overview/ui/BotMenu.tsx:74`, `apps/desktop/src/renderer/features/review/overview/ui/BotMenu.tsx:77`
- **Decided by:**
  - `asking` (useState): null|review|retry|memory
  - `busy` (useState): false|true
  - `error` (useState): null|message
  - `confirmed` (useBotConfirmed(bot) (localStorage)): false|true
  - `queued` (useRef, consumed in onCloseAutoFocus): null|command
  - `text` (useState): empty|typed
- **Intended states:** closed, menu open, confirming a command, teaching (text), posting, post failed (confirm reopened with the error)
- **Raw combinations:** 128
- **Unguarded:**
  - confirmed bot, a command posting (busy=true, asking=null): nothing shows it, and the menu's items are not disabled, so choosing the command again posts a second comment as the viewer
  - error from a failed post, Cancel, then another command: the confirm for the new command opens with the old command's error (error clears only when a post starts)
  - asking=A dismissed while its post is out, then the post fails: the confirm reopens on its own with the error
  - busy=true with the confirm open for another command: its Post button is disabled by a post that isn't its own
  - text typed for Teach, cancelled: the text stays for the next Teach
- **Arrives asynchronously:** github.bot.command, then a detail refresh
- **Traced bug (not run):** With a bot already confirmed, choose Re-run, reopen ⋯ and choose Re-run again before the first answers: choose() posts directly whenever confirmed, with no check of busy, so two /review comments go on the pull request.
- **Tests:** none found

### 08-5 · Review → Review Checkout chip and its menu (Run/Stop, Check out on, clone section)

**Medium** · derived · size M · product-of-flags, split-decision

- **Component:** `chipView / useCheckout / CheckoutMenu / runAction`
- **Where:** `apps/desktop/src/renderer/features/review/checkout/model/chip.ts:219`, `apps/desktop/src/renderer/features/review/checkout/model/chip.ts:229`, `apps/desktop/src/renderer/features/review/checkout/model/chip.ts:237`, `apps/desktop/src/renderer/features/review/checkout/model/chip.ts:268`, `apps/desktop/src/renderer/features/review/checkout/ui/CheckoutMenu.tsx:93`
- **Decided by:**
  - `checkout.state` (Host model reviewCheckouts): none|fetching|ready|stale|blocked|removing
  - `host.status.state` (useApp hosts): missing|connected|reconnecting|offline|needs-attention
  - `run` (useRun: the run tab is live or opening): null|live
  - `command.kind` (useRunCommand): reading|none|found
  - `detail` (useLoadedPullDetail (never fetches)): null|loaded
  - `clone.status` (useClone): none|cloning|failed|added
  - `removed` (useCheckoutMemory): null|facts
  - `places` (usePlaces): 0|1+
- **Intended states:** checking-out, updating, ready, running, new-commits, blocked, removing, reconnecting, offline, waiting, none, cloning, clone-failed, removed
- **Raw combinations:** 5760
- **Unguarded:**
  - checkout stale (or blocked/fetching) with a run live: chipView reads `run` only in `ready`, so the chip shows 'N new commits · Update' and the menu's row is 'Run <command>' (enabled for new-commits), not Stop; clicking it restarts the command, and nothing in the chip can stop it
  - detail null (still loading, or failed: this hook never fetches) with Hosts enabled: a click under 'Check out on' returns before acting and leaves the menu open; the chip's 'Check out on <host>' while offline does nothing either
  - a checkout exists but its Host is not in `hosts` (host null): the view falls to waiting/none while held≠null; with places=0 the menu shows the clone section for a pull request that has a checkout
  - command reading while the checkout is not ready/stale (first seen blocked or updating): 'reading package.json…' though nothing reads until it is ready; head null gives 'no dev or start script' during the first checkout
  - state blocked with checkout.blocked===null: shown as 'Checked out … at <sha>' with Run
  - removed≠null with a clone under way: 'Checkout removed from …' wins over cloning
- **Arrives asynchronously:** Host event fold (checkout state); GitHub pull detail; terminal tab status; files.read of package.json
- **Traced bug (not run):** Start Run in a ready Review Checkout, then the pull request gets new commits and the Host marks the checkout stale: fromCheckout's stale branch ignores input.run, so Stop disappears from the chip and the menu offers 'Run' on a command that is already running (runInTerminal closes the old process and starts it again).
- **Tests:** review/checkout/model/model.test.ts, review/checkout/useCheckout.test.tsx (stale-with-run not checked)

### 08-6 · Review → Review Checkout chip: 'Discard edits…' confirmation in the menu

**Medium** · temporal · size S · sequence-in-flags, split-decision

- **Component:** `PullCheckoutChip / Blocked`
- **Where:** `apps/desktop/src/renderer/features/review/checkout/ui/CheckoutChip.tsx:45`, `apps/desktop/src/renderer/features/review/checkout/ui/CheckoutChip.tsx:47`, `apps/desktop/src/renderer/features/review/checkout/ui/CheckoutChip.tsx:53`, `apps/desktop/src/renderer/features/review/checkout/ui/CheckoutChip.tsx:63`, `apps/desktop/src/renderer/features/review/checkout/ui/CheckoutChip.tsx:65`
- **Decided by:**
  - `open` (useState in PullCheckoutChip (Popover)): false|true
  - `asking (chip)` (useState in PullCheckoutChip): false|true
  - `asking (menu)` (useState in Blocked, seeded and raised from askFirst by an effect): false|true
  - `view.kind` (useCheckout): blocked with a confirm|none or clone-failed|other
- **Intended states:** closed, open on the state, open at the confirmation, confirmed (closing)
- **Raw combinations:** 24
- **Unguarded:**
  - open=false with asking=true: the menu closes through onDone (setOpen(false)), which never reaches onOpenChange, the only place asking is reset; the next open from the chip's label on a blocker with a confirm mounts Blocked at 'Discard N changed files?'
  - chip asking=true, menu asking=false (after 'Keep them'): the two copies disagree, and clicking the chip's action again just toggles the popover shut
  - asking set true for none/clone-failed (the action only opens the menu there) and carried into a later blocked view
- **Arrives asynchronously:** the checkout becoming blocked again after a fix
- **Traced bug (not run):** Chip action 'Discard edits and update' opens the menu at its confirmation; confirming runs the fix and calls onDone → setOpen(false), leaving asking=true. If the checkout is blocked by edits again in the same Review, clicking the chip's label (not its action) opens the menu already showing the destructive confirmation.
- **Tests:** none found

### 08-7 · Review → Review Checkout: 'Discard edits and remove', and a run restarting after Update

**Medium** · temporal · size M · sequence-in-flags

- **Component:** `CheckoutPublisher (finishDiscards / restartRun) with checkoutMemory`
- **Where:** `apps/desktop/src/renderer/features/review/checkout/Publisher.tsx:42`, `apps/desktop/src/renderer/features/review/checkout/Publisher.tsx:84`, `apps/desktop/src/renderer/features/review/checkout/Publisher.tsx:99`, `apps/desktop/src/renderer/features/review/checkout/Publisher.tsx:107`, `apps/desktop/src/renderer/features/review/checkout/Publisher.tsx:113`
- **Decided by:**
  - `checkout.state` (Host model, read whenever any held checkout changes): fetching|ready|stale|blocked|removing
  - `removeAfterDiscard has key` (checkoutMemory (window memory)): false|true
  - `restartAfterUpdate[key]` (checkoutMemory (window memory)): unset|command
  - `sent has key` (module Map in Publisher): false|true
  - `blocked.during` (checkout.blocked): remove|other
- **Intended states:** idle, discarding, then remove, removing, updating, then restart the run, cancelled by a blocker
- **Raw combinations:** 80
- **Unguarded:**
  - removeAfterDiscard set while the checkout still reads blocked (the click is made in blocked; the Host has not folded the discard yet): any change to any held checkout re-runs finishDiscards, which sees blocked and clears the flag, so the edits are discarded and the checkout is kept
  - restartAfterUpdate set and the update command fails to send: the run was already stopped, the checkout stays stale, and nothing restarts it or clears the flag until some later ready
  - restartAfterUpdate set and the checkout reads ready on the old head (the Host answered without a fetch): the run restarts at once, before the update
  - either flag set, then the window reloads or the Host stays away: the intent is forgotten or waits with no sign in the chip (the chip shows only the checkout's own state)
- **Arrives asynchronously:** Host event fold of UpdateReviewCheckout / RemoveReviewCheckout; github.checkouts feed; terminal exit
- **Tests:** none found for finishDiscards/restartRun (review/checkout/model/model.test.ts covers the pure model)

### 08-8 · Review → Review Checkout chip: 'Clone on…' (no Workspace has the repository)

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `cloneOn / useClone / withoutCheckout / useCheckout`
- **Where:** `apps/desktop/src/renderer/features/review/checkout/clone.ts:27`, `apps/desktop/src/renderer/features/review/checkout/clone.ts:61`, `apps/desktop/src/renderer/features/review/checkout/clone.ts:76`, `apps/desktop/src/renderer/features/review/checkout/clone.ts:103`, `apps/desktop/src/renderer/features/review/checkout/clone.ts:121`
- **Decided by:**
  - `clone.status` (clones store (window memory, per repository)): none|cloning|failed|added
  - `places` (usePlaces (PR list matched Workspaces)): 0|1+
  - `RegisterWorkspace result` (send(), result dropped): accepted|refused
  - `git exit observed` (followExit on the clone terminal): no|yes
- **Intended states:** none, cloning, clone failed, added, waiting for the PR list, Workspace holds it (clone forgotten)
- **Raw combinations:** 32
- **Unguarded:**
  - added with places=0 and RegisterWorkspace refused (or the PR list never matching the new Workspace): withoutCheckout shows 'Cloning on <host> · git clone' with no action, indefinitely
  - failed with places>0 (a Workspace came to hold the repository another way): clone-failed is checked before places, so the chip stays 'Couldn't clone · Retry' and the clone is never forgotten (only 'added' is)
  - cloning and the terminal's exit never observed (Host drops mid-clone): stays cloning; after a window reload the store is empty and the chip offers 'Clone on…' over a clone still running
- **Arrives asynchronously:** git clone exit in a terminal; RegisterWorkspace command; PR list poll matching Workspaces
- **Traced bug (not run):** git clone exits 0, finished() sets status 'added' and fires RegisterWorkspace without reading its result; if the Host refuses it (the code toasts 'Couldn’t add the cloned folder as a workspace'), places stays 0 and chipView keeps returning cloning: the chip reads 'Cloning on <host> · git clone' for good.
- **Tests:** review/checkout/model/model.test.ts (pure chip model); none found for clone.ts

### 08-9 · Review header → a worker's Claim: Approve / Send to @worker / Accept and merge myself

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `ClaimActions / WorkerPrimary`
- **Where:** `apps/desktop/src/renderer/features/review/constellation/WorkerAction.tsx:88`, `apps/desktop/src/renderer/features/review/constellation/WorkerAction.tsx:91`, `apps/desktop/src/renderer/features/review/constellation/WorkerAction.tsx:93`, `apps/desktop/src/renderer/features/review/constellation/WorkerAction.tsx:97`, `apps/desktop/src/renderer/features/review/constellation/WorkerAction.tsx:105`
- **Decided by:**
  - `kind` (workerActionKind(attempt)): review|working|settled
  - `hostKey` (useLeadPlace (Lead's Host among hosts)): null|key
  - `busy` (useState): false|true
  - `approved` (attempt.approvedByUserAt): false|true
  - `seen.head vs live.head` (useState(seen) vs attempt.claim.head): same|amended
  - `seen.revision vs live.revision` (useState(seen) vs attempt.revision): same|behind
- **Intended states:** working, settled, claim to review, busy, approved, the Lead merges, claim amended, re-read first
- **Raw combinations:** 96
- **Unguarded:**
  - kind=review with hostKey null (the Lead's Host not listed): only 'Attempt N' shows, no action and no reason
  - revision moved with the same head: `amended` compares heads only, so there is no banner to refresh `seen`, and 'Accept and merge myself' sends the stale seen.revision
  - approved and amended together: 'Approved' (disabled) beside 'Claim amended · review <sha>'; taking the banner leaves Approve disabled as approved for the head no longer shown
  - busy=true and the request rejects: run() has no finally, so the control stays dimmed and disabled
  - the refusal toast's 'Approve' runs the closure from the render that asked, after the Attempt changed or the header unmounted
- **Arrives asynchronously:** constellation.review answers; Attempt updates from the Lead's Host (amendment, approval)
- **Tests:** review/constellation/actions.test.tsx, actions.tear.ts, model.test.ts cover the actions and captions; no test of the component's flags found

### 09-10 · Review → Overview → 'Publish as description' popover

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `PublishButton`
- **Where:** `apps/desktop/src/renderer/features/review/overview/ui/Publish.tsx:38`, `apps/desktop/src/renderer/features/review/overview/ui/Publish.tsx:39`, `apps/desktop/src/renderer/features/review/overview/ui/Publish.tsx:40`, `apps/desktop/src/renderer/features/review/overview/ui/Publish.tsx:43`, `apps/desktop/src/renderer/features/review/overview/ui/Publish.tsx:77`
- **Decided by:**
  - `open` (useState): false|true
  - `busy` (useState): false|true
  - `error` (useState): null|message
  - `body/head props` (parent (the walkthrough can be rewritten meanwhile)): as when confirmed|changed
- **Intended states:** closed, confirming, publishing, failed (message shown), published (closed)
- **Raw combinations:** 16
- **Unguarded:**
  - busy × closed (Cancel or a click outside mid-publish; Cancel is not disabled): a failure sets `error` on a closed popover, so the user gets no word that the description was not published
  - closed × error: the stale message greets the next open, possibly beside a different preview body
  - busy × open after reopening: the confirm button is disabled with nothing saying a publish is under way
  - success after Cancel: the description is replaced on GitHub although the user cancelled
- **Arrives asynchronously:** publishDescription (GitHub write)
- **Tests:** none found for PublishButton (apps/desktop/src/renderer/features/review/overview/ui/OverviewTab.test.tsx covers the tab)

### 09-3 · Agent Session Review → diff pane standing in as Schema Diff / Route timings / diff

**Medium** · derived · size M · product-of-flags, sibling-conditionals, css-hidden, split-decision

- **Component:** `ReviewBody.Ready + useSchemaSection/useTracesSection + schemaPaneStore/tracesPaneStore + useSchemaDiff/useReviewTraces`
- **Where:** `apps/desktop/src/renderer/features/review/ui/ReviewBody.tsx:175`, `apps/desktop/src/renderer/features/review/ui/ReviewBody.tsx:266`, `apps/desktop/src/renderer/features/review/ui/ReviewBody.tsx:269`, `apps/desktop/src/renderer/features/review/ui/ReviewBody.tsx:281`, `apps/desktop/src/renderer/features/review/ui/ReviewBody.tsx:288`
- **Decided by:**
  - `schemaPaneStore.open[subjectKey]` (module store, survives the Review closing): absent|id of a shown source|id of a source no longer shown
  - `tracesPaneStore.open.has(subjectKey)` (second module store, kept exclusive with the first by a store subscription): true|false
  - `schema` (useReviewSchema → useSchemaDiff (null = unsupported | not answered for this key | failed)): null|sources
  - `traces` (useReviewTraces): null|ready(rows)|ready(no rows)|failed, each ± loading
  - `pane.kind` (paneState(files, items, complete, scale)): diff|message
  - `session !== null` (prop): true|false
- **Intended states:** diff, message (reading / no changes / pick a file), Schema Diff of source X, Route timings
- **Raw combinations:** 96
- **Unguarded:**
  - Schema Diff open × Turn pick changes: useSchemaDiff returns null until the new key answers, so `shown` goes null, the pane falls back to the file diff and the Data rows vanish, then it flips back to the Schema Diff by itself when the answer lands (traces keep the last answer with `loading`, schema does not)
  - Schema Diff open × the new pick's diff has no such source, or the fetch fails (failure is collapsed into null): silently the file diff, with the store still saying 'open'; the pane jumps back to the Schema Diff later when the source reappears
  - Route timings open × new answer has no rows (list null): same silent fallback and later jump back
  - useReviewTraces: plan becomes null (picked Turn no longer among turns) with an earlier answer seen: answer stays shown with loading:true ('comparing…') and no request in flight
  - open flags persist per subject in module stores: reopening the Review starts on the Schema Diff / Route timings instead of the diff
  - DiffPane kept mounted under `hidden` while replaced: its draw check (DiffPane.tsx:191) still runs on every items change; if Pierre reports no rendered items while display:none it latches `undrawn` and the user returns to 'The diff didn’t draw' (not verified: @pierre/diffs is not installed in this checkout)
  - TracesCompareBody ignores answer.loading: the body shows the previous pick's rows and caption with no sign it is stale while the files list says 'comparing…'
- **Arrives asynchronously:** data.schemaDiff answer per pick; traces.compare answer per pick; diff batches
- **Tests:** apps/desktop/src/renderer/features/review/schema/SchemaDiffBody.test.tsx, apps/desktop/src/renderer/features/review/traces/useReviewTraces.test.tsx and useReviewTraces.refetch.test.tsx cover the bodies and the traces hook; none found for ReviewBody's pane choice, the two pane stores or useSchemaDiff

### 09-4 · Review → centre pane before the diff is ready ('Reading the diff…' / placeholder / failure)

**Medium** · derived · size S · split-decision, product-of-flags

- **Component:** `ReviewBody.Body + Waiting (with SessionReview / PullReview placeholder)`
- **Where:** `apps/desktop/src/renderer/features/review/ui/ReviewBody.tsx:119`, `apps/desktop/src/renderer/features/review/ui/ReviewBody.tsx:328`, `apps/desktop/src/renderer/features/review/ui/ReviewBody.tsx:346`, `apps/desktop/src/renderer/features/review/ui/SessionReview.tsx:46`, `apps/desktop/src/renderer/features/review/ui/SessionReview.tsx:120`
- **Decided by:**
  - `diff.kind` (useReviewDiff(source)): idle|loading|failed|ready
  - `placeholder` (parent (PullReview: checkout wait; SessionReview: no turns)): null|{title,fact}
  - `session` (useSession(...).session (null until the feed's Snapshot)): null|session
  - `turns.length` (reviewTurns(model.turns)): 0|>0
- **Intended states:** reading, waiting on checkout / no turns (placeholder), failed, ready
- **Raw combinations:** 32
- **Unguarded:**
  - diff idle (source null because session === null) × placeholder null: 'Reading the diff…' though nothing is being read; it stays if the session's Snapshot never lands (Host away, session gone)
  - diff failed × placeholder non-null: `placeholder ?? failed` hides the read failure behind the parent's sentence
  - diff ready × placeholder non-null ('No turns yet'): placeholder dropped, Ready's own paneState message ('No changes') shows instead; two components word the same empty state
  - idle and loading render identically, so 'no source' cannot be told from 'fetching'
- **Arrives asynchronously:** session feed Snapshot; diff load
- **Tests:** none found for ReviewBody or SessionReview

### 09-5 · Agent Session Review → Turn picker in the header

**Medium** · derived · size S · product-of-flags, split-decision

- **Component:** `SessionReview + SessionHeader/TurnPicker`
- **Where:** `apps/desktop/src/renderer/features/review/ui/SessionReview.tsx:37`, `apps/desktop/src/renderer/features/review/ui/SessionReview.tsx:40`, `apps/desktop/src/renderer/features/review/ui/SessionReview.tsx:46`, `apps/desktop/src/renderer/features/review/ui/SubjectHeader.tsx:174`, `apps/desktop/src/renderer/features/review/ui/SubjectHeader.tsx:188`
- **Decided by:**
  - `pick` (SessionReview useState; set by the picker or subject.turnId, never reset): all|turn(id)
  - `pending` (pendingTurns(turns, acceptedThroughIndex): shrinks on accept, grows per Turn, falls back to every Turn when none is pending): 0..n turns
  - `picker options` (pickerOptions(pending): last PICKER_TURNS of pending + All): subset of pending
  - `picker rendered` (pending.length > 1): true|false
- **Intended states:** all pending Turns, one pending Turn picked (shown as the checked segment)
- **Raw combinations:** 8
- **Unguarded:**
  - pick = Turn X × X no longer in pending (accepted) × pending.length > 1: diff, Schema Diff and Route timings stay narrowed to X while no segment is checked
  - pick = Turn X × pending.length <= 1: picker not rendered at all; the Review stays narrowed to X (possibly an accepted Turn) under a caption '1 turn since your last review' with no control to widen it
  - pick = Turn X × X older than the last PICKER_TURNS pending Turns: narrowed, nothing checked
  - subject.turnId names a Turn outside pending (opened from Data's 'Schema diff'): same states on first render
- **Arrives asynchronously:** Turns ending / being accepted while the Review is open
- **Tests:** apps/desktop/src/renderer/features/review/ui/SubjectHeader.test.tsx renders the header; none found for pick against a changing pending list

### 09-6 · Review → diff pane 'The diff didn’t draw' recovery

**Medium** · temporal · size M · sequence-in-flags

- **Component:** `DiffPane`
- **Where:** `apps/desktop/src/renderer/features/review/ui/DiffPane.tsx:184`, `apps/desktop/src/renderer/features/review/ui/DiffPane.tsx:185`, `apps/desktop/src/renderer/features/review/ui/DiffPane.tsx:187`, `apps/desktop/src/renderer/features/review/ui/DiffPane.tsx:191`, `apps/desktop/src/renderer/features/review/ui/DiffPane.tsx:206`
- **Decided by:**
  - `undrawn` (useState): false|true
  - `attempt` (useState counter used only to re-run effects): 0..n
  - `first / second timers` (closure vars in an effect keyed on [items, attempt]): none|first armed|second armed
  - `synced ref` (useRef {order, signatures, versions}: what Pierre is believed to hold): empty|matches Pierre|diverged
  - `handle.current` (CodeView ref (null while the undrawn empty state replaces CodeView)): null|handle
  - `items.length` (prop): 0|>0
- **Intended states:** syncing, drawn, checking (1.5 s), resent, checking again, undrawn (says so), retrying
- **Raw combinations:** 96
- **Unguarded:**
  - undrawn = true × items change (more files parse, a file is opened, the list empties): CodeView is unmounted so the first timer returns at `handle.current === null`; nothing clears undrawn, the empty state stays (with a live file count, even '0 files ready') until 'Try again' is clicked
  - items change inside either 1.5 s window: cleanup cancels both timers and restarts the whole sequence, so a diff whose items keep changing (batches, annotations, viewed marks) is never checked and never reports
  - first check passes because drawn() counts ANY rendered item: Pierre dropping only the newly added batch is never noticed
  - after resend(), `synced` claims the new order whether or not getInstance() was undefined (the optional call silently no-ops): later sync() calls only append/update against a state Pierre does not hold
  - second check reads setUndrawn(!drawn()) once; a draw that lands just after it leaves the false alarm up
- **Arrives asynchronously:** Pierre's worker-pool render; items arriving in batches; two setTimeout checks
- **Tests:** none found (no test references DiffPane, DRAW_CHECK_MS or review-undrawn)

### 08-14 · Review → Conversation tab composer (Comment now / Add to review)

**Low** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `Composer`
- **Where:** `apps/desktop/src/renderer/features/review/overview/ui/Conversation.tsx:76`, `apps/desktop/src/renderer/features/review/overview/ui/Conversation.tsx:79`, `apps/desktop/src/renderer/features/review/overview/ui/Conversation.tsx:84`, `apps/desktop/src/renderer/features/review/overview/ui/Conversation.tsx:93`, `apps/desktop/src/renderer/features/review/overview/ui/Conversation.tsx:96`
- **Decided by:**
  - `text` (useState): empty|typed
  - `added` (useState): false|true
  - `state.busy` (useState): false|true
  - `state.error` (useState): null|message
  - `pending` (detail.pendingReview !== null (prop)): false|true
- **Intended states:** empty, typed, posting now, post failed, added to the review
- **Raw combinations:** 32
- **Unguarded:**
  - busy=true and the text edited: the field stays editable, and on success setText('') clears whatever was typed after the click
  - busy=true and ⌘↵: add() does not read busy (its button does), so the same text is posted now and also added to the review
  - error set, then Add to review: the error line stays above a field that now reads 'In your review'
- **Arrives asynchronously:** github.pull.comment, then a detail refresh
- **Traced bug (not run):** Click 'Comment now' and keep typing before GitHub answers: the textarea is not locked while busy, and the success path calls setText(''), so the newly typed text is lost.
- **Tests:** none found

### 08-15 · Review → Commits tab narrowing Changes to one commit ('Showing <sha> · All changes')

**Low** · derived · size S · product-of-flags, split-decision

- **Component:** `Commits / ScopeStrip / scopeStore`
- **Where:** `apps/desktop/src/renderer/features/review/overview/model/scope.ts:15`, `apps/desktop/src/renderer/features/review/overview/model/scope.ts:20`, `apps/desktop/src/renderer/features/review/overview/ui/Commits.tsx:42`, `apps/desktop/src/renderer/features/review/overview/ui/Commits.tsx:58`, `apps/desktop/src/renderer/features/review/overview/ui/Commits.tsx:74`
- **Decided by:**
  - `scope` (scopeStore per Review (kept while the app runs)): null|commit
  - `scope.oid in commits` (overview.commits from the detail): yes|no
  - `mergeBase` (the Review Checkout): null|sha
- **Intended states:** all changes, one commit picked
- **Raw combinations:** 8
- **Unguarded:**
  - scope set and its commit no longer in the pull request (force-push, or the checkout updated past a rebase): the strip still reads 'Showing <sha>', Changes stays narrowed to that commit, and Commits marks no row as current
  - scope set with a parent taken from the old commit list: after commits are reordered the range parent..oid is no longer that commit alone
- **Arrives asynchronously:** pull detail poll (commit list); Review Checkout update
- **Tests:** none found

### 08-16 · Review → a pull request file's Viewed mark (optimistic click, GitHub's answer, the next detail)

**Low** · temporal · size M · sequence-in-flags

- **Component:** `markPull / settlePull (viewedStore)`
- **Where:** `apps/desktop/src/renderer/features/review/data/viewedStore.ts:45`, `apps/desktop/src/renderer/features/review/data/viewedStore.ts:86`, `apps/desktop/src/renderer/features/review/data/viewedStore.ts:91`, `apps/desktop/src/renderer/features/review/data/viewedStore.ts:99`, `apps/desktop/src/renderer/features/review/data/viewedStore.ts:117`
- **Decided by:**
  - `pending[key]` (viewedStore): unset|viewed|unviewed
  - `clicks[key].inFlight` (module Map): 0|1|2+
  - `clicks[key].latest` (module Map): this click|a later click
  - `acked[key]` (module Map (detail revision at GitHub's answer)): unset|below the detail's revision|at or above it
  - `remote(path)` (the stored pull detail): agrees|differs
- **Intended states:** settled (GitHub's value), clicked, in flight, accepted, waiting for a newer detail, refused and undone
- **Raw combinations:** 108
- **Unguarded:**
  - click A (viewed) accepted, then click B (unviewed) refused while it is the latest: forget() drops pending and acked, so the row shows the stored detail's value from before A although GitHub holds A, until a newer detail lands
  - two accepted clicks whose requests reach GitHub out of order: pending holds the later click, GitHub the earlier; no detail ever agrees, so pending masks GitHub's value for the rest of the window
  - accepted with no newer detail (the feed stops): stays pending; harmless only while the click and GitHub agree
- **Arrives asynchronously:** github.files.setViewed answers (may interleave); github.pull.detail / github.details revisions
- **Tests:** review/data/viewedStore.tear.ts, review/data/viewedModel.testing.ts

## Desktop App · data

### 03-1 · Data → Table tab (loading its structure and rows)

**High** · temporal · size L · product-of-flags, sibling-conditionals, split-decision, sequence-in-flags

- **Component:** `TableTabBody (useSource, useDescribe, usePages, useLoadTrace)`
- **Where:** `apps/desktop/src/renderer/features/data/ui/TableTab.tsx:79`, `apps/desktop/src/renderer/features/data/ui/TableTab.tsx:110`, `apps/desktop/src/renderer/features/data/ui/TableTab.tsx:122`, `apps/desktop/src/renderer/features/data/ui/TableTab.tsx:197`, `apps/desktop/src/renderer/features/data/data/hooks.tsx:160`
- **Decided by:**
  - `sources.status` (useDataSources(at) via useSource): loading|ready|failed
  - `described.status` (useDescribe(at, input) local state + `shown` ref): loading|ready|failed
  - `detail` (described.value instanceof TableDetail): null|TableDetail
  - `view` (useTableView(at, tab.id) store): data|structure
  - `problem` (filterProblem(engine, where)): null|string
  - `pages.status` (usePages local state): loading|ready|failed
  - `pages.fetching` (usePages local state): true|false
  - `pages.done` (usePages local state): true|false
- **Intended states:** waiting for sources, describing, describe failed, structure, filter can't run, first page loading, rows (more to come), rows (fetching next page), rows (all read / capped), no rows, first page failed
- **Raw combinations:** 864
- **Unguarded:**
  - pages.status=failed with rows already loaded (a later page failed): body() swaps the whole grid for 'The filter didn't run', dropping the rows on screen and the footer with the staged-edits bar; nothing retries because the request key is unchanged
  - described=ready but the value is not a TableDetail: key stays null, usePages stays at INITIAL (status loading, fetching true) and the footer reads 'Loading rows…' for good; loadEnd() names this 'no-detail' for the trace but nothing renders it
  - view=structure while described=loading: body() returns null, a blank panel with no loading line
  - sources.status=failed: useSource falls back to engine 'postgres' and source null, so a MySQL table is described again under Postgres quoting and the tab edits as if its source were not listed
  - tab switched between two Table tabs: one render pairs the previous tab's ready TableDetail with the new tab's id (useDescribe resets in its effect), so request/key are built from the wrong detail
  - the same inputs are decided three times: body() (Failed vs TableData), Count/empty in TableData (status, done, fetching), and loadEnd() in useLoadTrace, which is already a tagged union but only feeds the Span
- **Arrives asynchronously:** data.sources.watch snapshots; data.describe answer; data.query / data.query.stream pages (header, rows, end, failed)
- **Traced bug (not run):** (1) Scroll a Table tab past its first page while the next page's query fails (Host drops, statement error): usePages.failed sets status 'failed' keeping rows (usePages.ts:165), and TableTab.tsx:206 replaces the grid, its rows and the footer (StagedBar, Commit, Discard) with 'The filter didn't run'; only changing the filter reloads. (2) With two Table tabs open, click from one to the other: tabBody() has no key (tabKinds.tsx:15) so TableTabBody keeps useDescribe's state; in the first render `detail` is the previous table's, key becomes '<new tab id>\0<where>', and usePages' effect sends a page query for the new table ordered by the previous table's primary key before useDescribe's queued reset cancels it.
- **Tests:** ui/TableTab.test.tsx (single-tab loads, describe failure, filter problem, Self-Trace outcomes); no case for a later page failing or for switching between two Table tabs

### 04-1 · Agent Session conversation -> Data write approval card (Run / Deny with a reason)

**High** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `WriteApprovalCard (+ deny.ts store)`
- **Where:** `apps/desktop/src/renderer/features/data/write/WriteApprovalCard.tsx:231`, `apps/desktop/src/renderer/features/data/write/WriteApprovalCard.tsx:235`, `apps/desktop/src/renderer/features/data/write/WriteApprovalCard.tsx:257`, `apps/desktop/src/renderer/features/data/write/WriteApprovalCard.tsx:260`, `apps/desktop/src/renderer/features/data/write/WriteApprovalCard.tsx:272`
- **Decided by:**
  - `sent` (useState in WriteApprovalCard (optimistic, per mounted card)): null|allowed|denied
  - `outcome` (prop from the session model (the Daemon's word)): null|allowed|ran|failed|denied|unknown|expired
  - `deny.open` (denyStore (zustand), shared by every view of the approval): true|false
  - `deny.draft` (denyStore): empty|reason
- **Intended states:** waiting, deny-field-open, sending-run, sending-deny, settled (allowed/ran/failed/denied/unknown/expired)
- **Raw combinations:** 84
- **Unguarded:**
  - sent set, outcome still null, card remounts (the conversation unmounts and mounts again): `sent` is component state, so the card is back to Run/Deny while the first decision is still in flight and a second RespondToApproval can be sent; the shared deny store survives the remount but the 'answered' fact does not
  - sent={allowed} before the Daemon confirms: the card already renders the settled 'allowed' line; when decide() answers not-ok it flips back to the full card (settled -> waiting), with no 'sending' state in between
  - decide() rejecting instead of resolving false: nothing catches it, `sent` stays set and the card shows a settled line for a write the Daemon is still waiting on
  - deny.open=true with an outcome that arrived from elsewhere (answered in the inbox): closeDeny only runs after this card's own successful answer, so the store keeps open=true and the draft for a settled request
- **Arrives asynchronously:** decide() -> RespondToApproval round trip; the Daemon's write outcome on the session feed; askDenyReason from the inbox, a notification or the Deny shortcut
- **Tests:** apps/desktop/src/renderer/features/data/write/WriteApprovalCard.test.tsx, apps/desktop/src/renderer/features/data/write/model.test.ts

### 03-10 · Data Source Approval card (conversation and Data's connection card)

**Medium** · temporal · size M · sequence-in-flags, split-decision, product-of-flags

- **Component:** `DataSourceApprovalCard / PendingDataApproval / decide.ts decisionStore`
- **Where:** `apps/desktop/src/renderer/features/data/approval/DataSourceApprovalCard.tsx:52`, `apps/desktop/src/renderer/features/data/approval/DataSourceApprovalCard.tsx:59`, `apps/desktop/src/renderer/features/data/approval/DataSourceApprovalCard.tsx:71`, `apps/desktop/src/renderer/features/data/approval/PendingDataApproval.tsx:70`, `apps/desktop/src/renderer/features/data/approval/decide.ts:146`
- **Decided by:**
  - `decided[key]` (decisionStore (optimistic, set before the command is sent)): null|approved|denied
  - `alreadyApproved` (prop: source.access === 'approved' from the sources list): true|false
  - `settled` (module-level Set in decide.ts (settleOnce)): not tried|tried
  - `RespondToApproval in flight` (implicit (awaited send, no flag)): none|pending
  - `request still pending` (hostModels[...].pendingApprovals (the card's existence)): pending|resolved
- **Intended states:** open, answer sent (approved / denied) awaiting the Daemon, refused: open again, auto-answered because the target is approved already, resolved (card gone)
- **Raw combinations:** 48
- **Unguarded:**
  - there is no 'sending' state: 'Approved. Agents can read it now.' shows from the click, before the Host accepts, and flips back to Deny / Approve if it refuses
  - alreadyApproved + auto-answer refused once: settled keeps it from being sent again, decided is forgotten, so the card shows Deny / Approve for a target the list says is approved, with nothing saying an answer was tried
  - decided='denied' here + alreadyApproved=true (approved on another device before the Daemon resolves this request): the card says 'Denied. No agent can reach it.' beside a source shown as approved
  - two effects answer for the user from different sources (the card's on source.access, useSettleCoveredApprovals on local grants), sharing only the settled Set; settled is never cleared, so a key refused once is never auto-answered again in this launch
  - answer accepted but the request never leaves pendingApprovals: the settled line stays with no way to answer again
- **Arrives asynchronously:** RespondToApproval accept / refuse; pendingApprovals from the Daemon's feed; data.sources.watch (source.access)
- **Tests:** approval/DataSourceApprovalCard.test.tsx, PendingDataApproval.test.tsx, decide.test.ts, settle.test.tsx

### 03-2 · Data → Table tab → filter well (WHERE …)

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `FilterWell`
- **Where:** `apps/desktop/src/renderer/features/data/ui/table/FilterWell.tsx:61`, `apps/desktop/src/renderer/features/data/ui/table/FilterWell.tsx:66`, `apps/desktop/src/renderer/features/data/ui/table/FilterWell.tsx:107`, `apps/desktop/src/renderer/features/data/ui/TableTab.tsx:242`, `apps/desktop/src/renderer/features/data/ui/tabKinds.tsx:14`
- **Decided by:**
  - `draft` (useState in FilterWell, re-synced by an effect on `value`): equals applied value|differs (pending)
  - `value` (useTableView(at, tab.id).filter prop): this tab's applied filter
  - `open` (useState (completion popup)): null|{at,index}
  - `tab identity` (parent's tab prop; the component is not keyed by it): same tab|another tab
- **Intended states:** clean (draft = applied), pending draft ('↵ to filter'), completing
- **Raw combinations:** 8
- **Unguarded:**
  - pending draft + tab changes to one whose applied filter is the same string: the effect on [value] does not fire, so the other tab shows the first tab's unapplied draft with '↵ to filter'
  - open completion popup + tab change: the popup's items (the previous table's columns) stay until blur
- **Traced bug (not run):** Open two Table tabs, both unfiltered. Type a filter in tab A without pressing ↵, click tab B: TableTabBody and FilterWell are reused (tabKinds.tsx:15 has no key), `value` is '' for both so FilterWell.tsx:66 does not reset the draft; tab B's well shows A's text and ↵ applies it to B.
- **Tests:** ui/TableTab.test.tsx covers apply/escape on one tab; nothing for a draft across tabs

### 03-3 · Data → grid → cell inspector and cell editor

**Medium** · derived · size S · product-of-flags, sibling-conditionals

- **Component:** `DataGrid`
- **Where:** `apps/desktop/src/renderer/features/data/grid/DataGrid.tsx:229`, `apps/desktop/src/renderer/features/data/grid/DataGrid.tsx:230`, `apps/desktop/src/renderer/features/data/grid/DataGrid.tsx:320`, `apps/desktop/src/renderer/features/data/grid/DataGrid.tsx:458`, `apps/desktop/src/renderer/features/data/grid/DataGrid.tsx:482`
- **Decided by:**
  - `inspect` (useState in DataGrid): null|{at: row/col index, note}
  - `edit` (useState in DataGrid): null|{at, editable, typed}
  - `editing` (prop (table edits; undefined for SQL results)): undefined|GridEditing
  - `rows / columns identity` (props; replaced on filter, reload or tab switch): same set|replaced
- **Intended states:** grid only, inspecting a cell, editing a cell
- **Raw combinations:** 16
- **Unguarded:**
  - inspect set + rows/columns replaced (filter applied, Back, another Table tab): the inspector stays open on the same row/column index and shows a different cell, or vanishes when the column index no longer exists while `inspect` stays set and reappears later
  - edit set + editing becomes undefined or the cell becomes non-editable: the editor is hidden by the render condition but `edit` stays set and the editor returns when editing does
  - inspect and edit are separate values; open() clears inspect when it sets edit, but space (setInspect) does not clear edit, so both being set is only ruled out by the editor stopping key propagation
- **Arrives asynchronously:** rows arriving page by page or replaced by a new query
- **Traced bug (not run):** Open two Table tabs. In tab A press space on a cell (inspector opens), then click tab B's tab: TableTabBody → TableData → DataGrid are all reused (no key anywhere on the path), `inspect` survives, and the inspector now shows tab B's value at the same row and column index under B's column name.
- **Tests:** grid/DataGrid.test.tsx and grid/grid.test.ts cover opening/closing the inspector and editor on fixed rows; nothing replaces rows while one is open

### 03-4 · Data → Table tab → staged edits (Commit ⌘S, remote confirm, conflicts, closing a tab with edits)

**Medium** · temporal · size M · sequence-in-flags, split-decision, product-of-flags

- **Component:** `StagedBar / CommitError / Conflicts / ConfirmCommit / CloseStaged over edits store + commit.ts`
- **Where:** `apps/desktop/src/renderer/features/data/ui/table/edits/StagedBar.tsx:54`, `apps/desktop/src/renderer/features/data/ui/table/edits/StagedBar.tsx:107`, `apps/desktop/src/renderer/features/data/ui/table/TableData.tsx:86`, `apps/desktop/src/renderer/features/data/ui/table/TableData.tsx:195`, `apps/desktop/src/renderer/features/data/ui/table/TableData.tsx:203`
- **Decided by:**
  - `edits.commit.status` (editsStore (CommitState)): idle|confirming|committing|failed|committed
  - `sorted.send.size` (sendable(target, staged)): 0|>0
  - `sorted.changed.length` (staged cells marked conflict): 0|>0
  - `readOnly` (useTableEdits (source.writes/access, key shape)): null|reason
  - `target` (useTableEdits (null while loading, read-only or rows not ready)): null|CommitTarget
  - `closing` (editsStore.closing (one global value)): null|this session's tab|another session's tab
- **Intended states:** nothing staged, read-only, staged, held by a conflict, confirming (remote, more than one row), committing, commit failed, committed, asked to close with edits, closing once the commit lands
- **Raw combinations:** 240
- **Unguarded:**
  - committed + readOnly non-null + nothing staged: StagedBar shows 'Committed N changes' and never the read-only reason or 'Connection…', because 'committed' is only left by a new edit and a read-only table takes none
  - confirming + target null or locality no longer remote (sources re-listed): ConfirmCommit is unmounted while status stays 'confirming', then pops open again unasked when target returns
  - runCommit has no status guard (only requestCommit does): 'Commit to …' in ConfirmCommit calls it directly, so a second click before the dialog closes sends the same edits twice and the second answer marks the cells just written as conflicts
  - closing set + committing → commit fails or conflicts: CloseStaged flips from 'Committing changes to X…' to 'Discard staged changes to X?' with no word that the commit failed (CommitError is behind the modal)
  - closing set + committing → commit sends only shown rows and lands: staged still holds hidden-row cells, so the close effect does not fire and the dialog becomes the Discard prompt
  - closing is one global value compared to the mounted session: set for a tab, then leave Data mode by keyboard; the dialog reopens whenever that session's Data mode mounts again
  - send.size=0 with only gone/hidden cells staged: StagedBar renders as if nothing were staged (or 'Committed'), while Conflicts above lists the same cells
- **Arrives asynchronously:** data.edits.commit answer (ok, error, conflicts); sources re-listed (access / writes change); rows re-read after a commit
- **Traced bug (not run):** Commit an edit on a local Data Source (footer: 'Committed 1 change'), then open the connection card and set Writes to Off: readOnly becomes 'Writes are off for this data source' but StagedBar.tsx:55 returns the committed line first, and with editing refused nothing ever resets commit.status, so the footer keeps 'Committed 1 change' and never shows 'Read-only · …'.
- **Tests:** ui/table/edits/commit.test.ts, staged.test.ts, TableEdits.test.tsx, TableEdits.fixes.test.tsx, ui/useCloseTab.test.tsx, ui/TabStrip.test.tsx; none seen for committed-then-read-only or a double confirm

### 03-5 · Data mode: the checkout's Data Sources list as each view reads it (sidebar, connection bar, tabs, Query Log, Output's Data tab)

**Medium** · derived · size M · split-decision, product-of-flags

- **Component:** `useDataSources consumers: ConnectionBar, NoTab, SqlTabBody, TableTabBody.useSource, QueryLogDrawer, DataOutput`
- **Where:** `apps/desktop/src/renderer/features/data/data/hooks.tsx:54`, `apps/desktop/src/renderer/features/data/data/hooks.tsx:80`, `apps/desktop/src/renderer/features/data/ui/ConnectionBar.tsx:104`, `apps/desktop/src/renderer/features/data/ui/DataMode.tsx:36`, `apps/desktop/src/renderer/features/data/ui/SqlTab.tsx:30`
- **Decided by:**
  - `sources.status` (useWatch(data.sources.watch) local state per consumer): loading|ready|failed
  - `active tab's source` (tab.sourceId / SQL tab's chosen source looked up in the list): no tab|listed|not listed
  - `useWatch `shown` ref + generation` (hooks.tsx (keeps the last snapshot across a re-subscribe)): fresh|stale snapshot kept
- **Intended states:** looking for sources, listed, listed but this tab's source is gone, couldn't load
- **Raw combinations:** 18
- **Unguarded:**
  - failed: only the sidebar says 'Couldn't load data sources'; ConnectionBar returns null (the bar disappears), the SQL tab's picker reads 'Choose a data source' with an empty menu and Run disabled, the Table tab treats its source as an unlisted Postgres one, NoTab drops 'New SQL tab', and a Query Log re-run opens with no source and no notice (null means 'not listed yet')
  - loading and failed are both folded to [] or null by five of the six consumers, so 'not read yet', 'failed' and 'this source is gone' render the same in the SQL tab and Output
  - failed after ready (the watch ends with an error): the last good list is discarded everywhere at once, though useWatch otherwise keeps the last snapshot across a refresh
  - the watch ends without an error before any snapshot: status stays 'loading' with nothing subscribed
- **Arrives asynchronously:** data.sources.watch snapshots and end(error)
- **Tests:** ui/sidebar.test.tsx, ui/connectionBar.test.tsx ('a tab on a source that isn't listed says so'), ui/daemonSources.test.tsx; no test seen that fails the sources watch with tabs open

### 03-8 · Data → Query Log drawer (under the grid)

**Medium** · derived · size S · product-of-flags

- **Component:** `QueryLogDrawer / FilterMenu`
- **Where:** `apps/desktop/src/renderer/features/data/ui/QueryLogDrawer.tsx:74`, `apps/desktop/src/renderer/features/data/ui/QueryLogDrawer.tsx:169`, `apps/desktop/src/renderer/features/data/ui/QueryLogDrawer.tsx:210`, `apps/desktop/src/renderer/features/data/ui/QueryLogDrawer.tsx:214`, `apps/desktop/src/renderer/features/data/ui/QueryLogDrawer.tsx:233`
- **Decided by:**
  - `filter` (useState in QueryLogDrawer (lives across tabs)): all|you|a session id in the scoped rows|a session id not in them
  - `scope` (scopeOf(active tab, sqlSource)): null|source|source+table
  - `log.status` (useQueryLog(at)): loading|ready|failed
  - `open` (useState): true|false
- **Intended states:** collapsed, reading, failed, no queries in scope, rows (all / you / one session)
- **Raw combinations:** 48
- **Unguarded:**
  - filter = a session id that has no rows in the current scope: FilterMenu's label falls back to 'All sessions' (line 169) while matches() still filters by the hidden id, so the drawer says 'All sessions' over 'No queries here yet' and the kicker counts 0
  - log.status=failed: the kicker still shows a count of 0 for the scope above the error line
- **Arrives asynchronously:** data.querylog.watch snapshots
- **Traced bug (not run):** On a Table tab, filter the drawer to one Agent Session, then switch to a tab whose table or source that session never queried: the drawer is not remounted, `filter` keeps the session id, the menu's options are rebuilt from the new scope's rows without it, so the trigger reads 'All sessions' while every row is filtered out ('No queries here yet').
- **Tests:** ui/QueryLogDrawer.test.tsx (scope, re-run, write opens without running, collapse); the session filter is not exercised

### 03-9 · Data → SQL tab (run bar, editor, results)

**Medium** · temporal · size M · split-decision, product-of-flags, sequence-in-flags

- **Component:** `SqlTabBody / RunBar / SqlEditor`
- **Where:** `apps/desktop/src/renderer/features/data/ui/SqlTab.tsx:31`, `apps/desktop/src/renderer/features/data/ui/SqlTab.tsx:33`, `apps/desktop/src/renderer/features/data/ui/SqlTab.tsx:50`, `apps/desktop/src/renderer/features/data/ui/sql/RunBar.tsx:139`, `apps/desktop/src/renderer/features/data/ui/sql/RunBar.tsx:145`
- **Decided by:**
  - `state.run.status` (sqlTabs store (SqlRun)): idle|running|done|cancelled|failed
  - `state.source vs the list` (store name looked up in useDataSources): empty|listed|not listed
  - `sources.status` (useDataSources(at)): loading|ready|failed
  - `catalog.status` (useCatalog): none|loading|failed|ready
  - `formatProblem` (useState in SqlTabBody (not per tab)): null|message
  - `state.notice` (sqlTabs store): null|message
  - `editor document / undo history` (one CodeMirror EditorView per SqlEditor mount): this tab's|carried from the previous SQL tab
- **Intended states:** no source chosen, ready to run, running, done, cancelled, failed, source gone (notice), format failed
- **Raw combinations:** 720
- **Unguarded:**
  - Run is gated twice from different values: RunBar disables the button when the chosen name is not in the listed sources (line 167), while runSqlTab only refuses an empty name (state.ts:182), so with sources loading or the source gone the button is disabled but ⌘↵ and a queued re-run still send the query
  - formatProblem non-null hides the schema status line but 'Reload schema' still shows; it is component state, so it follows the user to another SQL tab until that tab's text changes
  - Format awaits with the text it started from: typing during the await is overwritten by the formatted older text, and a tab switch during it writes tab A's text and shows A's problem under tab B
  - source chosen but not listed: the picker reads 'Choose a data source' while useCatalog still reads that name's schema and can show 'Couldn't read the schema: …' with Reload schema
  - SqlTabBody and SqlEditor are not keyed by tab: the EditorView, its undo history, selection and aria-label belong to whichever SQL tab mounted first
- **Arrives asynchronously:** data.query / data.query.stream answer; data.describe (schema tree and table details); formatSql(); data.sources.watch snapshots
- **Traced bug (not run):** Open two SQL tabs and switch straight from one to the other: tabBody() returns <SqlTabBody> with no key (tabKinds.tsx:15), so SqlEditor keeps one EditorView; the text effect (SqlEditor.tsx:125) replaces the document as an ordinary change, which lands in CodeMirror's history, so ⌘Z in tab B restores tab A's SQL and the update listener writes it into tab B's state via setSqlText.
- **Tests:** ui/SqlTab.test.tsx, sql/useCatalog.test.tsx, ui/useNewSqlTab.test.tsx, ui/QueryLogDrawer.test.tsx (queued re-run); no test seen with two SQL tabs or a format racing typing

### 03-11 · Data → sidebar → Add / Edit data source dialog

**Low** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `SourceFormDialog / Body`
- **Where:** `apps/desktop/src/renderer/features/data/ui/sidebar/SourceForm.tsx:422`, `apps/desktop/src/renderer/features/data/ui/sidebar/SourceForm.tsx:444`, `apps/desktop/src/renderer/features/data/ui/sidebar/SourceForm.tsx:462`, `apps/desktop/src/renderer/features/data/ui/sidebar/SourceForm.tsx:483`, `apps/desktop/src/renderer/features/data/model/sidebar.ts:52`
- **Decided by:**
  - `saving` (useState in Body): true|false
  - `error` (useState in Body (validation and Host errors share it)): null|message
  - `form` (formStore per Agent Session): null|add|edit
  - `which form the save belongs to` (implicit (the awaited call closes by session key only)): this form|an earlier one
- **Intended states:** editing, invalid (says why), saving, save failed, saved and closed
- **Raw combinations:** 16
- **Unguarded:**
  - saving + Cancel: Cancel stays enabled and closes the form, the save still lands on the Host, and its answer calls closeSourceForm(at) for whatever form is open by then
  - error set + the draft fixed: a validation message ('Enter the host') stays until the next submit, since only paste and submit clear it
  - saving + error from the previous attempt: both show until the new answer arrives
- **Arrives asynchronously:** data.source.save / data.source.saveFile answer
- **Traced bug (not run):** Click 'Add data source' on a slow Host, press Cancel while it saves, then open the form again: the first save's continuation (SourceForm.tsx:462) calls closeSourceForm(at), which is keyed by Agent Session only (sidebar.ts:57), and closes the newly opened form with what was typed in it.
- **Tests:** ui/sourceForm.test.tsx (post, paste, names, labels, the Host's no-such-source answer, per-session form); none cancels during a save

### 03-12 · Data → sidebar → Sources tree (reading each open source's schema)

**Low** · temporal · size M · sequence-in-flags

- **Component:** `useSchemaTrees`
- **Where:** `apps/desktop/src/renderer/features/data/ui/sidebar/useSchemaTrees.ts:36`, `apps/desktop/src/renderer/features/data/ui/sidebar/useSchemaTrees.ts:83`, `apps/desktop/src/renderer/features/data/ui/sidebar/useSchemaTrees.ts:90`, `apps/desktop/src/renderer/features/data/ui/sidebar/useSchemaTrees.ts:100`, `apps/desktop/src/renderer/features/data/ui/sidebar/useSchemaTrees.ts:114`
- **Decided by:**
  - `entry.load.status` (useState map per source target): loading|ready|failed
  - `entry.failures` (same map): 0..5
  - `reads.seq / reads.at` (useRef maps (latest read, generation read at)): current|stale
  - `reads.retries` (useRef map of timers): none|timer pending
  - `generation` (useSourcesGeneration(at)): same|bumped
- **Intended states:** not read, reading, ready, ready, re-reading (tree kept), failed, retry scheduled, failed, waiting for a refresh
- **Raw combinations:** 144
- **Unguarded:**
  - ready + a refresh's re-read fails: the kept tree is replaced by 'Couldn't read its schema', then alternates with 'Reading schema…' through four retries; 're-reading' and 'retrying' are not states, so the note cannot say which
  - failed with retries spent: nothing distinguishes it from failed with a retry pending, and no row offers a retry; it waits for a sources refresh
  - retry timer pending + the source is renamed or collapsed: the timer's closure reads the old name and still fires for a source no longer wanted
  - a source collapsed and reopened at the same generation is never read again, whatever its last load was
- **Arrives asynchronously:** data.describe (schema tree) answers; retry timers (2s, 4s, 8s, 16s); sources refresh generation
- **Tests:** ui/sidebar/useSchemaTrees.test.tsx, model/tree.test.ts

### 03-13 · Data → sidebar → Sources (the Polaris switch for Daemon Sources)

**Low** · derived · size S · split-decision, product-of-flags

- **Component:** `SourcesView / useDataSourcesView`
- **Where:** `apps/desktop/src/renderer/features/data/data/hooks.tsx:107`, `apps/desktop/src/renderer/features/data/model/daemon.ts:13`, `apps/desktop/src/renderer/features/data/model/daemon.ts:19`, `apps/desktop/src/renderer/features/data/ui/sidebar/SourcesView.tsx:208`, `apps/desktop/src/renderer/features/data/ui/sidebar/SourcesView.tsx:240`
- **Decided by:**
  - `listed.status` (useWatch(data.sources.watch)): loading|ready|failed
  - `switch shown` (daemonSwitchShown(listed, developer mode)): true|false
  - `on` (switchStore per Host): true|false
  - `shown sources` (shownSources(listed, shown, on)): empty|some
- **Intended states:** looking, failed, no sources found, sources, sources with the Polaris switch (off / on)
- **Raw combinations:** 24
- **Unguarded:**
  - switch shown + off + every listed source is a Daemon Source: SourcesView renders the Polaris switch above SourcesBody's 'No data sources found · Searched this checkout's .env files…', an empty state that names a search while the list holds sources the switch hides
  - the switch row is decided in SourcesView from view.polaris and the body in SourcesBody from the filtered list, so the empty state cannot tell 'nothing found' from 'all hidden by the switch'
  - the other consumers of useDataSources (connection bar, SQL picker, NoTab) see the same filtered list, so with the switch off a tab on a Daemon Source reads as 'NOT IN THIS CHECKOUT'
- **Arrives asynchronously:** data.sources.watch snapshots; the Host's Developer Mode
- **Tests:** ui/daemonSources.test.tsx, ui/sidebar.test.tsx

### 03-6 · Data → connection bar and its instrument card

**Low** · derived · size S · product-of-flags, split-decision

- **Component:** `ConnectionBar + cardStore`
- **Where:** `apps/desktop/src/renderer/features/data/ui/connection/cardStore.ts:5`, `apps/desktop/src/renderer/features/data/ui/ConnectionBar.tsx:26`, `apps/desktop/src/renderer/features/data/ui/ConnectionBar.tsx:94`, `apps/desktop/src/renderer/features/data/ui/ConnectionBar.tsx:106`, `apps/desktop/src/renderer/features/data/ui/ConnectionBar.tsx:117`
- **Decided by:**
  - `open` (cardStore (one global boolean; also set by the Table tab's 'Connection…')): true|false
  - `shown` (shownSource(sources, active, sqlSource)): null|gone|source
  - `sources.status` (useDataSources(at)): loading|ready|failed
  - `source.id` (the shown source, used as the card's key): same source|another source
- **Intended states:** no bar, gone bar, bar, card closed, bar, card open on this source
- **Raw combinations:** 36
- **Unguarded:**
  - open=true + shown becomes gone or null (the source leaves the list on the re-list that opening the card triggers, or the watch fails): the Popover is unmounted but the flag stays true, so the card reopens by itself when a listed source shows again
  - open=true + no active tab + the first listed source changes: the open card remounts on a different source (key=source.id) with Remove / Revoke now aimed at it
  - openConnectionCard() from the Table tab's read-only note while the bar renders GoneBar or nothing: the flag is set and nothing opens until later
- **Arrives asynchronously:** data.sources.watch snapshots (re-listed when the card opens)
- **Tests:** ui/connectionBar.test.tsx (open, label, Escape, gone source); none with the card open while the list changes

### 03-7 · Data → connection card (label, Writes, Revoke agent approval, Remove data source)

**Low** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `CardBody / useLabel / ManualActions / WritesChoice`
- **Where:** `apps/desktop/src/renderer/features/data/ui/connection/ConnectionCard.tsx:58`, `apps/desktop/src/renderer/features/data/ui/connection/ConnectionCard.tsx:70`, `apps/desktop/src/renderer/features/data/ui/connection/ConnectionCard.tsx:76`, `apps/desktop/src/renderer/features/data/ui/connection/ConnectionCard.tsx:112`, `apps/desktop/src/renderer/features/data/ui/connection/ConnectionCard.tsx:195`
- **Decided by:**
  - `draft` (useState in useLabel, replaced by an effect when the saved label moves): equals saved|differs
  - `dirty` (useRef in useLabel): true|false
  - `error (label)` (useState in useLabel): null|message
  - `label post in flight` (implicit (awaited promise, no flag)): none|one|several
  - `confirming` (useState in ManualActions): true|false
  - `error (remove) / accessError / writes error` (three separate useStates): null|message
- **Intended states:** label saved, label being typed, label saving, label save failed, remove: idle, remove: asking, remove: removing, remove: failed
- **Raw combinations:** 128
- **Unguarded:**
  - label error set + draft put back to the saved label: post() returns at the sameLabel check before setError(null), so 'Couldn't save the label · …' stays beside a label that is saved
  - two label posts in flight (two swatch clicks): whichever answer lands last sets or clears the error, whatever the current label is
  - a snapshot that moves the saved label resets draft and dirty but not the error
  - Remove / Revoke / Writes have no pending state: the buttons stay enabled during the call, a second click sends it again, and Cancel during a remove hides the confirm while the remove still lands
- **Arrives asynchronously:** data.source.label, data.source.access, data.source.remove answers; data.sources.watch snapshots carrying the saved label
- **Traced bug (not run):** Pick a label colour while the Host refuses the save (error line shows), then click the colour it had before: post() sees the draft equal to the saved label and returns at ConnectionCard.tsx:76 without clearing the error, so the card keeps 'Couldn't save the label · …' with nothing unsaved.
- **Tests:** ui/connectionBar.test.tsx (label posts, snapshot while typing, Remove confirm, denied revoke shows its reason); no failed-label or double-submit case seen

## Desktop App · constellation

### 02-3 · Constellation tab → a Task row's second line and its buttons (Retry, Open the log, Start, Approve, Accept…, Send back…)

**High** · derived · size S · split-decision, sibling-conditionals

- **Component:** `TaskView + RowActions`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/rows.tsx:243`, `apps/desktop/src/renderer/features/constellation/ui/rows.tsx:248`, `apps/desktop/src/renderer/features/constellation/ui/rows.tsx:260`, `apps/desktop/src/renderer/features/constellation/ui/rows.tsx:267`, `apps/desktop/src/renderer/features/constellation/ui/rows.tsx:325`
- **Decided by:**
  - `row.line` (rowLine() in model/task.ts; null for every row of a large Constellation (oneLine)): null|Line
  - `row.promoted` (projection.state === review && (Constellation paused || attention handed)): true|false
  - `row.blocks.length` (model/task.ts; [] when oneLine): 0|n
  - `row.setup?.failed` (currentSetup(facts.setup(task), attempt)): no setup|running|failed
  - `row.look.attention?.kind` (taskLook()): null|stalled|handed|other
  - `lead` (useActsAsLead()): true|false
  - `actions` (RowView prop (false in Mission Control's drill-in)): true|false
- **Intended states:** one-line row, line only, line + Retry/Open the log (setup failed), line + Start (stalled), line + Approve/Send back (handed), line + Accept…/Send back… (paused)
- **Raw combinations:** 288
- **Unguarded:**
  - TaskView decides whether the second line exists from line/promoted/blocks, RowActions decides which buttons from setup.failed/attention/promoted: with line=null, promoted=false, blocks=[] the action row is not rendered even when setup.failed or attention is stalled
  - the three button groups are independent siblings: setup.failed (a newer setup run than the latest Attempt) together with promoted (that Attempt still in review) renders Retry/Open the log and Accept…/Send back… side by side, each with its own pr-9
  - setup.failed for a Navigator: only 'Open the log' shows, whose handler opens the Logbook tab rather than a setup log
- **Arrives asynchronously:** worktree setup run status on worker Session summaries (any Host); liveness and worker phase facts
- **Traced bug (not run):** In a Constellation of 100 or more Tasks, model/rail.ts sets oneLine, so row.line is null and row.blocks is []; a Task whose worktree setup failed (or whose worker stalled) and is not promoted hits `row.line === null && !row.promoted && row.blocks.length === 0 ? null` (rows.tsx:325), so its Retry / Start button is never rendered. The row has no ⋯ menu before its first Attempt (rows.tsx:322) and SetupFocus offers no retry, so the tab has no Retry for it. (Not checked against DESIGN.md whether one-line rows are meant to drop these actions; promoted rows keep theirs.)
- **Tests:** model/setup.test.ts, model/startup.test.ts and model/model.test.ts cover the row model; none found for which buttons a row shows

### 02-4 · Claim card review form in a focused worker's Intent (Approve / Accept / Send back), and the row-level Approve

**High** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `ClaimCard + reviewMode + Approve/Accept/SendBack`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/claim.tsx:136`, `apps/desktop/src/renderer/features/constellation/ui/claim.tsx:175`, `apps/desktop/src/renderer/features/constellation/ui/claim.tsx:310`, `apps/desktop/src/renderer/features/constellation/ui/claim.tsx:322`, `apps/desktop/src/renderer/features/constellation/ui/claim.tsx:506`
- **Decided by:**
  - `ui.review` (LeadUi store: {attemptId, mode}): null|approve|accept|send-back (for this or another Attempt)
  - `attempt.state` (event fold): working|blocked|review|accepted|rejected|lost|failed
  - `handed` (attempt.handedUpAt != null): true|false
  - `attempt.approvedByUserAt` (ClaimApproved event): null|timestamp
  - `paused` (c.state === 'paused'): true|false
  - `seen.head vs claim.head` (useState in Accept): same|amended
  - `refused` (useState in Accept, set from the review command's result): null|RefusalCopy
  - `command in flight` (not held anywhere): idle|pending
- **Intended states:** reading (foot), approve first (handed up), send back by default (paused), form open: approve, form open: accept, accept: amended since opened, accept: refused, approved, waiting on the Lead, sending, closed after the Daemon took it
- **Raw combinations:** 1792
- **Unguarded:**
  - no pending state on Approve, Accept, Send back or the row's Approve: the button stays enabled while sendReview is in flight, so a second click sends the review again
  - handed up, Approve taken by the Daemon: onClose sets ui.review to null, and until the ClaimApproved event folds, reviewMode returns 'approve' again with an enabled 'Approve <task>' (the form the user just closed reopens unapproved)
  - paused (or handed and unapproved) + Cancel: onClose sets ui.review to null and reviewMode falls back to 'send-back' (or 'approve'), so Cancel leaves the same form open
  - handed + approved + paused: the default becomes the Send back form on a Claim the user already approved
  - Accept: amended and refused both true: the 'amended its claim' alert and the stale refusal for the old head show together until 'Review <sha>' is pressed
  - ui.review names an Attempt but focus moved to another Task or a handover (focus() and onHandover do not clear review; only the back paths do): the form reopens in its old mode when the user returns
  - Accept is keyed by attempt.id but Approve and SendBack are not, and all three keep form state in useState under a store-held mode
- **Arrives asynchronously:** constellation.review command result (sendReview); ClaimApproved / AttemptClaimed (amend) / AttemptAccepted / ConstellationStateChanged events from the graph's stream
- **Traced bug (confirmed by a second read, not run):** In a paused Constellation, focus a worker whose Claim is in review: the Send back form shows by default. Press Cancel: form.onClose → onReview(null) → ui.review = null → reviewMode() returns props.paused ? 'send-back' → the same form stays; the Cancel button does nothing (claim.tsx:259, 506-518).
- **Tests:** ui/claim.test.ts (reviewMode defaults, Approve sent, a refused Accept), ui/claim.form.testing.tsx + claim.form.smoke.testing.ts; none for Cancel, double submit or the gap between the command's ack and its event

### 02-1 · Lead's Output → Logbook tab (feed across Tasks, a Task's Logbook, note composer)

**Medium** · temporal · size M · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `LogbookTab + useLogbook`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/logbook/LogbookTab.tsx:68`, `apps/desktop/src/renderer/features/constellation/ui/logbook/LogbookTab.tsx:218`, `apps/desktop/src/renderer/features/constellation/ui/logbook/LogbookTab.tsx:251`, `apps/desktop/src/renderer/features/constellation/logbookFeed.ts:56`, `apps/desktop/src/renderer/features/constellation/logbookFeed.ts:66`
- **Decided by:**
  - `feed.kind` (useLogbook(hostKey, constellationId, taskId)): loading|ready|failed|unsupported|offline
  - `row` (selectedTask(ui.selected, rows) from the LeadUi store): null (feed)|TaskRow
  - `writes` (useAllowed(c.state): allowed.lead || allowed.message): true|false
  - `read.key === key` (useState in useLogbook, keyed by host, Constellation, Task and connection epoch): current|stale
  - `stream ended` (subscribe end(error) callback; not stored unless error !== null): open|ended clean|ended with error
  - `entries.length / timeline count` (feedOf(log) / timelineOf(log, taskId)): 0|n
- **Intended states:** offline, unsupported, loading, failed, feed empty, feed rows, task log empty, task log entries (+ composer when writes)
- **Raw combinations:** 360
- **Unguarded:**
  - feed offline/unsupported/failed/loading with a Task selected and writes=true: the notice ('The lead's host is offline…', 'Upgrade Polaris on this host to view the logbook.') renders above a live note composer and 'n note' key hint; the Composer and Hints never look at feed.kind
  - ready then end(error): the whole read log is replaced by 'Couldn't read the logbook.' and nothing resubscribes until the connection epoch changes; there is no 'failed with stale entries' or retry state
  - end(null) before any page: read stays {key:'', loading}, so 'Reading the logbook…' shows with no way out
  - end(null) after pages: feed stays 'ready' and looks live though the subscription is over
  - not ready with a Task selected: TaskHeader takes `current` from emptyLog and falls back to row.attemptNumber, so the attempt number can change when the feed lands
- **Arrives asynchronously:** constellation.logbook subscription pages and end; Host Connection State and epoch from the store; constellation.note / constellation.message command results
- **Traced bug (not run):** Select a Task on the rail, open the Logbook tab, then let the Lead's Host disconnect (or use a Daemon without the constellation.logbook capability): LogbookTab renders notice(feed) as the body and still renders <Composer> (line 251 only checks row and writes), so the offline/upgrade notice sits over an enabled 'Add a note to X's logbook' field.
- **Tests:** ui/logbook/focus.test.tsx, Feed.test.tsx, Composer.test.tsx, model/logbook.test.ts; none covers a notice with a Task selected or a stream that ends

### 02-2 · 'Message the lead' dialog (worker row menu in the sidebar, rail row menu, m key, Navigator's Message lead, Add a task)

**Medium** · derived · size S · split-decision, product-of-flags

- **Component:** `MessageLeadDialog + LeadUi.draft`
- **Where:** `apps/desktop/src/renderer/features/constellation/hooks.ts:391`, `apps/desktop/src/renderer/features/constellation/state.ts:53`, `apps/desktop/src/renderer/features/constellation/ui/ConstellationTab.tsx:571`, `apps/desktop/src/renderer/features/constellation/ui/logbook/LogbookTab.tsx:288`, `apps/desktop/src/renderer/features/constellation/ui/MessageLead.tsx:83`
- **Decided by:**
  - `ui.draft` (LeadUi zustand store, keyed by the Lead (set by useConstellationActions.messageLead, ConstellationTab, LogbookTab, slots MessageLeadAction)): null|MessageDraft
  - `Output tab on` (session/output/front machine (pickTab), outside LeadUi): constellation|logbook|other tab|Output closed
  - `viewer.role` (ViewerContext): lead|navigator
  - `allowed.message` (allowedFor(role, c.state)): true|false
- **Intended states:** no draft, draft open in a dialog, draft dropped because the Navigator may no longer message
- **Raw combinations:** 32
- **Unguarded:**
  - draft set, viewer is the Lead, Output on Logbook (or Changes, Data, Traces, or closed): no MessageLeadDialog is mounted (ConstellationTab mounts it always, LogbookTab only when navigating), so nothing shows; the draft stays in the store and the dialog pops open whenever the Constellation tab is next shown
  - the draft is keyed by the Lead, so a Lead's own draft and its Navigator's draft are the same slot: the Navigator view's `stale` effect (allowed=false) clears a draft the Lead's view set
  - Body is keyed by draft.title only: two drafts with the same title and different authority or text reuse the first one's typed text if the dialog did not close in between
- **Arrives asynchronously:** constellation.message command result (the dialog closes before it resolves)
- **Traced bug (not run):** With the Lead's Output on its Logbook tab, right-click a worker row in the sidebar → 'Message the lead about this' → either item: WorkerMenu calls showOutput (opens Output, does not pick a tab) and messageLead (sets ui.draft, selects the Lead). SessionOutput mounts only the picked pane, and LogbookTab renders the dialog only for a Navigator, so no dialog appears; it opens later on switching to the Constellation tab.
- **Tests:** ui/navigatorOutput.test.tsx (Navigator's note, draft dropped when the Constellation ends, m key); none for the sidebar path or a draft set while another tab shows

### 02-5 · Lead's Intent column while focused on a worker, a failed setup, or a handover

**Medium** · derived · size M · sibling-conditionals, product-of-flags, split-decision

- **Component:** `LeadIntent + WorkerFocus / WorkerFocusOn / HandoverFocus / FocusMissing`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/slots.tsx:77`, `apps/desktop/src/renderer/features/constellation/ui/slots.tsx:87`, `apps/desktop/src/renderer/features/constellation/ui/focus.tsx:195`, `apps/desktop/src/renderer/features/constellation/ui/focus.tsx:206`, `apps/desktop/src/renderer/features/constellation/ui/focus.tsx:271`
- **Decided by:**
  - `ui.focus` (LeadUi store (rail click, keys, sidebar focusTask/openHandover, openTask)): null|task(taskId)|handover(revision)
  - `task` (c.tasks.find(taskId) in the Constellation currently shown): found|undefined
  - `attempt` (c.attempts.findLast(taskId)): null|AttemptData
  - `setup` (currentSetup(facts.setup(taskId), attempt)): null|running|failed
  - `workerHost` (hostKeyOf(hosts, attempt.hostId)): null|hostKey
  - `handover` (record.handovers.find(revision)): null|Handover
  - `shown Constellation` (ui.shown pick / default (the focus carries no Constellation id)): the focus's own|another one this Lead leads
- **Intended states:** the Lead's own conversation, worker session, setup running or failed, no worker yet, handover summary
- **Raw combinations:** 288
- **Unguarded:**
  - one FocusMissing line, 'No worker has started this task yet · back to the lead', stands for four different states reached by separate early returns: the Task is not in the shown graph; the Task has no Attempt; the Attempt exists but its Host is not among this Client's Hosts (workerHost null, after all of WorkerFocusOn's hooks ran); and a handover revision that is not in record.handovers
  - focus is a bare taskId or revision: when the Lead leads two Constellations and a focus is set from outside the tab (sidebar focusTask / openHandover) for the one not shown, WorkerFocus looks the id up in the shown graph and lands in FocusMissing, or on a same-named Task of the other graph
  - viewConstellation keeps the existing focus for the first Constellation it sees (viewing === null), so a focus set before the tab mounted is applied to whichever graph shows first
  - setup !== null wins over an existing Attempt: with a newer failed setup the focus shows the setup Session and a composer that messages the Lead, while the row's ⋯ menu and Claim still act on the older Attempt
- **Arrives asynchronously:** graph stream (Tasks, Attempts, handovers); Host list and Connection State; worktree setup runs on Session summaries
- **Tests:** ui/selector.test.tsx (focus stays with the Constellation it was set on); none found for FocusMissing's cases

### 02-6 · Constellation tab: empty state, completion card, filters and the rail's selection

**Medium** · derived · size M · sibling-conditionals, product-of-flags, split-decision

- **Component:** `ConstellationTab + Header/Filters`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/ConstellationTab.tsx:336`, `apps/desktop/src/renderer/features/constellation/ui/ConstellationTab.tsx:471`, `apps/desktop/src/renderer/features/constellation/ui/ConstellationTab.tsx:481`, `apps/desktop/src/renderer/features/constellation/ui/ConstellationTab.tsx:501`, `apps/desktop/src/renderer/features/constellation/ui/ConstellationTab.tsx:511`
- **Decided by:**
  - `c.tasks.length` (record): 0|1..99|>=100 (rail.large)
  - `record.proposals.length` (record): 0|n
  - `c.state` (record): running|paused|completed|archived|… (done = completed|archived)
  - `ui.filter / ui.query` (LeadUi store): all|needs-you|review|working|done × ''|text
  - `rows.length` (buildRail(record, facts, options)): 0|n
  - `ui.selected` (LeadUi store (also what the Logbook tab follows)): null|row key (visible or not)
  - `ui.focus` (LeadUi store): null|task|handover
  - `ui.menu` (LeadUi store): null|row key
  - `allowed` (useAllowed(c.state)): lead|navigator may message|navigator read-only
- **Intended states:** no tasks yet, rail, large rail with filters, filtered rail, completed: card + rail
- **Raw combinations:** 2160
- **Unguarded:**
  - large Constellation with a filter or query that matches nothing: rows is [] (buildRail drops the note row, handovers, loose proposals and every unmatched group while filtering), so the rail is a blank scroll area; there is no 'nothing matches' branch
  - tasks=0, proposals=0, state completed/archived: the Empty branch wins, so a finished Constellation reads 'No tasks yet · Tasks appear here as the lead maps them' with an 'Add a task' button, and the CompletionCard (rendered only inside the rail branch) never shows
  - tasks=0, proposals>0: the body lists the proposals but Header's own `empty` (tasks only) hides the progress strip and Stats: two predicates for one empty state
  - ui.selected and ui.focus both mark a row: `selected = row.key === ui.selected || row.key === focusedKey` gives two rows aria-current='true' and the same fill once ↑↓ moves off the focused row
  - ui.selected, ui.focus or ui.menu naming a row that the filter, a fold or virtualization removed: the selection is invisible, the Logbook tab still follows it, and a stored open menu reopens when its row remounts
- **Arrives asynchronously:** graph stream (Tasks, proposals, state); facts (liveness, setups)
- **Traced bug (not run):** In a Constellation of 100 or more Tasks, type a query that matches no Task into 'Filter tasks': model/rail.ts buildRail returns rows=[] (groupRows returns [] for a group with no shown node; note, handovers and proposals are omitted while filtering), and ConstellationTab renders the empty virtual list with no message.
- **Tests:** ui/selector.test.tsx, ui/navigatorOutput.test.tsx, model/model.test.ts, model/tree.test.ts; none found for a filter with no matches or an empty completed Constellation

### 02-7 · Constellation tab → a Loop's header row: Raise cap / Check again / End loop and its in-place confirm

**Medium** · derived · size S · product-of-flags, sibling-conditionals

- **Component:** `LoopRowView`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/loop.tsx:299`, `apps/desktop/src/renderer/features/constellation/ui/loop.tsx:303`, `apps/desktop/src/renderer/features/constellation/ui/loop.tsx:351`, `apps/desktop/src/renderer/features/constellation/ui/loop.tsx:358`, `apps/desktop/src/renderer/features/constellation/ui/loop.tsx:370`
- **Decided by:**
  - `confirming` (useState in LoopRowView (lost when the virtualized row unmounts)): true|false
  - `view.status / view.actions` (loopView(loop) from the event fold): running|exited|capped|unchecked|ended
  - `view.earlier` (ui.rounds stepper in the LeadUi store): true|false
  - `lead` (useActsAsLead()): true|false
  - `actions` (prop (false in Mission Control's drill-in)): true|false
  - `view.note / view.aside` (loopView): null|text
- **Intended states:** running (reading + aside), stopped with actions, confirming End loop, earlier Round (span note + Back to round N), exited/ended
- **Raw combinations:** 160
- **Unguarded:**
  - confirming=true after the Loop left its stop (the Lead raised the cap or rechecked, so status is running, or it exited or ended): view.actions is [] but the 'End <title>? …' line and its danger 'End loop' button still show, and pressing it sends End for a Loop that is running again or already over
  - confirming=true and the user steps to an earlier Round (the stepper stays enabled): the confirm line replaces the earlier Round's span note and its 'Back to round N' button, and End loop is offered while looking at an earlier Round, where actions are meant to be none
  - confirming=true and the viewer stops acting as Lead, or actions=false: the buttons hide but the confirm stays
  - confirming is row-local under a virtualizer: scrolling the Loop out of the overscan silently cancels the confirm
- **Arrives asynchronously:** Loop events on the graph stream (LoopRoundStarted, LoopCapRaised, LoopExited, LoopEnded); constellation.loop command result
- **Tests:** model/loop/loop.test.ts covers loopView; none found for the confirm

### 02-8 · Lead chat → questions for you, pinned above the composer (also Mission Control's Task preview)

**Medium** · temporal · size S · sequence-in-flags

- **Component:** `Question + AnswerField`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/questions.tsx:28`, `apps/desktop/src/renderer/features/constellation/ui/questions.tsx:31`, `apps/desktop/src/renderer/features/constellation/ui/questions.tsx:62`, `apps/desktop/src/renderer/features/constellation/ui/questions.tsx:83`, `apps/desktop/src/renderer/features/constellation/ui/questions.tsx:98`
- **Decided by:**
  - `answering` (useState in Question): true|false
  - `sending` (useState in AnswerField): true|false
  - `text` (useState in AnswerField): ''|text
  - `question still open` (leadQuestions(record.constellation) from the event fold): open|gone
- **Intended states:** asked, answering, sending, sent, waiting for the event, answered (card gone), refused (field and text kept)
- **Raw combinations:** 16
- **Unguarded:**
  - sent and taken by the Daemon but the answer's event not folded yet: onDone closes the field, the card stays with its 'Answer' button, and a second answer can be written and sent to the same question
  - sending=true + Escape or Cancel: onDone unmounts the field mid-send; if the answer is then refused the text is gone, although a refusal is meant to keep the field and its text
  - sending=true and the card unmounts because the event arrived first: the promise still calls setSending/onDone on an unmounted field
- **Arrives asynchronously:** constellation.answer command result; OperatorMessageSent / question-answered events on the graph stream
- **Tests:** ui/questions.test.tsx (which questions show, the answer sent, a refused answer keeps the field); none for cancel during a send or the ack-before-event gap

### 02-9 · Constellation header → Stats popover, and the completion card

**Medium** · temporal · size S · sequence-in-flags

- **Component:** `StatsPopover / CompletionCard + useConstellationStats`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/stats.tsx:32`, `apps/desktop/src/renderer/features/constellation/ui/stats.tsx:81`, `apps/desktop/src/renderer/features/constellation/ui/stats.tsx:83`, `apps/desktop/src/renderer/features/constellation/ui/stats.tsx:113`, `apps/desktop/src/renderer/features/constellation/ui/stats.tsx:140`
- **Decided by:**
  - `state.kind` (useConstellationStats(hostKey, id, c.revision, open)): loading|ready|error
  - `open` (ui.stats in the LeadUi store): true|false
  - `c.revision` (record; bumped by every graph event): number
  - `asked` (useState in StatsPopover): cost|tokens
  - `panel.priced` (statsPanel(view)): true|false
- **Intended states:** closed, loading, ready, error, refreshing (ready with an older revision's view)
- **Raw combinations:** 24
- **Unguarded:**
  - open and ready, then c.revision changes: the hook resets to loading, so the wells, the measure control and the 'As of' footer are replaced by 'Reading the constellation's history…' on every event of a running Constellation; 'refreshing' is not a state, and the Lead chart's hovered column is lost with the unmount
  - error after a ready view: the last good view is dropped for 'Couldn't read stats' with no retry until the revision changes or the popover reopens
  - closed: the state keeps the last result, so reopening at the same revision asks again and shows loading even though the Daemon caches per revision
- **Arrives asynchronously:** constellation.stats request per graph revision; graph events that bump c.revision
- **Traced bug (not run):** Open Stats on a running Constellation: each folded event sets constellation.revision (model/fold.ts applyEvent), useConstellationStats' effect runs setState({kind:'loading'}) for the new revision, and stats.tsx:113 swaps both wells for the Waiting line until the request returns, so the popover blanks on every event.
- **Tests:** model/stats.test.ts, ui/stats.fit.testing.tsx + stats.fit.smoke.testing.ts; none for a revision change while open

### 02-10 · Sidebar Lead row → Space preview of a Constellation, and its 'Open constellation' button

**Low** · derived · size S · split-decision, product-of-flags

- **Component:** `useSpacePeek + ConstellationPeek / GlanceCard`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/peek.tsx:56`, `apps/desktop/src/renderer/features/constellation/ui/peek.tsx:61`, `apps/desktop/src/renderer/features/constellation/ui/peek.tsx:210`, `apps/desktop/src/renderer/features/constellation/ui/peek.tsx:291`, `apps/desktop/src/renderer/features/constellation/ui/peek.tsx:300`
- **Decided by:**
  - `open` (useState in useSpacePeek): true|false
  - `hovered` (useState in useSpacePeek (the window key listener exists only while true)): true|false
  - `glance` (useGlance(hostKey, leadSessionId) in GlanceCard): null|glance
  - `Lead's Output tab` (session/output/front machine (pickTab)): constellation|logbook|other
  - `ui.focus` (LeadUi store): null|task|handover
- **Intended states:** closed, open with the glance, opened in the tab: Lead selected, Constellation tab on, no focus
- **Raw combinations:** 48
- **Unguarded:**
  - 'Open constellation' with the Lead's Output on Logbook or another tab: the handler patches LeadUi with `tab: 'constellation'`, a field LeadUi does not have and nothing reads (the tab lives in the front machine, reached by showLeadTab), so the Lead is selected and its focus cleared but the Output stays on the other tab
  - open=true and glance=null (the row's parent decides open, GlanceCard decides from the store whether there is anything): the Popover is open with no content and Space toggles a state the user cannot see
  - open=true, hovered=false, row not focused: the window listener is gone, so Space no longer closes the preview it opened
- **Arrives asynchronously:** graph stream behind useGlance
- **Traced bug (not run):** Put a Lead's Output on its Logbook tab, select another session, hover the Lead's row, press Space, click 'Open constellation': peek.tsx:304 writes {tab:'constellation', focus:null} into LeadUi; state.ts defines no `tab` and a grep finds no reader, and showLeadTab is not called, so the Logbook tab shows instead of the Constellation.
- **Tests:** none found

### 02-11 · Worker's Intent → the 'Brief from <lead>' card on its first Turn

**Low** · derived · size S · product-of-flags

- **Component:** `BriefCard via useWorkerChrome.promptCard`
- **Where:** `apps/desktop/src/renderer/features/constellation/ui/focus.tsx:139`, `apps/desktop/src/renderer/features/constellation/ui/focus.tsx:146`, `apps/desktop/src/renderer/features/constellation/ui/cards.tsx:75`, `apps/desktop/src/renderer/features/constellation/ui/cards.tsx:79`
- **Decided by:**
  - `folded` (the session transcript's per-Turn fold state, passed to promptCard): true|false
  - `attempt.claim` (event fold): null|Claim
  - `turnId === briefTurn` (useBriefTurn (first Turn on or after attempt.startedAt)): true|false
- **Intended states:** open brief, folded brief (click opens), no card on other Turns
- **Raw combinations:** 8
- **Unguarded:**
  - folded=false with a Claim present: `folded || attempt.claim != null` forces the folded one-line button; its onToggle flips the Turn's fold state, which the card ignores, so the brief cannot be opened again once the worker has claimed
  - a new Attempt in the same worker Session (sent back to the same session): briefTurn moves to a later Turn, and the earlier Attempt's brief Turn loses its card
- **Arrives asynchronously:** AttemptClaimed on the graph stream; the worker Session's Turns
- **Traced bug (not run):** Focus a worker whose Attempt has a Claim (in review or accepted) and click the folded 'Brief from …' card: focus.tsx:146 passes folded={folded || attempt.claim != null}, so BriefCard returns its folded button whatever onToggle did; the chevron suggests it opens and it never does.
- **Tests:** none found

## Desktop App · vulnerabilities

### 15-7 · Vulnerabilities mode: the whole workbench (sidebar, header, list, detail) while the feed loads, fails or the Host is away

**High** · derived · size M · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `Workbench + VulnerabilitiesPanel (useVulnerabilityBook, useReveal)`
- **Where:** `apps/desktop/src/renderer/features/vulnerabilities/data/hooks.tsx:43`, `apps/desktop/src/renderer/features/vulnerabilities/data/hooks.tsx:44`, `apps/desktop/src/renderer/features/vulnerabilities/data/hooks.tsx:62`, `apps/desktop/src/renderer/features/vulnerabilities/ui/VulnerabilitiesMode.tsx:254`, `apps/desktop/src/renderer/features/vulnerabilities/ui/VulnerabilitiesMode.tsx:261`
- **Decided by:**
  - `loaded.status` (useVulnerabilityBook(at) useState): loading|ready|failed
  - `away` (useRef in useVulnerabilityBook, updated in an effect from host.state): true|false
  - `book empty` (computed three times: Workbench:290, PanelHeader:219, Sidebar `recorded`): empty|recorded
  - `view.tab` (useVulnerabilitiesView store): vulnerabilities|sweeps
  - `view.missing` (store, set by useReveal): null|VulnerabilityId
  - `open` (view.open resolved against the book, else list[0]): undefined|Vulnerability
- **Intended states:** no workspace, link problem, loading, Host away, unavailable (old Daemon), failed, nothing recorded, list + detail, list + missing record, no match
- **Raw combinations:** 96
- **Unguarded:**
  - loading + Host not connected: the panel is an empty div (line 285-286) with the status bar under it; no reading, reconnecting or offline state (Traces has all three in SetupState)
  - loading + watch ended cleanly or with an error while away: nothing sets state again until the epoch moves, so the blank panel is indefinite
  - ready then failed while connected: the whole workbench (sidebar, list, open record) is replaced by the 'unavailable' notice and the book is dropped; nothing retries until the next epoch
  - failed with no error.fix: the fact always says 'Update the daemon in Settings → Hosts…' whatever the error was
  - view.missing === null and open undefined (filters match nothing): neither sibling at lines 153/161 renders, the right pane is blank
  - away is a ref synced in an effect: an end(error) that arrives after the Host dropped but before that effect ran is treated as a real failure
- **Arrives asynchronously:** vulnerabilities.watch items and end; Connection State and epoch; deep-link intent (focus)
- **Traced bug (not run):** Select a Workspace whose Host is offline or reconnecting and open Vulnerabilities: Workbench mounts with state LOADING (hooks.tsx:44); a watch that ends while away sets nothing (hooks.tsx:62) and no item arrives, so book is null and VulnerabilitiesMode.tsx:285-286 renders an empty panel with only the status bar, for as long as the Host is away.
- **Tests:** features/vulnerabilities/ui/VulnerabilitiesMode.test.tsx, VulnerabilitiesLinks.test.tsx (vulnerability-missing), VulnerabilitiesScale.test.tsx, model/feed.test.ts; nothing references vulnerabilities-unavailable or the loading/away panel, and useVulnerabilityBook has no test of its own

### 15-8 · Vulnerabilities → record detail: Dismiss menu, 'Dismiss as …' on an agent's proposal, Reopen, and the refusal line

**High** · temporal · size M · sequence-in-flags, product-of-flags, split-decision

- **Component:** `Detail + DismissMenu + ProposalCard + useChanges`
- **Where:** `apps/desktop/src/renderer/features/vulnerabilities/ui/VulnerabilitiesMode.tsx:138`, `apps/desktop/src/renderer/features/vulnerabilities/ui/detail/useChanges.ts:29`, `apps/desktop/src/renderer/features/vulnerabilities/ui/detail/useChanges.ts:43`, `apps/desktop/src/renderer/features/vulnerabilities/ui/detail/Detail.tsx:111`, `apps/desktop/src/renderer/features/vulnerabilities/ui/detail/Detail.tsx:133`
- **Decided by:**
  - `busy` (DismissMenu useState): true|false
  - `error (menu)` (DismissMenu useState): null|string
  - `changes.error` (useChanges(at) useState in VulnerabilitiesPanel, shared by every record's Detail): null|string
  - `menuOpen` (Detail useState (also opened by ProposalCard's 'Another reason')): true|false
  - `v.status` (feed): open|fixed|dismissed
  - `v.proposedDismissal` (feed): null|proposal
- **Intended states:** idle, choosing a reason, dismissing, dismiss refused, dismissed, reopening, reopen refused
- **Raw combinations:** 96
- **Unguarded:**
  - changes.error from record A + Detail of record B: the refusal alert at Detail.tsx:133 follows the user to every other record, because the error lives above the keyed Detail
  - a refused dismiss shows twice: the menu's own error (Dismiss.tsx:170) and changes.error under the actions
  - ProposalCard 'Dismiss as …' and Reopen have no pending state: a second click sends a second command with a fresh command id while the first is in flight; the loser's refusal lands in changes.error on a record that did change
  - ProposalCard accept in flight + DismissMenu submit: two dismissals with different reasons race; the last result wins the error line
  - busy=true + menu closed with Cancel: the result still lands, sets the menu's error while closed, and reason, note and error persist into the next open
  - dismiss result arriving after the feed already moved the record to dismissed (or after the user selected another record): setError runs against whatever is shown now
- **Arrives asynchronously:** api.dismiss result; api.reopen result; vulnerabilities feed changing v.status / proposedDismissal
- **Traced bug (confirmed by a second read, not run):** Dismiss a record so the Daemon refuses it (changes.error set at useChanges.ts:43), then click another row: `changes` is created once in VulnerabilitiesPanel (VulnerabilitiesMode.tsx:138) and passed to the new Detail, which renders the previous record's refusal as its own alert (Detail.tsx:133) until some later dismiss or reopen succeeds.
- **Tests:** features/vulnerabilities/ui/VulnerabilitiesMode.test.tsx (vulnerability-dismiss-confirm); nothing references vulnerability-reopen; none for a refusal followed by a selection change or for double submits

### 15-9 · Vulnerabilities → 'Start a sweep' form (header popover and the no-sweeps card)

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `StartSweepForm`
- **Where:** `apps/desktop/src/renderer/features/vulnerabilities/ui/StartSweep.tsx:88`, `apps/desktop/src/renderer/features/vulnerabilities/ui/StartSweep.tsx:110`, `apps/desktop/src/renderer/features/vulnerabilities/ui/StartSweep.tsx:111`, `apps/desktop/src/renderer/features/vulnerabilities/ui/StartSweep.tsx:124`, `apps/desktop/src/renderer/features/vulnerabilities/ui/StartSweep.tsx:180`
- **Decided by:**
  - `busy` (useState): true|false
  - `started` (useState<Started>): null|started|failed
  - `runner` (sweepRunner(choices, sweeps, picked, …) over host model and availability): null|runner
  - `loading` (useAvailability(hostKey)): true|false
  - `mounted` (PopoverContent unmounts on close; the form is keyed by scope): mounted|unmounted
- **Intended states:** no Harness (New session), ready, starting, started, failed
- **Raw combinations:** 24
- **Unguarded:**
  - busy=true with started from the previous attempt: 'A new agent session is sweeping…' or 'didn't start' stays up during the next attempt
  - started=started and busy=false: the primary button is live again with the same scope, so each further click starts another sweep session
  - start in flight + popover closed and reopened (or scope changed by 'Sweep what's unchecked', which rekeys the form): busy is lost, the button is enabled, and the first attempt's outcome is never shown
  - runner null while availability is loading: the button reads 'New session' and navigates away from Vulnerabilities; the loading state and the no-Harness state share the null
- **Arrives asynchronously:** StartSession dispatch result; Harness availability; host model sessions (runner choices)
- **Tests:** features/vulnerabilities/model/start.test.ts (runner choice only); no test references start-sweep-button or StartSweepForm

## Desktop App · traces

### 15-2 · Traces → sidebar → Profiles: 'Profile ‹service› for 5 s' and 'Restart ‹service› with profiling'

**High** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `AttachButton (+ RestartButton, which hosts it)`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/profiles/AttachButton.tsx:17`, `apps/desktop/src/renderer/features/traces/ui/profiles/AttachButton.tsx:18`, `apps/desktop/src/renderer/features/traces/ui/profiles/AttachButton.tsx:22`, `apps/desktop/src/renderer/features/traces/ui/profiles/AttachButton.tsx:42`, `apps/desktop/src/renderer/features/traces/ui/profiles/RestartButton.tsx:66`
- **Decided by:**
  - `pending` (AttachButton useState): true|false
  - `error` (AttachButton useState): null|string
  - `state.kind` (useRestart() store (model/profile/restarts.ts, keyed by service:pid)): idle|pending|refused
  - `connected` (useConnectionOf(hostKey); gates Restart only): true|false
  - `mounted / target pid` (ProfileList is unmounted when the sidebar shows Traces; AttachButton has no key on pid): mounted|unmounted, same pid|other pid
- **Intended states:** idle, recording (5 s), attach refused, restarting, restart refused
- **Raw combinations:** 48
- **Unguarded:**
  - attach in flight + component unmounted and remounted (sidebar Traces ↔ Profiles): pending resets to false, button enabled again while the first capture still runs; a second attach can be sent, and the first one's failure message is dropped
  - attach pending + restart pending for the same pid: the two flows do not know about each other, so a 5 s capture can be requested on a process that is being stopped, and vice versa
  - connected=false: Restart is disabled but 'Profile … for 5 s' stays enabled (the header comment says it waits for Connected)
  - target changes pid/service while pending or with an error (another trace opened): 'Recording…' or the old refusal shows under the new service's name
  - attach refused + restart refused: two alerts for one target
- **Arrives asynchronously:** api.attach result (after ~5 s); api.restart result; Connection State
- **Traced bug (not run):** Click 'Profile ‹service› for 5 s', switch the sidebar's segmented control to Traces and back within 5 s: Sidebar.tsx:178-188 renders ProfileList in a ternary, so AttachButton unmounts and its useState pending (AttachButton.tsx:17) is lost; the button reads 'Profile ‹service› for 5 s' and is enabled while the capture is in flight. The restart flow avoids exactly this by living in model/profile/restarts.ts.
- **Tests:** features/traces/ui/profile/Profiles.test.tsx (Recording… disabled, then re-enabled); features/traces/ui/profiles/RestartButton.test.tsx for restart; none for remount or the attach+restart combination

### 14-16 · Traces mode (⌘5) main panel: setup vs trace vs Profile, trace bar, span panel

**Medium** · derived · size L · split-decision, css-hidden, product-of-flags

- **Component:** `Workbench (TracesMode.tsx) with useSetup, useProfilePlace; TraceMain (Open, NoTrace); TraceBar`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/TracesMode.tsx:37`, `apps/desktop/src/renderer/features/traces/ui/TracesMode.tsx:97`, `apps/desktop/src/renderer/features/traces/ui/TracesMode.tsx:100`, `apps/desktop/src/renderer/features/traces/ui/TracesMode.tsx:102`, `apps/desktop/src/renderer/features/traces/ui/TracesMode.tsx:111`
- **Decided by:**
  - `setup` (setupState(probe watch {limit:1}, Host Connection State)): null|loading|reconnecting|offline|needsAttention|failed|unavailable|userExported|empty
  - `profile place` (useProfilePlace (profile, maximized, published open trace)): null|main|docked
  - `main view` (mainView store): waterfall|table|map
  - `selection.traceId` (selection store): null|id
  - `selection.spanId` (selection store): null|id
  - `open trace` (useTrace in TraceMain, republished to a store by an effect for TraceBar and SpanPanel): loading|ready|failed
  - `NoTrace watch` (a third, unfiltered useTraces): loading|ready|failed
  - `sidebar watch` (useTraces(at, filter) in Sidebar): loading|ready|failed
- **Intended states:** setup state, no trace open, trace loading, trace open (waterfall/table + span panel), trace open (service map + service panel), Profile in main, Profile docked under the trace
- **Raw combinations:** 648
- **Unguarded:**
  - the probe watch fails (setup 'failed') while the sidebar's own watch is ready: the main area shows the failure, the sidebar lists traces, and clicking one changes the selection with nothing shown
  - Profile in main: the trace region is hidden by class, not unmounted, so TraceBar still registers traces.addToSession (⌘L adds the hidden trace unless focus is inside the Profile) and view.requests, and WorkingStrip's Follow keeps selecting traces
  - main view 'map' with spanId set: SpanPanel isn't rendered but the selection stays, so 'Add to agent session' adds a span reference the user can't see selected
  - setup non-null with a Profile that isn't 'main': only place='main' is rendered in that branch; and with setup null both ProfilePanels are always mounted and each decides from its own place prop whether to draw
  - NoTrace picks 'No traces yet' vs 'No trace open' from its own watch: while that loads or fails it says 'Choose a trace in the sidebar' even when the sidebar says there are none; under the self scope it uses the checkout's copy
  - TraceBar and SpanPanel learn of the open trace through a store written by TraceMain's effect: for the render before the effect, and whenever TraceMain is loading a new version, they read 'no trace' or the previous one
- **Arrives asynchronously:** three traces.watch subscriptions (probe, sidebar, NoTrace/WorkingStrip); traces.get; requests getSend; Host Connection State; profiles watch
- **Tests:** apps/desktop/src/renderer/features/traces/ui/TracesMode.test.tsx, TraceBar.test.tsx, polaris.test.tsx (not read)

### 14-17 · Traces → sidebar list (Traces | Profiles)

**Medium** · temporal · size M · sequence-in-flags, product-of-flags, css-hidden

- **Component:** `TracesSidebar / Body with useTraces, useLoadedWith, publishListed; useSidebarProfiles`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/Sidebar.tsx:65`, `apps/desktop/src/renderer/features/traces/ui/Sidebar.tsx:86`, `apps/desktop/src/renderer/features/traces/ui/Sidebar.tsx:88`, `apps/desktop/src/renderer/features/traces/ui/Sidebar.tsx:93`, `apps/desktop/src/renderer/features/traces/ui/Sidebar.tsx:105`
- **Decided by:**
  - `answer.status` (useTraces(at, filter)): loading|ready|failed
  - `last.current` (useRef holding the last non-loading answer, never keyed): none|same scope and session|another scope's
  - `at.scope` (Polaris switch): checkout|self
  - `connected` (useApp host status): false|true
  - `view` (useState): traces|profiles
  - `profiles` (useProfiles snapshot × useProfilesUnavailable): loading|ready|failed × null|reason
- **Intended states:** first load, rows, no traces, no match for the filter, failed, re-reading (keeps rows), Host away (dimmed rows), profiles unavailable
- **Raw combinations:** 144
- **Unguarded:**
  - scope switched with the Polaris switch: the key changes, `answer` is loading, and `last` still holds the other scope's ready list, which is drawn and published under the new scope's key; a click selects a trace id the new scope doesn't hold
  - first load is `return null`: blank, with no sign it is reading
  - ready then failed while connected: the error line replaces the rows, though the same hook keeps the last snapshot when the failure comes while the Host is away
  - profiles unavailable: useProfiles passes a null key, so the snapshot stays 'loading' forever; ProfileList gets `snapshot` and `unavailable` as two props and must test them in the right order
  - FilterWell is kept mounted with `hidden` so its filter outlives the Profiles view; the filter state lives in two places (the well's text and the parent's TraceFilter)
- **Arrives asynchronously:** traces.watch per filter and scope; profiles watch; Host connection epoch
- **Traced bug (not run):** Reachable in code: in Traces, with the Polaris switch shown, toggle it. Workbench passes a new `at` (scope 'self') to the same TracesSidebar/Body instance; useLoadedWith sets LOADING for the new key, but Body's `last` ref (Sidebar.tsx:88-91) still holds the checkout's ready snapshot, so the checkout's traces render as self-traces and publishListed writes them under the self key until the new watch answers. If that watch ends in error while the Host is away (hooks.tsx:141 swallows it) the stale list stays. Not run in the app.
- **Tests:** apps/desktop/src/renderer/features/traces/data/hooks.test.tsx, profiles.test.tsx, ui/TracesMode.test.tsx, ui/polaris.test.tsx (not read)

### 15-1 · Traces → sidebar → Profiles tab (list, quiet lines and the 'needs a trace' hint)

**Medium** · derived · size M · sibling-conditionals, split-decision, product-of-flags

- **Component:** `ProfileList + RestartButton (useTargetTrace)`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/profiles/ProfileList.tsx:134`, `apps/desktop/src/renderer/features/traces/ui/profiles/ProfileList.tsx:139`, `apps/desktop/src/renderer/features/traces/ui/profiles/ProfileList.tsx:143`, `apps/desktop/src/renderer/features/traces/ui/profiles/ProfileList.tsx:144`, `apps/desktop/src/renderer/features/traces/ui/profiles/ProfileList.tsx:145`
- **Decided by:**
  - `unavailable` (prop from Sidebar (useProfilesUnavailable)): null|reason string
  - `snapshot.status` (prop: useProfiles() Loaded<ProfilesSnapshot>): loading|ready|failed
  - `snapshot.value.profiles.length` (prop): 0|>0
  - `open profile` (useProfileSelection(at).profile store): null|Profile
  - `target` (RestartButton: restartTarget(useTargetTrace()) over useOpenTrace, useTraces(limit 1) and useTrace): null|{service,pid} (null also while either read is loading or failed)
  - `recorded` (boolean prop ProfileList passes to RestartButton (listed || open)): true|false
- **Intended states:** unavailable, loading, failed, no profiles, no target (hint), no profiles, target (buttons), recordings, recordings + buttons
- **Raw combinations:** 48
- **Unguarded:**
  - target null because the newest trace is still being read (useTraces/useTrace loading) and nothing recorded: RestartButton shows 'Restart with profiling needs a trace from the running service' as if settled, then swaps to the Profile/Restart buttons when the read lands; loading and no-target are the same null
  - snapshot loading, no open profile, no target: recorded is false only because the list has not arrived, so the hint shows and the list region is blank (no loading branch)
  - snapshot failed and target null: the hint and the failure line both show; snapshot failed with a target: Restart/Profile buttons above an error line
  - snapshot ready and empty, target null: 'needs a trace' and 'No profiles yet' are two separate siblings that both show
  - target read failed (useTrace failed): indistinguishable from no trace; hint claims no trace exists
- **Arrives asynchronously:** profiles watch (useProfiles); newest trace list (useTraces limit 1); trace detail (useTrace)
- **Traced bug (not run):** Open the Profiles tab with no trace open and no recordings: useTargetTrace returns null while useTraces(NEWEST) then useTrace(newestId) are loading (RestartButton.tsx:22-31), restartTarget(null) is null, recorded is false, so RestartButton.tsx:49-54 renders 'Restart with profiling needs a trace from the running service' until both reads land, then replaces it with the buttons.
- **Tests:** features/traces/ui/profiles/RestartButton.test.tsx (profiles-no-target), features/traces/ui/profile/Profiles.test.tsx; no test for the loading or failed combinations

### 15-3 · Traces → open Profile panel body: recording / reading / failed / flame chart

**Medium** · derived · size S · product-of-flags, split-decision

- **Component:** `ProfilePanel Shown + Waiting (+ ProfileHeader recordedOf)`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/profile/ProfilePanel.tsx:98`, `apps/desktop/src/renderer/features/traces/ui/profile/ProfilePanel.tsx:101`, `apps/desktop/src/renderer/features/traces/ui/profile/ProfilePanel.tsx:103`, `apps/desktop/src/renderer/features/traces/ui/profile/ProfilePanel.tsx:108`, `apps/desktop/src/renderer/features/traces/ui/profile/ProfilePanel.tsx:122`
- **Decided by:**
  - `profile.status` (useProfileSelection(at).profile (sidebar's summary copy)): recording|completed|failed
  - `loaded.status` (useProfile(at, profile) Loaded<ProfileDetail>): loading|ready|failed
  - `Host connected` (useConnectionOf inside useProfile (a failed read while away sets nothing)): true|false
- **Intended states:** recording, reading, failed, chart
- **Raw combinations:** 18
- **Unguarded:**
  - profile.status failed + loaded loading: header says 'recording failed' while the body shows the 'Reading the profile…' skeleton
  - profile.status failed + loaded ready: header says 'recording failed' above a full flame chart, hot functions and 'Add to agent session'
  - loaded loading + Host away (data/profiles.tsx:77-78 ignores a failed read while away): the reading skeleton stays with no Host-away state until the next epoch
  - Waiting's last return (ProfilePanel.tsx:108) is an unnamed 'none' branch: any status pair the three ifs miss renders an empty body under the header
- **Arrives asynchronously:** api.get(profile) result; profile summary refreshed from the profiles watch (recording → completed/failed); Connection State
- **Tests:** features/traces/ui/profile/Profiles.test.tsx, features/traces/data/profiles.test.tsx; no test names profile-reading, profile-failed or profile-recording

### 15-5 · Traces → Setup (no traces yet): fixed-exporter card and 'Ask an agent to make this change'

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `FixedExporterCard (+ useSetupPlace's `fixed`)`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/setup/FixedExporterCard.tsx:62`, `apps/desktop/src/renderer/features/traces/ui/setup/FixedExporterCard.tsx:63`, `apps/desktop/src/renderer/features/traces/ui/setup/FixedExporterCard.tsx:65`, `apps/desktop/src/renderer/features/traces/ui/setup/FixedExporterCard.tsx:84`, `apps/desktop/src/renderer/features/traces/ui/setup/FixedExporterCard.tsx:96`
- **Decided by:**
  - `busy` (FixedExporterCard useState): true|false
  - `asked` (FixedExporterCard useState<Asked|null>): null|steered|sent|started|refused|waiting
  - `session / placement` (useSetupPlace (null until the session's feed arrives)): null|ready
  - `progress.kind` (sibling SetUpWithAgent's own useState in the same Empty view): idle|installing|starting|started|failed
  - `settings.status / putOff` (useWorkspaceTracesSettings + dismissedFixedCards store, collapsed into `fixed: []`): loading|ready|failed × put off or not
- **Intended states:** idle, asking, steered, sent, started, refused, waiting for the session
- **Raw combinations:** 360
- **Unguarded:**
  - busy=true with asked from the previous attempt: the old line ('Sent to this agent session as its next turn.') stays up while a second ask is in flight
  - asked=waiting after the session has left its starting state: 'still starting. Ask again once it's ready' stays with nothing clearing it
  - asked is not keyed to the session: if the shown session changes under the mounted card, 'Sent to this agent session…' and 'Open agent session' describe another session
  - askAgent rejecting (no try/finally around FixedExporterCard.tsx:67-71): busy stays true and the button is disabled for good
  - SetUpWithAgent installing/starting + this card busy: both start an agent session in the same checkout at once; neither disables the other
  - `fixed` is [] for three reasons (settings loading, settings failed or unavailable, put off): Empty shows the generic 'exporter with its URL fixed in code' section while detection is still loading, then swaps it for this card
- **Arrives asynchronously:** askAgent (Steer / SendTurn / StartSession dispatch); session feed (session, Session State); Workspace traces settings read
- **Tests:** features/traces/ui/setup/TracesSetup.test.tsx (as its next turn; still starting); features/traces/model/agentSetup.test.ts; none for repeat asks or both actions together

### 14-18 · Traces → span panel → Logs → older pages

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `useOlderLogs`
- **Where:** `apps/desktop/src/renderer/features/traces/data/hooks.tsx:185`, `apps/desktop/src/renderer/features/traces/data/hooks.tsx:192`, `apps/desktop/src/renderer/features/traces/data/hooks.tsx:204`, `apps/desktop/src/renderer/features/traces/data/hooks.tsx:217`
- **Decided by:**
  - `state.key` (useState): this span|another span
  - `logs` (useState): empty|pages
  - `reading` (useState boolean): false|true
  - `error` (useState): null|IpcError
  - `requests in flight` (promises, not counted): 0|1|2+
- **Intended states:** no older pages, reading a page, pages shown, read failed
- **Raw combinations:** 24
- **Unguarded:**
  - two `more` calls in flight (nothing in the hook refuses a second): the first answer sets reading false while the second is still out, and both asked for the same `before`
  - one of them fails and the other succeeds: error is set beside newly appended logs, or cleared by neither, depending on arrival order
- **Arrives asynchronously:** traces.span with `before`
- **Tests:** apps/desktop/src/renderer/features/traces/data/hooks.test.tsx, ui/SpanPanel.test.tsx (not read)

### 14-19 · Traces → Working strip → Follow

**Low** · temporal · size S · sequence-in-flags

- **Component:** `WorkingStrip / Strip`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/WorkingStrip.tsx:57`, `apps/desktop/src/renderer/features/traces/ui/WorkingStrip.tsx:77`, `apps/desktop/src/renderer/features/traces/ui/WorkingStrip.tsx:87`, `apps/desktop/src/renderer/features/traces/ui/WorkingStrip.tsx:90`, `apps/desktop/src/renderer/features/traces/ui/WorkingStrip.tsx:132`
- **Decided by:**
  - `follow` (follow store, per Agent Session): false|true
  - `opened` (useRef in Strip): null|trace id
  - `newest` (derived from an unfiltered useTraces): null|trace id
  - `running` (useApp session state): null|Turn n
  - `snapshot.status` (useTraces): loading|ready|failed
- **Intended states:** not working (no strip), working, Follow off, working, following (newest opened once)
- **Raw combinations:** 24
- **Unguarded:**
  - Follow on and the Strip remounts (the session leaves Working and starts again, or the Polaris scope is toggled away and back): `opened` is lost, so the newest trace is opened again over the one the user chose
  - Follow on with the snapshot loading or failed: `traces` is null, the strip shows no count and Follow does nothing, with no sign
  - Follow on while the strip is hidden under a main Profile: it keeps calling selectTrace (see 14-16)
- **Arrives asynchronously:** traces.watch; Agent Session state
- **Tests:** apps/desktop/src/renderer/features/traces/ui/WorkingStrip.test.tsx (not read)

### 14-20 · Orchestrate → Output → Traces tab for the Turn shown

**Low** · derived · size M · product-of-flags, split-decision

- **Component:** `useTurnTraces / useTracesTab / TracesOutput (FailureCard)`
- **Where:** `apps/desktop/src/renderer/features/traces/output/useTurnTraces.ts:60`, `apps/desktop/src/renderer/features/traces/output/useTurnTraces.ts:70`, `apps/desktop/src/renderer/features/traces/output/useTurnTraces.ts:88`, `apps/desktop/src/renderer/features/traces/output/useTurnTraces.ts:92`, `apps/desktop/src/renderer/features/traces/output/tab.tsx:30`
- **Decided by:**
  - `supported` (Host capability): false|true
  - `turns` (prop): empty|ids
  - `seen` (useState keyed by watchKey): null|another key|this key
  - `snapshots.size vs wanted` (count of watches that answered): none|some|all
  - `tab.visible / tab.props` (useTracesTab): false|true × null|props
  - `FailureCard detail` (useTrace): loading|ready|failed
- **Intended states:** unsupported, no Turn, waiting for every watch, no traces (tab hidden), traces (tab shown)
- **Raw combinations:** 24
- **Unguarded:**
  - one of the N+1 watches never answers or ends in error (the watch has no `end` handler): size stays below `wanted`, the result is null and the tab is hidden although the other watches already hold this Turn's traces; a failed read looks the same as no traces
  - after a reconnect (new epoch) the watches reopen but `seen` keeps the old snapshots under the same key: the tab shows pre-reconnect data until each watch answers again
  - tab.visible and tab.props are two values for one fact, consumed by two components (the tab button and the body in SessionOutput)
  - FailureCard: detail loading and detail failed render the same card without its failure text
- **Arrives asynchronously:** traces.watch per Turn plus one for the newest; traces.get per failure card; Host connection epoch
- **Tests:** apps/desktop/src/renderer/features/traces/output/tab.test.tsx, model.test.ts (not read)

### 14-21 · Settings → Traces (one Workspace's settings) and Traces setup

**Low** · temporal · size S · sequence-in-flags

- **Component:** `useWorkspaceTracesSettings`
- **Where:** `apps/desktop/src/renderer/features/traces/settings/hooks.tsx:63`, `apps/desktop/src/renderer/features/traces/settings/hooks.tsx:87`, `apps/desktop/src/renderer/features/traces/settings/hooks.tsx:93`, `apps/desktop/src/renderer/features/traces/settings/hooks.tsx:96`, `apps/desktop/src/renderer/features/traces/settings/hooks.tsx:104`
- **Decided by:**
  - `settings` (useState Loaded<WorkspaceTracesSettings>): loading|ready|failed
  - `saves in flight` (promises with `before` captured per call, not held in state): 0|1|2+
- **Intended states:** loading, ready, saving (optimistic), refused (own fields rolled back), failed to read
- **Raw combinations:** 9
- **Unguarded:**
  - save A then save B before A answers: A's accepted reply replaces the whole value with the Host's answer (which lacks B), so B's control flips back until B answers
  - two saves in the same render share one `settings` closure: the second optimistic write is `{...before, ...patchB}` and drops A's field
  - the card is passed disabled={false}, so nothing shows that a save is pending
- **Arrives asynchronously:** traces settings get; traces settings set replies
- **Tests:** apps/desktop/src/renderer/features/traces/settings/hooks.test.tsx, settings/ui/TracesPage.test.tsx (not read)

### 15-12 · Traces → flame chart pan and waterfall minimap drag

**Low** · temporal · size S · sequence-in-flags

- **Component:** `FlameChart and waterfall Minimap (`drag` refs)`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/profile/FlameChart.tsx:239`, `apps/desktop/src/renderer/features/traces/ui/profile/FlameChart.tsx:265`, `apps/desktop/src/renderer/features/traces/ui/profile/FlameChart.tsx:270`, `apps/desktop/src/renderer/features/traces/ui/profile/FlameChart.tsx:282`, `apps/desktop/src/renderer/features/traces/ui/profile/FlameChart.tsx:305`
- **Decided by:**
  - `drag.current` (useRef, set on pointerdown and cleared only on pointerup): null|pan|from|to|new (FlameChart: null|{x,start,moved})
  - `pointer actually down` (the browser; pointercancel / lost capture is not handled): down|up
- **Intended states:** idle, pressed (may become a click), dragging
- **Raw combinations:** 4
- **Unguarded:**
  - drag set + pointer no longer down (pointercancel or lost pointer capture; neither component has onPointerCancel, unlike profile/Minimap.tsx:248): later pointer moves keep panning or resizing with no button held until the next full click
  - FlameChart: pointerdown with any button starts a drag (no button check, unlike profile/Minimap.tsx:190), so a right-click that never gets its pointerup leaves the chart in the same stuck state
- **Tests:** features/traces/ui/profile/FlameChart.test.tsx; none for the waterfall minimap's drag

### 15-4 · Traces → open Profile: main area vs docked, Maximize/Dock toggle and 'Back to trace'

**Low** · derived · size M · split-decision, sequence-in-flags

- **Component:** `ProfilePanel (useProfilePlace) + ProfileHeader (sharedOf, SizeToggle, refocusSize)`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/profile/ProfilePanel.tsx:228`, `apps/desktop/src/renderer/features/traces/ui/profile/ProfilePanel.tsx:231`, `apps/desktop/src/renderer/features/traces/ui/profile/ProfilePanel.tsx:177`, `apps/desktop/src/renderer/features/traces/ui/profile/ProfileHeader.tsx:119`, `apps/desktop/src/renderer/features/traces/ui/profile/ProfileHeader.tsx:149`
- **Decided by:**
  - `traceId` (TracesSlotProps): null|id
  - `trace` (useOpenTrace(at, traceId) (null while loading)): null|TraceDetail
  - `overlap(profile, trace)` (computed in placement.ts sharesTime, again in ProfileHeader sharedOf, again in ProfileBody mark): shares|does not
  - `maximized` (useProfileSelection store; reset only by selectProfile): true|false
  - `refocusSize` (module-level let in ProfileHeader, set on click and read by the next SizeToggle mount): true|false
  - `place slot` (prop: TracesMode mounts ProfilePanel once per place): undefined|main|docked
- **Intended states:** closed, main (no trace), main (trace open, no overlap) with Back to trace, docked under the trace, maximized over the trace
- **Raw combinations:** 32
- **Unguarded:**
  - traceId set but trace still loading: placement says docked (placement.ts:41) while the header computes shares=false from the same null trace, so the docked header has no Maximize toggle and its facts omit the range until the trace lands
  - maximized=true carried into another trace: it is only cleared by selectProfile, so a Profile maximized over trace A stays over a later-opened overlapping trace B (waterfall hidden) and over a non-overlapping one, where the toggle that would undo it is not rendered (shares=false)
  - main + trace open + no overlap: 'Back to trace' and Close call the same selectProfile(at, null); two controls, one transition
  - refocusSize set by a click whose remount renders no SizeToggle (trace changed between click and mount): the flag stays true and the next SizeToggle to mount anywhere takes focus
- **Arrives asynchronously:** open trace detail loading; profile summary refresh
- **Tests:** features/traces/ui/profile/Profiles.test.tsx, features/traces/ui/TracesMode.test.tsx

### 15-6 · Traces → waterfall toolbar → Services chip popover and row dimming

**Low** · temporal · size S · sequence-in-flags

- **Component:** `ServicesChip (useHoverOpen) + useTraceView.hovered`
- **Where:** `apps/desktop/src/renderer/features/traces/ui/waterfall/ServicesChip.tsx:28`, `apps/desktop/src/renderer/features/traces/ui/waterfall/ServicesChip.tsx:48`, `apps/desktop/src/renderer/features/traces/ui/waterfall/ServicesChip.tsx:59`, `apps/desktop/src/renderer/features/traces/ui/waterfall/ServicesChip.tsx:73`, `apps/desktop/src/renderer/features/traces/ui/waterfall/ServicesChip.tsx:115`
- **Decided by:**
  - `open` (useHoverOpen useState (set by hover, click, Radix dismiss and a timer)): true|false
  - `timer` (useRef close timer (150 ms)): null|pending
  - `hovered` (useTraceView state in the parent, set from onPointerEnter/onFocus of a service): null|service name
  - `only` (focus.service in useTraceView): null|service name
- **Intended states:** closed, open by hover, open by click or keyboard (sticky), open with a service highlighted
- **Raw combinations:** 16
- **Unguarded:**
  - opened by click, pointer leaves the chip: leave() arms the timer regardless of how it was opened, so a click-opened popover closes 150 ms later unless the pointer reaches the content
  - hovered set by keyboard focus on a service, then the timer closes the popover: the timer calls setOpen(false) directly (line 48), bypassing onOpenChange's onHover(null), so open=false with hovered still set and every other service's bars stay at 25% opacity
  - click on the chip while hover already opened it: setOpen(!open) closes what the user meant to pin
- **Arrives asynchronously:** 150 ms close timer; pointer enter/leave order between chip and popover
- **Tests:** none found for the chip's open/close; features/traces/ui/waterfall/rowCues.test.tsx and SpanRow.test.tsx cover rows

## Desktop App · machines

### 07-1 · Settings → Hosts → host page: Restart daemon (Daemon card, header pill, Vitals)

**High** · temporal · size M · sequence-in-flags, split-decision

- **Component:** `useRestart / HostPage`
- **Where:** `apps/desktop/src/renderer/features/machines/restart/useRestart.ts:38`, `apps/desktop/src/renderer/features/machines/restart/useRestart.ts:67`, `apps/desktop/src/renderer/features/machines/restart/useRestart.ts:89`, `apps/desktop/src/renderer/features/machines/page/HostPage.tsx:33`, `apps/desktop/src/renderer/features/machines/page/HostPage.tsx:143`
- **Decided by:**
  - `restart.state.step` (useState<RestartState> in useRestart, moved by begin/confirm/cancel/run callbacks and a timeout effect): idle|confirm|restarting|back|failed
  - `restartPreview in flight` (call('machines.restartPreview') promise in begin(); not held in state): no|yes
  - `machine.status.state === 'connected'` (MachineView prop (factsOf.connected, facts.unavailable, connectionLine)): connected|not
  - `result.reinstall` (RestartDaemonResult failed): true|false
  - `removing` (useState in HostPage): true|false
- **Intended states:** idle, previewing (unnamed), confirm, restarting, back (note for an hour), failed
- **Raw combinations:** 80
- **Unguarded:**
  - idle + preview in flight: 'Restart daemon…' stays enabled (DaemonCard disables only on confirm|restarting) and begin() has no guard, so a second click or the header menu's Restart starts a second preview; with nothing to interrupt both call run() and machines.restartDaemon is sent twice; whichever answer lands last overwrites the state (e.g. Back replaced by Idle plus a 'wasn't restarted' toast)
  - restarting + header menu Restart (HostPage.tsx:143 gates only on facts.unavailable, which is null for the local Host): begin() runs again during a restart and a late preview answer can set step 'confirm' over 'restarting'
  - confirm + cancel() or Esc after the user already confirmed elsewhere is fine, but cancel() during 'restarting' (FailedPanel's Reinstall calls restart.cancel) just sets idle while the first restartDaemon promise is still pending and will later set back/failed
  - failed + connected: pill() returns 'Needs attention' with Retry now before looking at the connection, while Vitals show LIVE figures and the Daemon card shows only the FailedPanel
  - failed + result.reinstall false: FailedPanel has no dismiss; the card's Restart button and its settings rows are both hidden in 'failed'
  - removing true + step confirm: RemoveConfirm replaces the header while the restart ConfirmPanel (an alertdialog) is also open; Esc closes them one at a time
- **Arrives asynchronously:** machines.restartPreview answer; machines.restartDaemon answer; Host Connection State changes during the restart; the one-hour Back-note timer
- **Traced bug (not run):** After a restart answers 'failed' with reinstall false, the page keeps step 'failed' until the user leaves it: FailedPanel (panels.tsx:158-184) offers only Copy command, DaemonCard hides the Restart button and every settings row in that step, and state.ts:29 pins the pill to 'Needs attention · Retry now' even once the Host reads connected. Only the header menu's Restart or leaving the page clears it.
- **Tests:** machines/restart/model.test.ts (copy and needsConfirm), machines/page/HostPage.test.tsx and machines/page/state.test.ts (pill words); none found that drive useRestart's transitions or a double begin

### 06-14 · Settings → Hosts: Add a host

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `AddMachine / HostsSettingsPage`
- **Where:** `apps/desktop/src/renderer/features/machines/AddMachine.tsx:122`, `apps/desktop/src/renderer/features/machines/AddMachine.tsx:128`, `apps/desktop/src/renderer/features/machines/AddMachine.tsx:131`, `apps/desktop/src/renderer/features/machines/AddMachine.tsx:143`, `apps/desktop/src/renderer/features/machines/AddMachine.tsx:185`
- **Decided by:**
  - `aliases` (useState): null|[]|list
  - `picked` (useState): null|ssh|wsl
  - `busy` (useState): true|false
  - `wsl section` (useWslDistros + wslSection()): hidden|loading|empty|distros
  - `adder` (HostsSettingsPage useState): true|false
  - `opened` (HostsSettingsPage useState): null|hostKey
- **Intended states:** reading ~/.ssh/config, no hosts to add, choosing, adding, added (host page opens), cancelled
- **Raw combinations:** 288
- **Unguarded:**
  - busy and Cancel: Cancel is never disabled; the form closes, machines.add still completes, and onAdded then sets opened, jumping to the new Host's page after the user cancelled
  - busy and another pick or edit: the lists and fields stay live while the request carries the earlier values
  - machines.sshAliases refused: call() returns null, stored as [], so the card says 'No other hosts in ~/.ssh/config' (a failure shown as empty) beside the toast
  - picked names a row that is no longer offered (taken changed, or 'Look again' dropped the distro): Add host stays enabled
  - opened set before the machines feed carries the new Host: the list shows with the adder closed, then the page jumps
- **Arrives asynchronously:** machines.sshAliases; machines.wslDistros; machines.add (probes the Host); machines feed
- **Traced bug (not run):** Click Add host, then Cancel while the add is in flight: onCancel hides the form, the pending call resolves and runs onAdded(added.key), which sets opened and navigates to the Host that was just cancelled (AddMachine.tsx:143-156, 233; HostsSettingsPage.tsx:84-88).
- **Tests:** machines/wsl.test.ts (section model only); none for AddMachine

### 06-16 · Settings → Hosts → a Host's page: Polaris Relay row

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `RelayRouteRow / useRelayRoute`
- **Where:** `apps/desktop/src/renderer/features/machines/RelayRoute.tsx:29`, `apps/desktop/src/renderer/features/machines/RelayRoute.tsx:61`, `apps/desktop/src/renderer/features/machines/RelayRoute.tsx:131`, `apps/desktop/src/renderer/features/machines/RelayRoute.tsx:135`, `apps/desktop/src/renderer/features/machines/RelayRoute.tsx:150`
- **Decided by:**
  - `route` (useState): null|off|on, connecting|on, connected
  - `own` (useState): true|false
  - `draft` (useState): ''|url
  - `busy` (useState, shared by change() and choose()): true|false
  - `linked` (useState): 0|n
- **Intended states:** checking, off (Polaris Cloud), off (own relay, no URL), off (own relay, URL), turning on/off, connecting, connected
- **Raw combinations:** 32
- **Unguarded:**
  - relayRoute.status refused: route stays null, so the row reads 'Checking…' with a disabled switch for good; there is no failed state or retry (linked may still be set from the other request)
  - on and not connected: read again every 2 s without limit; 'Connecting…' has no timeout or failed state
  - own/draft are derived from the route once at load and not again from what enable, disable or the poll return, so they can disagree with route.url
  - choose(false) sets own=false optimistically and rolls back on refusal; the switch's disabled rule reads own and draft in the meantime
- **Arrives asynchronously:** relayRoute.status; devices.list; 2 s poll while connecting; relayRoute.enable/disable/setUrl
- **Traced bug (not run):** When relayRoute.status does not answer ok (the Host's page is reachable while it is not connected), the effect sets nothing (RelayRoute.tsx:166-170) and the row stays on 'Checking…' with the switch disabled.
- **Tests:** machines/RelayRoute.test.tsx (on, off, own relay, connecting then connected); none for a refused status

### 07-2 · Settings → Hosts → host page → Remote access card: Remote agents route

**Medium** · temporal · size M · product-of-flags, sequence-in-flags

- **Component:** `useRemoteAgents / useRouteView / RemoteAgentsRow`
- **Where:** `apps/desktop/src/renderer/features/machines/remoteAgents/index.tsx:26`, `apps/desktop/src/renderer/features/machines/remoteAgents/index.tsx:58`, `apps/desktop/src/renderer/features/machines/remoteAgents/index.tsx:78`, `apps/desktop/src/renderer/features/machines/remoteAgents/index.tsx:86`, `apps/desktop/src/renderer/features/machines/remoteAgents/index.tsx:105`
- **Decided by:**
  - `online` (prop from machine.status.state): true|false
  - `view` (useState seeded from module Map lastSeen; set by status reads, a 2 s poll and every mutation's answer): null|off|on-connecting|on-connected
  - `turningOn` (useState): true|false
  - `failure` (useState, cleared only by the next turnOn): null|message
  - `busy` (useState around disable/setGrant/revoke): true|false
  - `userAccess` (useUserAccess(hostKey) store): true|false
  - `route account` (usePolarisAccounts()): none|signing-in|signed-in
- **Intended states:** checking, offline (with last view), no-access, signed-out, signing-in, turning-on, off, on-connecting, on-connected, error
- **Raw combinations:** 768
- **Unguarded:**
  - online + view null + remoteAgents.status not ok: read() drops the failure, so phaseOf stays 'checking' ('Checking…', switch disabled, Grant rows hidden) with no failed state and no retry until online flips
  - view null + userAccess false: phaseOf tests view === null before !userAccess, so 'Off · needs user access' is reachable only once some status read succeeded or lastSeen holds a view
  - failure set + account later signed out or user access lost: 'error' outranks 'no-access' and 'signed-out', so the row keeps 'Couldn't turn on' and the old message; it never clears on its own
  - poll read in flight + disable/setGrant/revoke answer: both call keep() with no ordering, so a status answer sent before the mutation can land after it and put the switch back to on (or the old Grant) until the next poll
  - failure set + view turns on (another Client enabled it): 'on' wins, and failure resurfaces as 'error' if the route is later turned off
  - offline with last view 'on': line says 'On · host offline' but the Agents list is hidden (view only taken from phase 'on') while the Grant rows show disabled
- **Arrives asynchronously:** remoteAgents.status on mount and every 2 s while connecting; remoteAgents.enable/disable/setGrant/revoke answers; accounts feed; user access store; Host Connection State
- **Tests:** machines/remoteAgents/RemoteAgentsRow.test.tsx renders phases; phaseOf lives in remoteAgents/model.ts (no model test found there); none found for useRemoteAgents' ordering

### 06-15 · Settings → Hosts: a Host's attention card (approve install, sign-in over ssh)

**Low** · temporal · size S · sequence-in-flags, split-decision

- **Component:** `Attention / Approval`
- **Where:** `apps/desktop/src/renderer/features/machines/Attention.tsx:69`, `apps/desktop/src/renderer/features/machines/Attention.tsx:84`, `apps/desktop/src/renderer/features/machines/Attention.tsx:88`, `apps/desktop/src/renderer/features/machines/Attention.tsx:250`, `apps/desktop/src/renderer/features/machines/Attention.tsx:256`
- **Decided by:**
  - `attentionCard(machine).reason` (machines feed): null|approval|checking|installing|task-conflict|other reasons
  - `machine.install.offer` (machines feed): null|offer
  - `ssh` (useState): true|false
  - `localUp` (useApp local Host state): true|false
  - `asking` (TaskConflictCard useState): true|false
- **Intended states:** nothing needed, reason with actions, approval offered, approving, installing, ssh terminal open, take-over confirmation
- **Raw combinations:** 96
- **Unguarded:**
  - approve sent and the offer still in the feed: there is no pending state, so the button and the window-level ⌘↵ (no repeat guard, one listener per mounted Approval, registered even when facts is null) send machines.approve again
  - ssh=true and the reason clears (onExit retries, the Host connects, attentionCard returns null): the terminal unmounts with the card before Close
  - ssh=true and machine.alias === null, or localUp turning false: the flag stays set with nothing rendered, or the terminal stays on a local Host that is no longer connected
- **Arrives asynchronously:** machines feed (install flow, reason); machines.approve; local Host Connection State
- **Tests:** machines/TaskConflict.test.tsx, machines/model.test.ts

### 06-17 · Settings → Hosts → a Host's page: Tailscale row and 'Run tab completion on'

**Low** · derived · size S · product-of-flags, sequence-in-flags

- **Component:** `RemoteAccessRow / useRemoteAccess, PredictionPlacement`
- **Where:** `apps/desktop/src/renderer/features/machines/RemoteAccess.tsx:37`, `apps/desktop/src/renderer/features/machines/RemoteAccess.tsx:50`, `apps/desktop/src/renderer/features/machines/RemoteAccess.tsx:60`, `apps/desktop/src/renderer/features/machines/RemoteAccess.tsx:68`, `apps/desktop/src/renderer/features/machines/RemoteAccess.tsx:74`
- **Decided by:**
  - `status` (useRemoteAccess useState): null|RemoteAccessStatus
  - `status.state` (Daemon): on|off|unavailable
  - `status.reason` (Daemon): null|10 reasons
  - `busy` (useState): true|false
  - `preferences` (PredictionPlacement useState): null|PredictionPreferences
  - `saving` (useState): true|false
- **Intended states:** checking, off, on, unavailable with a reason, switching, placement loaded, saving placement
- **Raw combinations:** 68
- **Unguarded:**
  - remoteAccess.status refused: status stays null, 'Checking…' and a disabled switch for good
  - prediction.settings.get refused: preferences stays null, so the select shows 'Auto' as if it were the value, disabled for good, on a row documented as editable while the Host is Offline
  - state=on with a reason: five separate derivations (stateLine 'ON · FOR EXTENSIONS', flow 'off', switch checked, lines = the reason, quiet=false) must agree by hand
  - state=unavailable with reason=null falls to the generic 'Tailscale didn't answer as expected'; state=off with a reason disables the switch through switchable()
- **Arrives asynchronously:** remoteAccess.status/enable/disable; prediction.settings.get/set
- **Tests:** machines/RemoteAccess.test.tsx; none found for PredictionPlacement

### 06-18 · Settings → Hosts → a Host's page: Name and Remote command fields

**Low** · temporal · size S · sequence-in-flags

- **Component:** `TextSetting (RemoteSettings)`
- **Where:** `apps/desktop/src/renderer/features/machines/HostDetails.tsx:42`, `apps/desktop/src/renderer/features/machines/HostDetails.tsx:44`, `apps/desktop/src/renderer/features/machines/HostDetails.tsx:55`, `apps/desktop/src/renderer/features/machines/HostDetails.tsx:57`
- **Decided by:**
  - `draft` (useState, seeded once from value): text
  - `value` (machine prop from the machines feed): text
  - `save in flight` (not held anywhere): true|false
- **Intended states:** clean, editing, saving, saved, save refused
- **Raw combinations:** 8
- **Unguarded:**
  - Enter then blur before the feed echoes the new value: save() compares draft with the old prop both times, so machines.update is sent twice
  - save refused: the field keeps the unsaved text while the Host keeps its old value, with nothing but a toast; the next blur sends it again
  - value changed elsewhere (the header's Rename…) while mounted: draft is stale and the next blur writes it back over the newer value
- **Arrives asynchronously:** machines.update; machines feed
- **Traced bug (not run):** Type a new name, press Enter, then click away: the blur handler runs save() again while machine.label is still the old value, sending a second machines.update (HostDetails.tsx:44-58).
- **Tests:** machines/HostDetails.test.tsx

### 06-19 · Settings → Hosts → a Host's page: Daemon card (Restart daemon…)

**Low** · derived · size S · sibling-conditionals, split-decision

- **Component:** `DaemonCard`
- **Where:** `apps/desktop/src/renderer/features/machines/page/DaemonCard.tsx:120`, `apps/desktop/src/renderer/features/machines/page/DaemonCard.tsx:123`, `apps/desktop/src/renderer/features/machines/page/DaemonCard.tsx:132`, `apps/desktop/src/renderer/features/machines/page/DaemonCard.tsx:134`, `apps/desktop/src/renderer/features/machines/page/DaemonCard.tsx:145`
- **Decided by:**
  - `restart.state.step` (useRestart (a tagged union)): idle|confirm|restarting|back|failed
  - `unavailable` (HostPage prop): null|reason
  - `settingsOpen` (HostPage prop): true|false
- **Intended states:** idle, confirming, restarting, back, failed, cannot restart now
- **Raw combinations:** 20
- **Unguarded:**
  - step=confirm and unavailable set (the Host drops while confirming): the footer says 'Restarts once <host> is connected' while ConfirmPanel's confirm stays live
  - step=restarting: the card renders its normal rows with a disabled button; nothing in it says a restart is running
  - step is read by six separate comparisons (status, action, three panels, rows) rather than one switch, so a new step would render as idle rows
  - step=confirm or failed unmounts Rows: PredictionPlacement reads again and RemoteSettings' drafts are dropped
- **Arrives asynchronously:** restart preview/result; Connection State (unavailable)
- **Tests:** machines/page/HostPage.test.tsx

### 06-20 · Settings → Hosts → a Host's page: Harnesses card, Sign in

**Low** · derived · size S · split-decision, product-of-flags

- **Component:** `HarnessesCard`
- **Where:** `apps/desktop/src/renderer/features/machines/page/HarnessesCard.tsx:72`, `apps/desktop/src/renderer/features/machines/page/HarnessesCard.tsx:75`, `apps/desktop/src/renderer/features/machines/page/HarnessesCard.tsx:91`, `apps/desktop/src/renderer/features/machines/page/HarnessesCard.tsx:113`
- **Decided by:**
  - `signingIn` (useState): null|harness kind
  - `tile.action for that kind` (useHostProbes feed via harnessGroups): null|sign-in|setup-guide
  - `host probe present` (useHostProbes): undefined|host
- **Intended states:** tiles, sign-in terminal open, signed in
- **Raw combinations:** 12
- **Unguarded:**
  - signingIn=k and k's action stops being sign-in (onExit refreshes and it turns ready, or the probe stops being reported): the terminal unmounts before Close and signingIn stays set
  - signingIn still set and k needs sign-in again later: the terminal reappears and runs the sign-in argv with no click
  - host undefined (no probe row yet): the whole card is absent, with the flag kept
- **Arrives asynchronously:** host probes (availability reports); terminal exit
- **Tests:** none found for HarnessesCard (machines/page/HostPage.test.tsx covers the page)

### 07-3 · Settings → Hosts → host page: Vitals card

**Low** · derived · size S · product-of-flags

- **Component:** `VitalsCard / useHostStats`
- **Where:** `apps/desktop/src/renderer/features/machines/page/VitalsCard.tsx:87`, `apps/desktop/src/renderer/features/machines/page/VitalsCard.tsx:97`, `apps/desktop/src/renderer/features/machines/page/VitalsCard.tsx:101`, `apps/desktop/src/renderer/features/machines/page/VitalsCard.tsx:106`, `apps/desktop/src/renderer/features/machines/stats/hooks.ts:54`
- **Decided by:**
  - `connected` (prop (machine.status.state)): true|false
  - `restarting` (prop derived from useRestart state): null|Restarting
  - `stats` (useHostStats: last folded host.stats feed, kept after the feed ends): null|no samples|samples
  - `feed open` (closure-local in useHostStats (failures, timer); never returned): streaming|ended, retrying|not watched (window hidden)
- **Intended states:** paused (not connected), restarting, waiting for the first sample, live
- **Raw combinations:** 36
- **Unguarded:**
  - connected + feed ended and retrying with samples held: aside still reads 'LIVE · EVERY 2S' and the footer counts the frozen samples as the last N minutes
  - connected + feed never answers (ends at once, backoff to 30 s): 'LIVE' over dimmed '—' figures and 'NO SAMPLES YET' indefinitely; no failed state
  - restarting !== null + connected true (restart in flight before the Host drops): the Restarting row and PAUSED show while stats keep arriving and are discarded by `shown`
- **Arrives asynchronously:** host.stats feed items and end; Host Connection State; document visibility
- **Tests:** none found for VitalsCard; stats/model is described as tested (model tests not in this shard)

## Desktop App · terminal

### 14-11 · Terminal drawer (per Workspace, in Orchestrate's Output and in Edit) and 'Show terminal'

**High** · temporal · size L · product-of-flags, split-decision, sequence-in-flags

- **Component:** `Drawer model (tabs.ts) / runInTerminal, toggleTerminal, tuckTerminal / useTerminalDock, OpenDrawer / showOrOpen`
- **Where:** `apps/desktop/src/renderer/features/terminal/model/tabs.ts:33`, `apps/desktop/src/renderer/features/terminal/model/tabs.ts:65`, `apps/desktop/src/renderer/features/terminal/model/tabs.ts:90`, `apps/desktop/src/renderer/features/terminal/model/tabs.ts:107`, `apps/desktop/src/renderer/features/terminal/model/tabs.ts:118`
- **Decided by:**
  - `drawer.open` (drawers store (persisted)): false|true
  - `drawer.tucked` (drawers store): undefined/false|true
  - `drawer.keepsOutput` (drawers store, cleared by a useLayoutEffect in session/output): undefined/false|true
  - `drawer.tabs.length` (drawers store): 0|1+
  - `tab.status.kind` (drawers store): opening|live|exited|failed
  - `tab.terminalId` (drawers store): null|id
  - `tuckable` (prop of the mounted dock): false (Edit)|true (Orchestrate)
- **Intended states:** hidden (strip), shown, tucked (strip in Orchestrate, shown in Edit), last tab closed under Output (keeps Output once), tab opening, tab live, tab ended, tab failed to open
- **Raw combinations:** 128
- **Unguarded:**
  - open and tucked with a live hand-off tab: showOrOpen sets `open: true` only (putTab and toggleTerminal also clear tucked), so 'Show terminal' leaves the drawer a strip in Orchestrate
  - tab closed while status is 'opening': terminal.open's answer finds no tab, patchTab is a no-op and the new Host terminal is never closed (closeProcess skipped it because terminalId was null)
  - runInTerminal twice for one key before the first answers: both answers patch the same tab, the later wins and the earlier terminal is orphaned on the Host
  - 'shown' is computed three ways: useTerminalDock (open && tabs && !(tuckable && tucked)), showsInOutput (always honours tucked) and toggleTerminal's default shownHere = isTerminalShown; for a tucked drawer showing in Edit they disagree, so a caller that omits shownHere re-opens instead of hiding
  - open true with no tabs: persisted() drops tabs without a terminalId but keeps open and active, so a relaunch restores open:true, tabs:[] and an active key that names nothing; each reader re-derives 'not shown'
  - status 'opening' or 'failed' with terminalId null: the body is an empty div; opening has no indicator at all
  - keepsOutput is set in removeTab and consumed by an effect in another feature: with no session Output mounted it stays true and holds Output open for whichever session mounts next
- **Arrives asynchronously:** terminal.open reply; terminal exits via applyStatus; Host reconnect (reattachDropped); OpenInTerminal command and waitForCommand; localStorage restore
- **Traced bug (not run):** Reachable in code: in Orchestrate, with a session In Terminal and its hand-off tab live, hide Output (hideOutput calls tuckTerminal, so tucked=true, open=true). Press 'Show terminal' in the In terminal bar: showOrOpen (InTerminal.tsx:29) writes `{...d, open: true}` and activates the tab but never clears tucked, so useTerminalDock's `shown` stays false and holdsOutput stays false; the drawer remains the strip and focus is sent to an unmounted terminal. Separately, closing a tab during 'opening' leaks the Host terminal (actions.ts:89). Neither was run in the app.
- **Tests:** apps/desktop/src/renderer/features/terminal/model/model.test.ts (pure model, not read); none found for actions.ts, TerminalDock or InTerminal

### 14-12 · Settings → Harnesses → inline sign-in terminal

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `HarnessTerminal`
- **Where:** `apps/desktop/src/renderer/features/terminal/ui/HarnessTerminal.tsx:27`, `apps/desktop/src/renderer/features/terminal/ui/HarnessTerminal.tsx:28`, `apps/desktop/src/renderer/features/terminal/ui/HarnessTerminal.tsx:36`, `apps/desktop/src/renderer/features/terminal/ui/HarnessTerminal.tsx:42`, `apps/desktop/src/renderer/features/terminal/ui/HarnessTerminal.tsx:101`
- **Decided by:**
  - `terminalId` (useState, never reset): null|id
  - `status` (useState TabStatus): opening|live|exited|failed
  - `homeDir` (useApp host status): undefined|path
  - `run` (useState counter): n
- **Intended states:** waiting for the Host, opening, live, exited, failed to open, running again
- **Raw combinations:** 16
- **Unguarded:**
  - homeDir undefined (Host not connected or HostInfo not in yet): the effect returns early, status stays 'opening' and the box is blank with no message
  - Run again: status goes to 'opening' but terminalId keeps the id the cleanup just disposed and closed, so the dead surface stays mounted under 'opening'
  - Run again then terminal.open fails: status 'failed' with the previous run's terminalId still set renders the old terminal above the new failure line
- **Arrives asynchronously:** terminal.open reply; onTerminalStatus exits; Host status
- **Tests:** none found

### 14-13 · Editor / pane column: terminal card hide-and-show morph

**Low** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `LiveColumn / TerminalColumn / MorphColumn with useTerminalLeaving`
- **Where:** `apps/desktop/src/renderer/features/terminal/ui/leaving.ts:8`, `apps/desktop/src/renderer/features/terminal/ui/leaving.ts:12`, `apps/desktop/src/renderer/features/terminal/ui/leaving.ts:17`, `apps/desktop/src/renderer/features/terminal/ui/TerminalPanels.tsx:85`, `apps/desktop/src/renderer/features/terminal/ui/TerminalPanels.tsx:161`
- **Decided by:**
  - `shown` (useTerminalDock): false|true
  - `previous` (useState copy of shown): false|true
  - `leaving` (useState cleared by a setTimeout(exitMs)): false|true
  - `drawerProps` (useTerminalDock (null without a Workspace path)): null|props
  - `previous props` (MorphColumn.componentDidUpdate): foot|strip × leaving
- **Intended states:** hidden (foot, chip), dividing, shown (strip), joining (leaving)
- **Raw combinations:** 16
- **Unguarded:**
  - leaving while drawerProps turns null (the Workspace leaves the model mid-exit): `terminal` becomes null, placement jumps to 'foot' and settle() runs in the middle of the join
  - the end of 'leaving' is a timer in the hook while the animation is started by componentDidUpdate from a prop diff: two clocks for one transition, nothing ties the unmount to the animation finishing
  - leaving after the last tab closed: OpenDrawer is rendered from a drawer with no tabs (empty body) and the chip is hidden because strip is still true, so there is no toggle on screen until the timer ends
- **Arrives asynchronously:** exitMs timer; drawer store changes
- **Tests:** apps/desktop/src/renderer/features/terminal/ui/leaving.test.ts, morph.test.ts (not read)

### 14-14 · Terminal → Command Completion popup

**Low** · derived · size S · product-of-flags, css-hidden

- **Component:** `CompletionPopup`
- **Where:** `apps/desktop/src/renderer/features/terminal/completion/CompletionPopup.tsx:131`, `apps/desktop/src/renderer/features/terminal/completion/CompletionPopup.tsx:136`, `apps/desktop/src/renderer/features/terminal/completion/CompletionPopup.tsx:145`, `apps/desktop/src/renderer/features/terminal/completion/CompletionPopup.tsx:160`, `apps/desktop/src/renderer/features/terminal/completion/CompletionPopup.tsx:171`
- **Decided by:**
  - `view.open` (controller view via useSyncExternalStore): false|true
  - `view.anchor` (controller view): null|cell
  - `geometryOf(...)` (DOM measure of the xterm screen): null|geometry
  - `view.items.length` (controller view): 0|1+
- **Intended states:** closed, open and placed
- **Raw combinations:** 16
- **Unguarded:**
  - open with anchor null, or with geometry null (xterm element not laid out, cols or rows 0): the listbox mounts with visibility:hidden and the layout effect returns before making it visible, while the live region announces a suggestion and the controller still takes Tab/Enter
  - open, already placed, then anchor becomes null: the effect returns early and the popup stays visible at the previous cell
  - open with no items: an empty raised box (announcement() guards this case, the list does not)
- **Arrives asynchronously:** controller view changes; xterm layout
- **Tests:** apps/desktop/src/renderer/features/terminal/completion/CompletionPopup.test.tsx (not read)

### 14-15 · Terminal → Command Completion: who wrote the prompt line (gates Host generators)

**Low** · temporal · size M · product-of-flags, sequence-in-flags

- **Component:** `createAuthorship`
- **Where:** `apps/desktop/src/renderer/features/terminal/completion/authorship.ts:239`, `apps/desktop/src/renderer/features/terminal/completion/authorship.ts:240`, `apps/desktop/src/renderer/features/terminal/completion/authorship.ts:243`, `apps/desktop/src/renderer/features/terminal/completion/authorship.ts:247`, `apps/desktop/src/renderer/features/terminal/completion/authorship.ts:292`
- **Decided by:**
  - `origin` (closure): unknown|signedPrompt|userInput
  - `acceptRedraw` (closure): idle|waiting|inPrompt
  - `promptSigned` (closure): false|true
  - `keyed` (closure latch between onKey and onData): false|true
  - `seen` (closure): null|caret
  - `pending` (closure): empty|edits
- **Intended states:** unknown line, signed empty prompt, user-authored line, accept sent, waiting for the shell's redraw, redraw inside the re-emitted prompt
- **Raw combinations:** 144
- **Unguarded:**
  - `keyed` is set by keystroke() and cleared only by the next input(): a key that produces no data event leaves it true, and the next paste or IME text is then parsed as typed and can move origin to 'userInput'
  - acceptRedraw 'waiting' has no expiry: every empty reading is ignored until some other reading or interrupt() arrives, so a real clear-to-empty by the shell is not observed while it waits
  - two status strings plus three flags are combined by early returns in boundary/observe/input; nothing states which of the 144 combinations exist (e.g. origin 'userInput' is only meant with promptSigned true, kept true by ordering in reset())
- **Arrives asynchronously:** xterm onKey / onData / onBinary; prompt-mark OSC boundaries; prompt readings
- **Tests:** apps/desktop/src/renderer/features/terminal/completion/authorship.test.ts, controller.property.slow.test.ts (not read)

## Desktop App · requests

### 08-1 · Requests → Send (⌘↵, Send button, Send again) and the send pane

**High** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `useRequestActions.send / useSendAgain / SendPane`
- **Where:** `apps/desktop/src/renderer/features/requests/ui/useRequestActions.tsx:51`, `apps/desktop/src/renderer/features/requests/ui/useRequestActions.tsx:89`, `apps/desktop/src/renderer/features/requests/ui/useRequestActions.tsx:102`, `apps/desktop/src/renderer/features/requests/ui/send/AdHocActions.tsx:29`, `apps/desktop/src/renderer/features/requests/ui/send/AdHocActions.tsx:80`
- **Decided by:**
  - `view.sending` (requests model/store.ts (setSending / setLatestSend)): false|true
  - `view.latest` (requests model/store.ts): null|this Request's Send|another Request's Send
  - `sends in flight` (implicit: awaited api.send promises, no id or counter): 0|1|2+
- **Intended states:** idle, nothing sent, sending the first time, answered, sending again over the last answer, send failed (toast)
- **Raw combinations:** 18
- **Unguarded:**
  - sending=true and ⌘↵ again: the requests.send command is enabled by canSend (a target exists), not by !sending, and send() has no in-flight guard, so a second send goes out; the first answer clears `sending` while the second is still out, then the second replaces `latest`
  - sending=true on a failed Send: SendFailure's 'Send again' button never reads `sending` (only the ad-hoc 'Send again' link does), so each click sends again
  - sending=true, then a Send is opened from the send log: setLatestSend sets sending=false with the send still in flight; its answer later replaces the picked Send in the pane while the log still marks the picked row selected
  - sending=true with a previous `latest`: the pane keeps the old answer with only aria-busy; nothing visible says the shown answer is not for this send
  - send in flight for Request A, Request B opened: B's URL bar reads 'Sending' (the flag is per Agent Session, not per Request) and A's answer lands beside B
- **Arrives asynchronously:** requests.send answer (api.send); send log selection writing the same latest/sending fields
- **Traced bug (confirmed by a second read, not run):** Press ⌘↵ twice on an open Request before the first answer returns: useRequestCommands registers requests.send with enabled: () => canSend, canSend is `input !== null`, and send() does not check view.sending, so the Request is sent twice (the Send button is disabled while sending, the shortcut is not).
- **Tests:** requests/ui/RequestsMode.test.tsx and requests/ui/send/SendPane.test.tsx exist; no case for a second send while one is in flight found

### 08-2 · Requests → centre panel and sidebar while nothing is open (reading, empty checkout, Host away, failed)

**Medium** · derived · size M · split-decision, sibling-conditionals, product-of-flags

- **Component:** `Workbench / NothingOpen / RequestsSidebar(Requests) / SendLog`
- **Where:** `apps/desktop/src/renderer/features/requests/ui/RequestsMode.tsx:73`, `apps/desktop/src/renderer/features/requests/ui/RequestsMode.tsx:116`, `apps/desktop/src/renderer/features/requests/ui/RequestsMode.tsx:166`, `apps/desktop/src/renderer/features/requests/ui/states/NothingOpen.tsx:24`, `apps/desktop/src/renderer/features/requests/ui/states/NothingOpen.tsx:26`
- **Decided by:**
  - `snapshot.status` (useRequestsSnapshot(at)): loading|ready|failed
  - `snapshot.value.files` (useRequestsSnapshot(at)): none|files without a readable Request|files with Requests
  - `host.status.state` (useApp hosts (useHostAway; `connected` in the sidebar)): connected|reconnecting|offline|needs-attention
  - `log.status` (useSendLog(at)): loading|ready|failed
  - `unavailable` (useRequestsUnavailable(hostKey)): null|message
- **Intended states:** no Agent Session, Daemon too old, Host away, reading, empty checkout, no Request open, workbench, failed
- **Raw combinations:** 216
- **Unguarded:**
  - snapshot failed with the Host connected: the panel says 'No request open · Pick a request, start one with +, or paste a curl command'; the error is only in the sidebar's Requests tab, and nowhere when the sidebar is on Send log
  - snapshot ready with no files while the Host is away: HostAway is skipped (it needs status≠ready) and EmptyCheckout shows with 'Ask an agent…' enabled and focused
  - snapshot ready, files exist but none holds a readable Request (open stays null): 'No request open · Pick a request' with nothing to pick
  - snapshot or log loading: the sidebar body renders nothing; a watch that ends with an error while the Host is away keeps 'loading', so the Send log stays blank for as long as the Host is away
  - a draft open while the Host is away: the whole workbench with Send enabled; only the sidebar body dims
- **Arrives asynchronously:** requests watch (snapshot); send log watch; Host Connection State
- **Traced bug (not run):** When the requests watch ends with an error while the Host is connected (useRequestsSnapshot sets failed), NothingOpen falls through to its last branch and titles the panel 'No request open' with the hint to pick one; only snapshot.status==='loading' is distinguished there.
- **Tests:** requests/ui/RequestsStates.test.tsx, requests/ui/RequestsMode.test.tsx

### 08-3 · Requests → 'Ask an agent to write requests' (empty checkout) and 'Ask an agent to add tracing' (send with no spans)

**Medium** · temporal · size M · sequence-in-flags, split-decision

- **Component:** `EmptyCheckout / NoSpans (NoSpansSlot)`
- **Where:** `apps/desktop/src/renderer/features/requests/ui/states/EmptyCheckout.tsx:17`, `apps/desktop/src/renderer/features/requests/ui/states/EmptyCheckout.tsx:73`, `apps/desktop/src/renderer/features/requests/ui/states/EmptyCheckout.tsx:77`, `apps/desktop/src/renderer/features/requests/ui/states/EmptyCheckout.tsx:112`, `apps/desktop/src/renderer/features/requests/ui/states/NoSpans.tsx:55`
- **Decided by:**
  - `asking` (useState in EmptyCheckout): false|true
  - `asked` (useState in EmptyCheckout (askAgent's answer)): null|steered|sent|started|waiting|refused
  - `progress.kind` (useState in NoSpans (setUpTracing reports)): idle|installing|starting|started|failed
  - `NoSpans mounted` (parent: answered && view.spans===1, under Answer key=latest.id and Traced key=traceId): false|true
- **Intended states:** idle, asking / installing / starting, handed off (session named), refused or failed, session still starting
- **Raw combinations:** 120
- **Unguarded:**
  - EmptyCheckout asked=started|sent|steered with asking=false: the first action stays enabled, selected and autofocused, so ↵ or a click asks again (the 'start' route starts another Agent Session each time)
  - EmptyCheckout asked=refused: no line at all; asking=true over an earlier asked: the old line stays up while the new ask is out
  - NoSpans progress=started: the button is enabled again (busy covers only installing|starting); a second click installs and starts a second Agent Session
  - NoSpans progress≠idle, then a new Send lands (Answer is keyed by latest.id) or more spans arrive (view.spans>1): NoSpans unmounts and its progress is gone; the next send-span-only Send offers the hand-off as idle, and the 'Open agent session' link is lost
  - NoSpans unmounted while installing: setUpTracing keeps going and starts an Agent Session that no line reports
- **Arrives asynchronously:** traces.installSkill; StartSession / Steer / SendTurn command results; new Sends and trace spans arriving
- **Traced bug (not run):** Click 'Ask an agent to add tracing' (progress reaches started), then send the Request again: SendPane keys Answer by latest.id, so NoSpans remounts with progress idle; the 'An agent session is adding tracing · Open agent session' line is gone and the hand-off is offered again as if never asked.
- **Tests:** requests/ui/RequestsStates.test.tsx (one mention of sending; no repeat-ask or remount case found)

### 08-4 · Requests → send pane: response or failure, TRACE and DATA

**Low** · derived · size S · split-decision, product-of-flags

- **Component:** `Answer / SendFailureSlot / TraceSection(Shown) / DataSection(Actions)`
- **Where:** `apps/desktop/src/renderer/features/requests/ui/send/SendPane.tsx:94`, `apps/desktop/src/renderer/features/requests/ui/send/SendPane.tsx:109`, `apps/desktop/src/renderer/features/requests/ui/send/SendPane.tsx:115`, `apps/desktop/src/renderer/features/requests/ui/send/states.tsx:31`, `apps/desktop/src/renderer/features/requests/ui/send/states.tsx:33`
- **Decided by:**
  - `send.outcome` (latest Send): ok|http-error|refused|timeout|denied|failed
  - `send.traceId` (latest Send): null|id
  - `trace.status` (useSendTrace(at, traceId)): loading|ready|failed
  - `waterfall` (sendWaterfall(trace.value)): null|send span only|more spans
  - `listed.status` (useDataSources(at) in DataSection Actions): loading|ready|failed
  - `open Request` (useRequestsView(at).open draft, read by SendFailureSlot): the sent Request|another|none
- **Intended states:** response, no response (failure card), trace reading, no spans yet, send span only (ask for tracing), waterfall, data tables with actions, no matching data source
- **Raw combinations:** 972
- **Unguarded:**
  - data sources failed to load: Actions says 'No data source in this checkout matches this database' (only loading is told apart)
  - a failed Send shown while another Request is open: 'check {{variable}} in env …' takes the leading variable of whatever Request is open now, not of the one sent; with none open it says 'check the URL'
  - Answer shows the response for outcome ok|http-error and otherwise SendFailureSlot, which returns null unless isFailedSend: two predicates over one field, so an outcome outside both renders the status line alone
  - trace failed: TRACE shows the error text and the DATA section is simply absent
  - `answered` is passed down so NoSpans shows only for an answered Send: answered=false with a send-span-only trace says nothing under the one row
- **Arrives asynchronously:** traces.get for the Send's trace; data sources list
- **Tests:** requests/ui/send/SendPane.test.tsx, requests/ui/states/SendFailure.test.tsx

## Desktop App · exposure

### 06-7 · Exposure mode: the panel and sidebar

**High** · temporal · size M · product-of-flags, split-decision, sequence-in-flags, sibling-conditionals

- **Component:** `Workbench / Panel / useExposureSnapshot`
- **Where:** `apps/desktop/src/renderer/features/exposure/data/hooks.tsx:61`, `apps/desktop/src/renderer/features/exposure/data/hooks.tsx:68`, `apps/desktop/src/renderer/features/exposure/data/hooks.tsx:75`, `apps/desktop/src/renderer/features/exposure/ui/ExposureMode.tsx:47`, `apps/desktop/src/renderer/features/exposure/ui/ExposureMode.tsx:166`
- **Decided by:**
  - `loaded.status` (useExposureSnapshot useState): loading|ready|failed
  - `current (snapshot.environment === view.environment)` (isCurrent(loaded, view.environment)): true|false
  - `host.status.state === 'connected'` (useApp, read twice: useHostConnection (into the `away` ref by an effect) and useHost().away): true|false
  - `snapshot.services.length` (snapshot): 0|>0
  - `service.origin` (snapshot): null|url
- **Intended states:** loading, unavailable (failed), ready for the chosen environment, switching environment, Host away with the last routes, no Services, Service with no routes
- **Raw combinations:** 48
- **Unguarded:**
  - loading and Host away: end(error) is dropped because away.current is true, status stays 'loading', and the panel is an empty <div>; the HostAway banner and Reconnect live inside Panel, which needs a snapshot
  - loading and the watch ends cleanly (error null): loading for good
  - nothing loaded and end(error) lands before the Host's state flips (the away ref is written in an effect): 'failed' with 'Update the daemon in Settings → Hosts…' for a plain disconnect; a new epoch reopens the watch but status stays 'failed' until a snapshot arrives
  - ready for the old environment and the new environment's watch fails: the last snapshot is kept, current stays false, so 'Reading this environment's origin…' and a disabled Probe show with no error and no end
  - failed replaces the whole workbench, sidebar included, so the environment that failed cannot be changed back
- **Arrives asynchronously:** exposure watch stream (next/end); Connection State and epoch; Requests environments feed
- **Traced bug (not run):** Open Exposure for an Agent Session whose Host is not connected (or drops before the first snapshot): the watch's end is ignored while away, state never leaves 'loading', and Workbench renders a blank panel with no HostAway banner or Reconnect (hooks.tsx:75-77, ExposureMode.tsx:257-259).
- **Tests:** exposure/ui/ExposureMode.test.tsx (offline with last routes, Host drops while open, environment switch waiting); none for away before the first snapshot or a failed switch

### 06-8 · Exposure mode: probing a Service

**Medium** · temporal · size M · sequence-in-flags, product-of-flags, split-decision

- **Component:** `useProbe / ServicePanel / PanelHeader / RouteRows`
- **Where:** `apps/desktop/src/renderer/features/exposure/data/hooks.tsx:100`, `apps/desktop/src/renderer/features/exposure/data/hooks.tsx:106`, `apps/desktop/src/renderer/features/exposure/model/store.ts:27`, `apps/desktop/src/renderer/features/exposure/ui/ExposureMode.tsx:165`, `apps/desktop/src/renderer/features/exposure/ui/PanelHeader.tsx:112`
- **Decided by:**
  - `view.probing.includes(service.id)` (exposure view store (outlives the view)): true|false
  - `view.probeError[service.id]` (exposure view store): undefined|string
  - `onProbe` (ServicePanel: away || !current || origin === null): null|fn
  - `switching (!current)` (Workbench): true|false
  - `route.probe` (snapshot feed): null|ProbeResult
- **Intended states:** never probed, can probe, probing, probed, probe refused, probing off (away, no origin, switching)
- **Raw combinations:** 32
- **Unguarded:**
  - probing and Host away: header 'Probing <origin> without signing in…', rows 'queued' and the sidebar's 'probing' sit under 'nothing can be probed until it is back'
  - probing is keyed by Service, not environment: switch environment mid-probe and the new environment's rows read 'queued' for a probe sent to the old origin
  - probing and results already in the feed: every read route reads 'queued' until the whole call returns, hiding answers that have landed
  - probing lives in a store that outlives the view and useProbe returns early while it is set: a probe call that never settles leaves the Service un-probe-able
  - probeError persists through environment switches and Host away; only the next probe clears it, and it shows beside a probe that cannot be run
- **Arrives asynchronously:** api.probe() result; snapshot feed carrying probe answers; Connection State
- **Tests:** exposure/ui/ExposureMode.test.tsx ('the probe button probes the open Service…')

### 06-9 · Exposure mode: route list beside the open route

**Low** · derived · size S · product-of-flags, split-decision

- **Component:** `Body / RouteRows`
- **Where:** `apps/desktop/src/renderer/features/exposure/ui/ExposureMode.tsx:124`, `apps/desktop/src/renderer/features/exposure/ui/ExposureMode.tsx:139`, `apps/desktop/src/renderer/features/exposure/ui/Routes.tsx:155`, `apps/desktop/src/renderer/features/exposure/ui/Routes.tsx:177`, `apps/desktop/src/renderer/features/exposure/ui/Routes.tsx:204`
- **Decided by:**
  - `view.route` (exposure view store): null|routeKey
  - `view.signedInOpen` (exposure view store): true|false
  - `view.filter` (exposure view store): ''|text
  - `grouped['signed-in'] contains the open route` (groupRoutes()): true|false
- **Intended states:** a visible row is selected and its detail shows, no route matches the filter
- **Raw combinations:** 16
- **Unguarded:**
  - signedInOpen=false and the open route is a signed-in one (chosen earlier, or ordered[0] when it is the only group): RouteDetail shows a route with no visible or selected row
  - filter hides the chosen route: the detail jumps to ordered[0] while view.route keeps the old key, and jumps back when the filter clears
- **Tests:** exposure/model/routes.test.ts (grouping); none for the fold with the open route

## Design system (`packages/ui`)

### 21-1 · Conversation → a Harness question (QuestionCard), also the Needs You hover card

**High** · temporal · size M · sequence-in-flags, product-of-flags, split-decision

- **Component:** `QuestionCard`
- **Where:** `packages/ui/src/components/polaris/question-card.tsx:74`, `packages/ui/src/components/polaris/question-card.tsx:75`, `packages/ui/src/components/polaris/question-card.tsx:82`, `packages/ui/src/components/polaris/question-card.tsx:85`, `packages/ui/src/components/polaris/question-card.tsx:89`
- **Decided by:**
  - `progress` (prop (desktop: useSessionUi().question via questionProgress, null until first answer or when the slot holds another request)): undefined|QuestionProgress
  - `own` (useState(startProgress(questions.length)), initialised once): in step with progress|stale
  - `step` (progress ?? own): in range|past questions.length-1 (question is clamped, picks/typed/last/counter are not)
  - `picks[step]` (progress ?? own): empty|non-empty
  - `typed[step]` (progress ?? own (written by the composer, not the card)): null|string
  - `sent` (not held anywhere: onAnswer has fired but the request is still open): no|yes
- **Intended states:** asking step n, nothing chosen (recommended filled), asking step n with pick(s), asking step n with a typed answer, sent, waiting for the request to settle
- **Raw combinations:** 64
- **Unguarded:**
  - sent=yes while the request is still open: advance() on the last step calls onAnswer and leaves the card fully live (question-card.tsx:89-93); a second click on an answer row, or on Send for multi-select, calls onAnswer again with new picks, and Back still walks to earlier steps
  - typed[step] is a string AND picks[step] is non-empty (multi-select): the typed row shows as the answer while the checkboxes stay ticked and aria-checked (line 154 ignores typedHere; only `filled` at line 150 checks it). Kept apart only by convention in two writers: pick() nulls typed, the desktop answerTyped() empties picks
  - progress defined, then undefined again (the desktop session UI holds one question slot per Agent Session, keyed by approvalKey): the card falls back to `own`, which never saw what the composer wrote (typed answers, the step it advanced to), so it jumps back to an earlier step
  - step past the last question: `current` clamps to the last question but picks[step]/typed[step] read undefined, pick() maps over picks without matching any index so the pick is dropped, and the header reads e.g. "3 of 2"; reachable only when the card is reused for a different request without a key (both desktop callers key it)
- **Arrives asynchronously:** the Daemon settling the approval request after RespondToApproval (the card unmounts only then); the composer writing typed answers and steps into the shared progress
- **Traced bug (not run):** Traced in the renderer only: rows.tsx:444 wires onAnswer to ctx.onRespond, which is an unguarded send of Commands.RespondToApproval (SessionIntent.tsx:210); Hover.tsx:116 calls decide() the same way. On a single-select last question, clicking one answer and then another before the request settles sends two RespondToApproval commands with different answers. What the Daemon does with the second was not traced.
- **Tests:** packages/ui/src/components/polaris/coverage.test.tsx (numbering and recommended fill, several questions sent together, typed answer vs pick); nothing covers a second answer after send or progress going back to undefined

### 21-2 · Settings → any row with an in-place destructive confirm (Hidden workspaces, Devices, Pairings, Attachments, Editor overrides and custom servers, Memory lesson, Voice, Remote agents)

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `SettingsConfirmRow`
- **Where:** `packages/ui/src/components/polaris/settings/confirm.tsx:53`, `packages/ui/src/components/polaris/settings/confirm.tsx:56`, `packages/ui/src/components/polaris/settings/confirm.tsx:68`, `packages/ui/src/components/polaris/settings/confirm.tsx:88`, `packages/ui/src/components/polaris/settings/confirm.tsx:97`
- **Decided by:**
  - `asking` (useState): false|true
  - `disabledReason` (prop (callers derive it from busy flags and Host reads)): undefined|string
  - `returnFocus` (useRef, set by stop(), cleared by confirm): false|true
- **Intended states:** resting (action enabled, caption), resting disabled (reason as caption), asking (consequence, Cancel focused)
- **Raw combinations:** 8
- **Unguarded:**
  - asking=true AND disabledReason set (the reason arrives while the confirm is open): the asking branch (lines 97-131) never reads disabledReason, so the confirm button stays enabled and the reason is not shown; onConfirm runs an action the row says is disabled. LessonDetail.tsx:229 works around it with key={String(canWrite)} to remount the row; the other callers do not
  - returnFocus=true left over from an earlier Cancel: the ref is cleared only on confirm, so it stays true while resting; harmless today because the effect runs only when `asking` changes, but nothing ties it to the transition it belongs to
- **Arrives asynchronously:** callers flipping disabledReason from async work: Host language settings being re-read (Overrides, CustomServers), removalBlocked(row) from Workspace data (HiddenWorkspaces), canWrite (LessonDetail)
- **Tests:** packages/ui/src/components/polaris/settings/settings.test.tsx (asks in place, esc backs out, disabled shows its reason, action variant); none for a reason arriving while asking

### 20-8 · Desktop App composer's top zone: Shell mode strip, notice strip, Working strip

**Low** · derived · size S · product-of-flags

- **Component:** `Composer / Strip (@polaris/ui)`
- **Where:** `packages/ui/src/components/polaris/composer.tsx:283-304`, `packages/ui/src/components/polaris/composer.tsx:336-349`, `packages/ui/src/components/polaris/composer.tsx:363-366`
- **Decided by:**
  - `shell` (prop (a `!` draft)): undefined|ShellStripProps
  - `strip` (prop (the notice strip node)): undefined/null|node
  - `working` (prop): undefined|{elapsed,onStop,…}
- **Intended states:** no strip, Working strip, notice strip, Shell mode, Shell mode during a Turn (Stop kept)
- **Raw combinations:** 8
- **Unguarded:**
  - shell set and strip set: ShellStrip wins and the notice strip (a pending request, '+n') is not rendered at all; the edge and placeholder still follow `working`
  - strip set and working undefined, or working set and strip set: tint, data-working and the 'Queue a follow-up' placeholder come from `working` while the strip shown comes from `strip`, so the two can disagree about whether a Turn runs
  - shell set with working set: the edge is the shell colour while the model chip and data-working say Working
- **Tests:** packages/ui/src/components/polaris/composer.test.tsx covers Shell mode alone and with a Turn in flight; no case passes shell and strip together (apps/desktop SessionComposer.tsx:457 and :473 pass both)

## Desktop App · risk

### 09-7 · Review → Risk Summary run and live feed

**High** · temporal · size M · sequence-in-flags

- **Component:** `runRiskSummary / watch / useRiskSummary (riskStore)`
- **Where:** `apps/desktop/src/renderer/features/risk/data/riskStore.ts:22`, `apps/desktop/src/renderer/features/risk/data/riskStore.ts:45`, `apps/desktop/src/renderer/features/risk/data/riskStore.ts:72`, `apps/desktop/src/renderer/features/risk/data/riskStore.ts:77`, `apps/desktop/src/renderer/features/risk/data/riskStore.ts:108`
- **Decided by:**
  - `riskStore[subjectKey]` (module store): waiting(absent)|starting|ready|failed
  - `requests in flight` (untracked promises of review.runRiskSummary (no token, no cancel)): 0|1|2+
  - `watches[subjectKey]` (module Map): none|feed of current summary|feed of an older summary
  - `drawn[subjectKey]` (module Map: signature of findings last pushed to the surface): absent|signature
  - `request key` (useRiskSummary: head, since, revision (finished Turns)): null|key A|key B
  - `Review open` (effect cleanup → stopWatching): true|false
- **Intended states:** waiting, starting, ready + followed, failed, rerunning (ready kept)
- **Raw combinations:** 144
- **Unguarded:**
  - two runs in flight (key A then key B: a new head, or another Turn finishing) × A answers last: A's summary overwrites B's and watch() switches the feed back to A's summary id; nothing compares the answer with the latest request
  - ready × the new run fails: the failure is dropped (`before.kind !== 'ready'` guard), the previous head's summary stays as 'ready' with no sign it is out of date
  - Review closed while a run is in flight: cleanup's stopWatching finds nothing, then the answer lands, sets ready and opens a feed nobody closes
  - request goes back to null (checkout removed, pull comments unsettled): the store keeps whatever it held (starting stays 'Starting…', ready keeps a summary for a checkout that is gone); 'waiting' exists only as the absence of an entry
  - feed `end` deletes the watch but leaves state ready: the summary looks live with nothing following it until the request key changes
  - `drawn` signature outlives the surface: if the surface's findings are cleared elsewhere, a re-sent identical summary is not pushed again
- **Arrives asynchronously:** review.runRiskSummary answer; review.watchRiskSummary feed items and end; request key changes from Host models
- **Tests:** none found for riskStore (risk/model/request.test.ts and summary.test.ts cover pure models)

### 09-8 · Review → risk panel (Risk Summary card, 'Ask the reviewer' conversation, foot)

**Medium** · derived · size M · product-of-flags, sibling-conditionals, split-decision

- **Component:** `RiskColumnSlot + RiskFooterSlot + AskReviewer/Conversation (chatting, askAbout, askStore)`
- **Where:** `apps/desktop/src/renderer/features/risk/ui/RiskColumn.tsx:67`, `apps/desktop/src/renderer/features/risk/ui/RiskColumn.tsx:75`, `apps/desktop/src/renderer/features/risk/ui/RiskColumn.tsx:253`, `apps/desktop/src/renderer/features/risk/ui/RiskColumn.tsx:255`, `apps/desktop/src/renderer/features/risk/ui/RiskColumn.tsx:287`
- **Decided by:**
  - `state.kind` (useRiskSummary / useRisk (read separately by column and footer)): waiting|starting|ready|failed
  - `request` (useRiskRequest (null: no checkout, comments unsettled, session unknown, no finished Turn)): null|request
  - `capable.ok` (useCanSummarise (Host capability)): true|false
  - `chatting[subjectKey]` (module store keyed by SUBJECT): false|true
  - `asks` (askStore keyed by SUMMARY id; each ask sending|sent|failed): none|some
  - `answer turn` (useSession(reviewer session).turns.find(turnId)): null (not in feed)|working|completed|interrupted|failed
  - `summary.status` (summary): running|finished
  - `subject.kind` (prop): pull|session
- **Intended states:** waiting for a checkout, starting, running, findings, nothing flagged, failed (Rerun), daemon too old, chatting: answering, chatting: answered/failed
- **Raw combinations:** 640
- **Unguarded:**
  - state waiting × subject session: the one 'waiting' value stands for five causes, and the caption is always 'Runs once the change is checked out'
  - capable.ok false × failed: 'Couldn’t start: …' with a Rerun button AND 'Risk summaries need a newer daemon' both show; capable false × waiting: 'Runs once the change is checked out' beside 'need a newer daemon' (it never will run)
  - chatting true (per subject) × a new summary id (new head / new revision): asks are keyed by summary, so the panel shows 'Asking <reviewer>' over an empty conversation instead of the new findings until 'Findings' is clicked
  - chatting true × state leaves ready (starting on a non-ready rerun, failed): column falls back to the header, flag stays set and snaps back to the conversation on the next ready
  - ask sent × its Turn not in the reviewer session's feed (null): treated as 'thinking': SentAnswer renders nothing and the 'is answering' strip stays with no failure or timeout
  - ask sending/answering × another question: canAsk ignores in-flight asks, the strip follows only the newest ask
  - aboutId set × finding gone from a refreshed summary: silently becomes 'about the whole change' while askAbout keeps the stale id
- **Arrives asynchronously:** risk summary state; reviewer session feed (answer Turn); review.askFinding answer; Host capabilities
- **Traced bug (not run):** Open an Agent Session's Review while its first Turn is still working (or before the session is in the Host model): useSessionRequest returns null (finishedTurns === 0), useRiskSummary leaves the store entry absent → WAITING, and Header (RiskColumn.tsx:75) says 'Runs once the change is checked out', though an Agent Session has no Review Checkout and the summary is actually waiting for a Turn to finish.
- **Tests:** apps/desktop/src/renderer/features/risk/ui/AskReviewer.test.tsx, apps/desktop/src/renderer/features/risk/ui/RiskFooter.test.tsx, apps/desktop/src/renderer/features/risk/ui/CriticalPause.test.tsx, apps/desktop/src/renderer/features/risk/model/answer.test.ts; none found for RiskColumnSlot's combinations

## Desktop App · simulator

### 14-9 · Output → Simulator tab (pane body and toolbar)

**High** · temporal · size L · product-of-flags, split-decision, sequence-in-flags, sibling-conditionals

- **Component:** `SimulatorPane / Body / usePaneActions / LiveSimulator / useAttach`
- **Where:** `apps/desktop/src/renderer/features/simulator/ui/LiveSimulator.tsx:16`, `apps/desktop/src/renderer/features/simulator/ui/LiveSimulator.tsx:57`, `apps/desktop/src/renderer/features/simulator/ui/LiveSimulator.tsx:114`, `apps/desktop/src/renderer/features/simulator/ui/LiveSimulator.tsx:124`, `apps/desktop/src/renderer/features/simulator/ui/LiveSimulator.tsx:128`
- **Decided by:**
  - `host` (useHostSimulators store): null (not probed, probing or probe ended)|known
  - `device.state` (simulator.watch): Shutdown|Booting|Booted
  - `attach.kind` (useAttach useState): starting|attached|failed
  - `status.phase` (useState set only by SimulatorStream.onStatus): null|connecting|live|reconnecting|failed
  - `status.screen` (same): null|painted
  - `restarting` (usePaneActions useState, cleared by an effect on [port, token]): false|true
  - `live (pane)` (SimulatorPane useState mirrored up through onLive effects): false|true
  - `ui.showing / picked` (session feed store, also written locally by pick(); localStorage): null|id
- **Intended states:** checking the Host, setup needed, no Simulators, shut down, booting, starting the hub, connecting, live, reconnecting, restarting, stopped (failed)
- **Raw combinations:** 720
- **Unguarded:**
  - status.phase 'failed' is sticky: the early return to <Failed> unmounts SimulatorStream, the only writer of `status`, so after Restart (new epoch, fresh Attached) the pane still renders Failed
  - restarting with attach.kind 'failed' or status failed: Failed's own Restart button has no pending state (the toolbar's is disabled by canRestart), so repeated presses send several simulator.restart requests and bump epoch each time
  - restarting and not yet painted: the 'Reconnecting to X · It keeps running' banner and the 'Connecting to X' bezel overlay render together
  - restart accepted but the hub returns the same port and token: the [port, token] effect never fires onAttached, restarting stays true, the banner stays and the toolbar Restart stays disabled
  - host null covers not probed, probing and a probe that ended with no Snapshot (never retried by useHostSimulators): all render an empty div
  - `live` is decided in LiveSimulator and copied up by effects, then ANDed with device.state in the pane: for one render after the stream drops the toolbar controls are still enabled against a stream ref that is gone
- **Arrives asynchronously:** simulator.watch; simulator.attach items and end; stream status from connectSimulator; simulator.restart / boot / shutdown replies; simulator.sessionFeed (showing, driving)
- **Traced bug (not run):** Reachable in code: with the attach still up, let the stream exhaust its five retries (connection.ts RETRY_MS) so status.phase becomes 'failed'. LiveSimulator returns <Failed>, which unmounts SimulatorStream. Press Restart: usePaneActions.restart bumps epoch, useAttach re-attaches and stays 'attached', onAttached clears restarting, but `status` still holds phase 'failed' (nothing resets it), so LiveSimulator.tsx:135 keeps returning Failed and the stream never mounts again. Only a remount (another device, or the device leaving Booted) recovers. Not run in the app.
- **Tests:** none found for SimulatorPane or LiveSimulator (simulator/ui/Toolbar.test.tsx and simulator/model.test.ts cover the picker and model)

### 14-10 · Simulator live stream and input (connection behind the canvas)

**Medium** · temporal · size L · sequence-in-flags, product-of-flags

- **Component:** `connectSimulator / SimulatorStream`
- **Where:** `apps/desktop/src/renderer/features/simulator/connection.ts:27`, `apps/desktop/src/renderer/features/simulator/connection.ts:111`, `apps/desktop/src/renderer/features/simulator/connection.ts:134`, `apps/desktop/src/renderer/features/simulator/connection.ts:143`, `apps/desktop/src/renderer/features/simulator/connection.ts:154`
- **Decided by:**
  - `status.phase` (closure): connecting|live|reconnecting|failed
  - `attempt / retry` (closure counter and timer): 0..5 × null|pending
  - `generation` (closure counter guarding callbacks): current|stale
  - `admitted` (closure): false|true
  - `inputUnavailable` (closure): false|true
  - `status.stalled` (closure, three writers): false|true
  - `format` (closure): avcc|mjpeg|annexb
  - `disposed` (closure): false|true
- **Intended states:** connecting, live, live, input stalled, reconnecting (retry n), failed, disposed
- **Raw combinations:** 192
- **Unguarded:**
  - decoderFailed and the demuxer's 'invalid' branch call dropped() with no generation check (end, closed and message all check `mine`): a late failure from a decoder already torn down tears down the new connection and spends a retry
  - `stalled` is cleared by open(), set by config/barrier messages in any phase and by the tick only while live: 'connecting' or 'reconnecting' with stalled true is reachable and then frozen until live
  - no view reads status.stalled: 'input isn't reaching the Simulator' is computed and reported but never rendered (SimulatorStream keeps only `phase`)
  - phase 'failed' ends retries until reconnect(); the handle exposes reconnect but no caller uses it, so failed is terminal for the UI (see 14-9)
- **Arrives asynchronously:** video stream bytes and end; input socket open/message/closed; decoder failures; retry timers; 500 ms liveness tick
- **Tests:** none found for connection.ts (simulator/liveness.test.ts covers barrierWatch only)

## Desktop App · accept

### 01-1 · Review → Accept split button and its popover

**High** · temporal · size M · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `SessionAccept / AcceptPanel / useAcceptPanel`
- **Where:** `apps/desktop/src/renderer/features/accept/ui/useAcceptPanel.ts:69`, `apps/desktop/src/renderer/features/accept/ui/useAcceptPanel.ts:119-133`, `apps/desktop/src/renderer/features/accept/ui/useAcceptPanel.ts:165-166`, `apps/desktop/src/renderer/features/accept/ui/useAcceptPanel.ts:194-210`, `apps/desktop/src/renderer/features/accept/ui/useAcceptPanel.ts:229`
- **Decided by:**
  - `plan` (useFetched(fetchPlan) local state): loading|ready|failed
  - `draft` (useFetched(fetchDraft) local state): loading|ready|failed
  - `run` (module-level `runs` zustand store keyed host/session/turn (outlives the popover)): idle|running(step)|failed(step,progress)|done
  - `fields` (edits local state ?? draft): null|set
  - `choice` (branchEdit local state ?? default from plan+settings): null|current|create
  - `end` (derived from plan, choice, pulls store): null|pull|push|commit
  - `open/chosen` (SessionAccept useState pair): closed|open with snapshot of Turns
- **Intended states:** reading the turns, plan failed, drafting message, ready to submit, running step N, step failed (retry), done
- **Raw combinations:** 864
- **Unguarded:**
  - plan ready + draft failed: the message well shows the failure text in subtle (not error) colour, the footer shows a permanently disabled submit (fields === null so request() is null) and nothing offers a retry or a hand-written message
  - run running/failed + plan loading: `runs` survives closing the popover but plan/draft/edits are local, so reopening mid-run shows 'Reading the turns…' with no footer or step label; a failed run shows its alert line with no 'Try again' until the plan reloads, and with plan failed it shows two error lines and no way to retry
  - run failed + edits made after reopening: the retry resumes from run.progress but with freshly defaulted fields/branch choice (edits and branchEdit were lost with the unmount)
  - run done + ⌘↵ on the panel: the keydown handler still calls submit(), which only guards `running`, so it starts runAccept again from NO_PROGRESS for an already-accepted Turn
  - action working (primary disabled) + pending.length > 1: the chevron's 'Accept through turn N' items stay enabled and open the panel while the session works; action paused: the same items skip the 'despite N critical' wording
- **Arrives asynchronously:** acceptPlan RPC; acceptDraft RPC (Harness drafts the message); runAccept steps (AcceptTurns, push, open pull request); session feed changing pending Turns under the open popover; pulls store repo access
- **Tests:** features/accept/ui/useAcceptPanel.test.ts, features/accept/model/model.test.ts

## Desktop App · editor-inline

### 04-5 · Editor -> inline chat card (Cmd-I: Edit or ask, proposal, Accept / Reject)

**High** · derived · size M · split-decision, product-of-flags

- **Component:** `Card (Footer, onKeys, Proposed) + InlineLayers + cm card decorations`
- **Where:** `apps/desktop/src/renderer/features/editor-inline/ui/Card.tsx:81`, `apps/desktop/src/renderer/features/editor-inline/ui/Card.tsx:124`, `apps/desktop/src/renderer/features/editor-inline/ui/Card.tsx:152`, `apps/desktop/src/renderer/features/editor-inline/ui/Card.tsx:162`, `apps/desktop/src/renderer/features/editor-inline/ui/Card.tsx:183`
- **Decided by:**
  - `session.phase.kind` (cards store (zustand)): draft|running|proposed|failed|stale
  - `card.proposal (CodeMirror cardField)` (editor state; reset to null by any doc change): null|replacements
  - `isInlineHarness(session.harness)` (cards store; the Harness chip stays enabled outside running/proposed): true|false
  - `unsupported` (prop from InlineLayers: hasCapability(host,'inline.propose')): null|message
- **Intended states:** draft, draft in a Harness that can't edit inline, unsupported Host, running, proposed (diff shown), answer, failed, stale
- **Raw combinations:** 40
- **Unguarded:**
  - phase=proposed in the store while the editor's card.proposal is null (the buffer was edited or undone after the proposal landed): the footer still reads '1 change +2 -1 · Thought for 4s' with Accept, the inline diff is gone, and Accept does nothing
  - phase=failed or stale with a Harness that can't edit inline (picked in the chip after the failure): the Notice offers 'Ask again' and Enter both call submitCard, which returns without doing anything; the 'doesn't support inline edits' footer only exists for draft
  - phase=failed or stale with unsupported set: the 'Ask again' button submits, while Enter is blocked by `unsupported === null`; the button and the key handler decide from different conditions
  - Footer, elsewhere() and onKeys each re-derive the same case split from phase, unsupported and harness
- **Arrives asynchronously:** inline.propose deltas, proposal and failure; doc changes in the editor (typing, undo, agent writes); Host capabilities
- **Traced bug (not run):** Get a proposal, then type anywhere in that file (or undo): the cardField maps the card with `proposal: null` and a new version (editor-inline/cm/state.ts:44-55), so decorations.ts:198 draws no diff, but nothing moves the store's phase off 'proposed' ('stale' is only produced when a running request lands). Card.tsx:81-137 keeps the proposal footer; Accept and Cmd-Enter call acceptCardProposal, which returns false because card.proposal is null (editor-inline/actions.ts:128), so the click is silently lost.
- **Tests:** apps/desktop/src/renderer/features/editor-inline/ui/Card.test.tsx, apps/desktop/src/renderer/features/editor-inline/cm/state.test.ts

## Desktop App · extensions

### 06-10 · Settings → Extensions: a Host's card, Pair an extension and the one-time reveal

**High** · temporal · size M · split-decision, sequence-in-flags, product-of-flags

- **Component:** `HostSection / HostPairings / useExtensions`
- **Where:** `apps/desktop/src/renderer/features/extensions/ui/ExtensionsPage.tsx:92`, `apps/desktop/src/renderer/features/extensions/ui/ExtensionsPage.tsx:93`, `apps/desktop/src/renderer/features/extensions/ui/ExtensionsPage.tsx:96`, `apps/desktop/src/renderer/features/extensions/ui/ExtensionsPage.tsx:109`, `apps/desktop/src/renderer/features/extensions/ui/ExtensionsPage.tsx:163`
- **Decided by:**
  - `host.status.state` (useApp hosts (HostSection)): connected|reconnecting|offline|needs-attention
  - `capabilities.includes('extensions')` (useApp hosts): true|false
  - `state.kind` (useExtensions useState): loading|failed|ready
  - `panel.kind` (HostPairings useState): closed|form|paired
  - `PairForm busy` (useState): true|false
- **Intended states:** not connected, Daemon too old, asking, list failed, no pairings, pairings, pair form, pairing in flight, token revealed
- **Raw combinations:** 144
- **Unguarded:**
  - panel=paired and the Host leaves 'connected': HostSection swaps HostPairings for the not-connected card, unmounting it; the token shown 'this once' is gone and the remount opens with the panel closed
  - pair in flight and the Host drops: the form unmounts; if the Host did pair, the reveal never shows and the Pairing appears on reconnect with no string
  - panel=form and the Host drops: the name and Grant drafts are discarded
  - state=failed: the message shows with no retry; load runs only from the mount effect
- **Arrives asynchronously:** extensions.list; extensions.pair; extensions.revoke; Connection State
- **Traced bug (not run):** With the reveal showing, a reconnect blip (state 'reconnecting') makes HostSection return the LineCard (ExtensionsPage.tsx:174-181), unmounting HostPairings and its panel state (line 93); after reconnect the Pairing is listed but its pairing string cannot be shown again, so it must be revoked and paired again.
- **Tests:** extensions/ui/ExtensionsPage.test.tsx (pair, reveal, revoke, refused revoke, QR too long); none with the Host's Connection State changing

## Desktop App · settings

### 12-11 · Settings → Editor → Tab completion → Model well (download, status line, meter, Remove, model folder)

**Medium** · derived · size M · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `ManagedModel`
- **Where:** `apps/desktop/src/renderer/features/settings/editor/ManagedModel.tsx:175`, `apps/desktop/src/renderer/features/settings/editor/ManagedModel.tsx:184`, `apps/desktop/src/renderer/features/settings/editor/ManagedModel.tsx:197`, `apps/desktop/src/renderer/features/settings/editor/ManagedModel.tsx:257`, `apps/desktop/src/renderer/features/settings/editor/ManagedModel.tsx:280`
- **Decided by:**
  - `status` (usePrediction store (managed watch, else the last inspection)): null|Unsupported|Absent|Downloading|Verifying|Stopped|Starting|Serving|Backoff|Failed
  - `connected` (prop): true|false
  - `busy` (useState, shared by every action): true|false
  - `error` (useState): null|message
- **Intended states:** offline, checking, one state per ManagedServerStatus phase (already an exhaustive Match in describe()), acting, action failed
- **Raw combinations:** 80
- **Unguarded:**
  - !connected with a kept status (the watch stops, the store keeps the last value): the line says '<machine> is offline' while the meter or download progress bar and enabled Cancel / 'Remove downloaded model' buttons still draw from the stale phase; only the primary button checks connected
  - error !== null beside a status that has since recovered (Serving): the alert stays until the next action starts
  - busy is one flag for setup, cancel, remove, folder save and model choice: during a folder save the Cancel of a running download is disabled, and choose() runs saveFolder's run() inside its own, so busy clears while the inner save is still in flight
  - the folder field is re-seeded from preferences.modelsDir by an effect: a save that fails leaves the typed folder in the field with an error, and the next preferences change overwrites what the user typed
- **Arrives asynchronously:** managed status watch; managedAction and setHostPreferences replies; prediction.modelsDir.choose dialog
- **Tests:** none found (no *.test under apps/desktop/src names managed-status)

### 12-12 · Settings → Editor → Tab completion card (switch, behaviour rows, placement, own model server)

**Medium** · temporal · size M · product-of-flags, sequence-in-flags

- **Component:** `TabCompletion / EditPredictionRows / EndpointForm`
- **Where:** `apps/desktop/src/renderer/features/settings/editor/TabCompletion.tsx:159`, `apps/desktop/src/renderer/features/settings/editor/TabCompletion.tsx:161`, `apps/desktop/src/renderer/features/settings/editor/TabCompletion.tsx:197`, `apps/desktop/src/renderer/features/settings/editor/TabCompletion.tsx:252`, `apps/desktop/src/renderer/features/settings/editor/TabCompletion.tsx:303`
- **Decided by:**
  - `state.loaded` (prediction store (enabled flag and client endpoints read)): true|false
  - `state.preferences[hostKey]` (prediction store, filled per Host by inspectPredictionHost): undefined (defaults shown)|loaded
  - `state.enabled` (prediction store): true|false
  - `error` (one useState slot in TabCompletion written by load, inspect, enable, placement and behaviour rows): null|message
  - `saving` (useState in EndpointForm (Add only)): true|false
- **Intended states:** loading, off (dimmed), on, saving, a failure
- **Raw combinations:** 32
- **Unguarded:**
  - a Host's preferences not loaded (state.preferences[key] undefined) while the rows are interactive: Display, Aggressiveness, Off-in chips and the placement selects show DEFAULT_PREDICTION_PREFERENCES, and a change writes {...defaults, ...patch} to that Host; `loaded` only gates the main switch and 'Add language', and it means the enabled flag was read, not the preferences
  - !state.enabled only dims the body (opacity): every control under it still writes
  - one error slot: a behaviour-row success calls onError(null) and clears an unrelated load or inspect failure; a later inspect failure replaces a save failure
  - EndpointForm: Remove is not blocked by saving and both build from the `endpoints` prop of the render they ran in, so Remove during an Add (or two Removes) overwrites the other write
  - scope names a Host that left `hosts`: the picker's value matches no option, the well shows the raw Host key as the machine and reads 'offline'
- **Arrives asynchronously:** prediction.enabled.get / clientEndpoints.get; per-Host preferences and inspection; prediction.settings.set replies; prediction.resources.get
- **Traced bug (not run):** Before inspectPredictionHost answers for a Host (or after it failed), changing Display or Aggressiveness writes that Host's preferences as defaults plus the patch: EditPredictionRows.set → setPreferencesEverywhere → setHostPreferences builds `{...preferencesOf(hostKey), ...patch}` (editor/prediction/store.ts:229-233) and preferencesOf falls back to DEFAULT_PREDICTION_PREFERENCES while state.preferences[hostKey] is undefined (store.ts:78), which replaces the stored placement, model, models folder, endpoints and Off-in list. The segmented controls carry no disabled (EditPredictionRows.tsx:87-102).
- **Tests:** features/settings/editor/EditPredictionRows.test.tsx, placementRows.test.ts; none found for TabCompletion or EndpointForm

### 12-15 · Settings → Memory: the Host's shared-memory switch, its notice, and the Memory files navigator

**Medium** · derived · size L · product-of-flags, split-decision, sibling-conditionals

- **Component:** `HostMemory / HostNotice / Navigator`
- **Where:** `apps/desktop/src/renderer/features/settings/memory/MemoryPage.tsx:43`, `apps/desktop/src/renderer/features/settings/memory/MemoryPage.tsx:52`, `apps/desktop/src/renderer/features/settings/memory/MemoryPage.tsx:65`, `apps/desktop/src/renderer/features/settings/memory/MemoryPage.tsx:72`, `apps/desktop/src/renderer/features/settings/memory/MemoryPage.tsx:79`
- **Decided by:**
  - `connected` (pickable(host)): true|false
  - `supported` (Host capabilities): true|false
  - `denied` (deniedEpoch === epoch (useState)): true|false
  - `access.standing` (useUserAccess feed): undefined|held|other
  - `value` (useMemoryRead(memory.enabled), keyed by epoch and refresh): loading|failed|off|on
  - `last` (useMemoryRead's retained read): null|value
  - `busy` (useState around memory.setEnabled): true|false
  - `failure` (useState): null|message
- **Intended states:** refused, offline with the last view, offline with nothing, older Daemon, checking access, no access, reading the setting, read failed, off, on (files shown), saving
- **Raw combinations:** 768
- **Unguarded:**
  - three places decide the same region from overlapping inputs: `allowed`, `enabled` (which mounts the Memory files card) and HostNotice's chain; nothing ties them, e.g. !connected with last !== true shows 'Only the last loaded view is available' with no view under it
  - connected and the setting is being re-read (refresh bumped): value is loading, so enabled is false and the Memory files card unmounts with the Navigator's query, sort and picked lesson, then mounts fresh when the read lands
  - failure !== null beside a HostNotice alert: a write failure and a read failure show as two alerts, and 'Open hosts' appears only for !connected or denied
  - busy does not stop Navigator reads or a Retry, and a Retry inside it bumps the same refresh counter the switch uses
  - Navigator: a search result whose lessons all fall outside the two scope groups renders nothing, neither rows nor the empty line
- **Arrives asynchronously:** memory.enabled read; memory.setEnabled reply; user access feed; Host Connection State and epoch; memory.search / memory.preview / memory.read
- **Traced bug (not run):** Retry on a failed list, preview or lesson read resets the whole navigator: Navigator passes HostMemory's refetch as `retry` (Navigator.tsx:320, :340, :354; MemoryPage.tsx:176), refetch bumps `refresh` (MemoryPage.tsx:79-82), the setting's read key changes so `value` is loading and `known` false (reads.ts:56-57, MemoryPage.tsx:70), `enabled` turns false while connected (MemoryPage.tsx:72-73) and `{enabled && …}` unmounts the Memory files card (MemoryPage.tsx:146); it remounts with the search text cleared and MEMORY.md picked instead of the lesson that was retried.
- **Tests:** features/settings/memory/MemoryPage.test.tsx

### 12-8 · Settings → Editor: Editing card (Format on save), Download language tools automatically, Advanced

**Medium** · temporal · size M · product-of-flags, sequence-in-flags, sibling-conditionals

- **Component:** `useRecord (with Preferences, Sections in Advanced)`
- **Where:** `apps/desktop/src/renderer/features/settings/editor/hooks.ts:21`, `apps/desktop/src/renderer/features/settings/editor/hooks.ts:41`, `apps/desktop/src/renderer/features/settings/editor/hooks.ts:50`, `apps/desktop/src/renderer/features/settings/editor/Advanced.tsx:38`, `apps/desktop/src/renderer/features/settings/editor/Advanced.tsx:43`
- **Decided by:**
  - `record` (useState in useRecord): null|SettingsRecord
  - `failed` (useState in useRecord (read failure and write failure share it)): true|false
  - `update in flight` (not held anywhere; update() closes over the record it started from): none|one|several
- **Intended states:** reading, ready, read failed, saving, save failed
- **Raw combinations:** 8
- **Unguarded:**
  - record === null && failed (the read failed): Advanced says 'Couldn't read or save … Try again' while every row's disabled reason still says 'Reading <host>'s language settings…'; nothing retries, since the effect only reruns when api, hostKey or scope change
  - record === null && !failed is both 'reading' and 'nothing to read' (api undefined or scope null): the controls sit disabled with no end
  - two updates before the first reply (Format on save then Download automatically, or two Advanced edits): both build on the same record and revision, the second fails the revision check and sets failed, so the card says it couldn't save although the first change saved; record is non-null and failed stays true until a later save succeeds
  - a save fails: failed && record !== null keeps the controls enabled under 'Couldn't read or save', and the same words cover a read that never happened
- **Arrives asynchronously:** languages settings read (readRecord); revision-checked update (updateRecord)
- **Tests:** features/settings/editor/EditorSettings.test.tsx

### 12-9 · Settings → Editor → Advanced: Custom language servers and Executable overrides forms

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `CustomServers / Overrides (under Advanced's Sections)`
- **Where:** `apps/desktop/src/renderer/features/settings/editor/CustomServers.tsx:98`, `apps/desktop/src/renderer/features/settings/editor/CustomServers.tsx:108`, `apps/desktop/src/renderer/features/settings/editor/CustomServers.tsx:118`, `apps/desktop/src/renderer/features/settings/editor/CustomServers.tsx:154`, `apps/desktop/src/renderer/features/settings/editor/Overrides.tsx:35`
- **Decided by:**
  - `draft` (useState in CustomServers / Overrides): empty|typed
  - `editing` (useState<string | null> in CustomServers): null|server id
  - `error` (useState): ''|message
  - `servers / host / disabled` (props from the picked Host's record (changes when the Host picker changes)): the Host the draft was started on|another Host
- **Intended states:** new server (empty), new server (typed), editing an existing server, invalid (error shown), reading (disabled)
- **Raw combinations:** 16
- **Unguarded:**
  - editing a server of Host A, then the Languages card's Host picker moves to Host B: Advanced, Sections and CustomServers carry no key by Host, so draft and editing survive; the well still says 'Edit <id>' / 'Save server' and Save writes A's server into B's settings
  - editing !== null and that server is removed with its Remove row: the form still says 'Save server' for an id that no longer exists and Save adds it back
  - error stays after the fields change; it only clears on a successful save, Cancel or picking Edit again
  - Overrides: a typed draft (provider id, executable, private environment) likewise follows the picker to another Host
- **Arrives asynchronously:** the picked Host's record reloading after a Host change (the form is disabled only while it reads)
- **Traced bug (not run):** Open Advanced, press Edit on a custom server of Host A, pick Host B in the Languages card's picker, press 'Save server': CustomServers' state is not reset (no key on Advanced/Sections/CustomServers; EditorSettings.tsx:179-191, Advanced.tsx:95, Advanced.tsx:48), so `next` is built from B's servers plus A's draft and onChange updates B's Host-scope record (CustomServers.tsx:118-120, Advanced.tsx:52).
- **Tests:** features/settings/editor/EditorSettings.test.tsx mentions the custom servers card; none found for a Host change mid-edit

### 13-1 · Settings -> Usage (Plan limits, Tokens card)

**Medium** · derived · size S · product-of-flags, sibling-conditionals, split-decision

- **Component:** `UsagePage / TokensCard (useUsage)`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/UsagePage.tsx:271`, `apps/desktop/src/renderer/features/settings/ui/UsagePage.tsx:301`, `apps/desktop/src/renderer/features/settings/ui/UsagePage.tsx:176-181`, `apps/desktop/src/renderer/features/settings/ui/UsageTokens.tsx:149`, `apps/desktop/src/renderer/features/settings/ui/UsageTokens.tsx:173-184`
- **Decided by:**
  - `data.hostCount` (useUsage(days): connected Hosts with the usage capability): 0|>0
  - `data.loading` (useUsage(days) (computed in useUsage.ts, never read by UsagePage)): true|false
  - `usage.query result per Host` (useUsage: a failed query is stored as []): pending|answered|failed
  - `scope.indexing` (useUsage / usage.watch): true|false
  - `summary.tokens === 0 (empty)` (usageSummary(scope.buckets)): true|false
  - `rows.length === 0` (limitRows() in PlanLimits): true|false
- **Intended states:** no host reports usage, loading, indexing, empty range, figures + chart + table, query failed
- **Raw combinations:** 48
- **Unguarded:**
  - hostCount>0, first usage.query pending, indexing=false: buckets are {} so TokensCard renders 'No tokens in the last 30 days on this host' and PlanLimits 'No plan limits reported yet' as if answered
  - range changed 30 -> 90 while the new query is pending: the old 30-day buckets are summarised under the '90 days' control and footer until the answer lands (loading is true but unread)
  - usage.query refused on a Host: its buckets become [] and the card says 'No tokens…' instead of an error
  - indexing=true and tokens>0: 'Indexing usage…' and the figures both show (intended); indexing=true and empty: only the indexing line; the four cells are spread over two nested ternaries rather than one switch
- **Arrives asynchronously:** usage.query per Host; usage.watch feed (indexing, plan limits)
- **Traced bug (not run):** Open Settings -> Usage with a connected Host: until usage.query answers, UsagePage.tsx:301 passes hostCount>0 and TokensCard (UsageTokens.tsx:178-183) shows 'No tokens in the last 30 days on this host'; useUsage returns loading=true for exactly this window but UsagePage never reads it. Same on every range change, with the previous range's figures.
- **Tests:** ui/UsagePage.test.tsx, ui/UsageTokens.test.tsx (cover indexing and empty; no test for the pending or failed query)

### 13-2 · Settings -> Product telemetry: each Host's row (Where it goes, Installation IDs)

**Medium** · temporal · size M · sequence-in-flags

- **Component:** `useTelemetryHosts / loadHostTelemetry / askHosts`
- **Where:** `apps/desktop/src/renderer/features/settings/telemetry/data.ts:21-42`, `apps/desktop/src/renderer/features/settings/telemetry/data.ts:73-81`, `apps/desktop/src/renderer/features/settings/telemetry/data.ts:115-132`, `apps/desktop/src/renderer/features/settings/telemetry/data.ts:139-146`, `apps/desktop/src/renderer/features/settings/telemetry/hostSync.ts:58`
- **Decided by:**
  - `store[hostKey].kind` (module zustand store in data.ts): loading|offline|reconnecting|needs-attention|older-daemon|failed|ready
  - `host.status.state + epoch` (useApp(s => s.hosts)): connected|reconnecting|offline|needs-attention (x epoch)
  - `asked[hostKey]` (module Map in data.ts, cleared on page mount): unset|state+epoch key
  - `in-flight loadHostTelemetry / reloadStatus` (three telemetry RPCs, unkeyed by epoch): none|pending
  - `reconciled` (module Set in hostSync.ts): key absent|present
- **Intended states:** asking, offline, reconnecting, needs attention, older Daemon, failed, ready
- **Raw combinations:** 56
- **Unguarded:**
  - Host leaves 'connected' while loadHostTelemetry is pending: askHosts marks 'reconnecting'/'offline', then the late answer overwrites it with 'failed' (ERROR, 'Couldn't read …') or 'ready' (a sending node for a Host that is gone); asked already holds the new key so nothing corrects it until the next state or epoch change
  - two loads for one Host (page's askHosts and hostSync.write's loadHostTelemetry after a consent write) resolve out of order: the older status wins
  - resetInstallationIds reads store state after the await and writes ids onto whatever kind is there only if 'ready'; a Host that reconnected meanwhile keeps old ids until its reload lands
  - page closed and reopened: asked.clear() re-asks, but answers from the previous mount still land in the shared store
- **Arrives asynchronously:** telemetry.status / telemetry.lastReport / telemetry.installationIds per Host; Connection State changes; telemetry.setHostSetting writes from useConsentAction and ProductTelemetryPublisher
- **Traced bug (not run):** With the page open and a Host's three reads pending, drop the Host: data.ts:125 marks it 'reconnecting', then data.ts:30-41 marks 'failed' or 'ready' from the stale answer with no epoch check, so the row reads ERROR / a report hour instead of RECONNECTING until it reconnects.
- **Tests:** telemetry/TelemetryPage.test.tsx, telemetry/hostSync.test.tsx (states and reconcile covered; no out-of-order or disconnect-while-loading case)

### 13-4 · Settings -> Polaris accounts -> Add account

**Medium** · temporal · size M · product-of-flags, sequence-in-flags, sibling-conditionals

- **Component:** `PolarisAccountsPage Body / AddPolarisAccount`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/PolarisAccountsPage.tsx:225-241`, `apps/desktop/src/renderer/features/settings/ui/AddPolarisAccount.tsx:105-114`, `apps/desktop/src/renderer/features/settings/ui/AddPolarisAccount.tsx:123-128`, `apps/desktop/src/renderer/features/settings/ui/AddPolarisAccount.tsx:174-193`
- **Decided by:**
  - `adding` (useState in Body): true|false
  - `counted vs view.accounts.length` (useState compared during render): equal|grew|shrank
  - `view.signIn` (usePolarisAccounts() feed from main): null|browser|device|device with failure
  - `view.failure` (usePolarisAccounts()): null|{server,message}
  - `own` (useState in AddPolarisAccount): true|false
  - `draft` (useState): empty|url
- **Intended states:** closed, choosing server, waiting for browser, showing device code, device code failed, sign-in failed, account added -> closed
- **Raw combinations:** 192
- **Unguarded:**
  - own=false and a status line exists (waiting for browser, or view.failure): the line renders inside the 'Use your own server' choice (line 175, not gated on own) and again as the paragraph under the group (line 189)
  - sign-in started on Polaris Cloud, then 'Use your own server' picked: the 'Waiting for GitHub in your browser' line now sits only under the own-server choice and the URL field is editable for a flow that already started
  - device flow failed (signIn.failure set) with signIn still non-null: busy=true keeps both start buttons disabled; Cancel, the only way out, also closes the card
  - 'Sign in again' on a signed-out Account: success does not grow accounts.length, so the 'just added closes Add account' rule never fires and the card stays open idle
  - an Account removed while Add account is open and another added in the same view update: count unchanged, card stays
  - Cancel: adding=false at once, but showAdd stays true until main clears signIn, so the card stays up if the cancel is refused
- **Arrives asynchronously:** accounts feed (signIn, failure, accounts); accounts.signIn.start / .device / .cancel
- **Traced bug (not run):** Add account -> Sign in with GitHub on Polaris Cloud (own=false): statusLine returns the waiting line and AddPolarisAccount.tsx:175 and :189-193 both render it, so the text shows twice, once under the unselected 'Use your own server'. Same for 'Couldn't sign in: …'.
- **Tests:** ui/PolarisAccountsPage.test.tsx (start, device code, closes on a new Account; the failure and waiting lines are not asserted)

### 13-5 · Harness sign-in terminal on Settings -> Harnesses (Readiness) and Settings -> Reviewer (host rows)

**Medium** · temporal · size M · product-of-flags, split-decision, sequence-in-flags

- **Component:** `ReadinessCard / ReviewerCard + HostLine`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/HarnessesPage.tsx:240`, `apps/desktop/src/renderer/features/settings/ui/HarnessesPage.tsx:174-197`, `apps/desktop/src/renderer/features/settings/ui/HarnessesPage.tsx:257-273`, `apps/desktop/src/renderer/features/settings/ui/ReviewerPage.tsx:400`, `apps/desktop/src/renderer/features/settings/ui/ReviewerPage.tsx:214`
- **Decided by:**
  - `signingIn` (useState: a SignIn snapshot (Harnesses) or a hostKey (Reviewer)): null|set
  - `row.action` (useHostProbes() -> harnessGroups / reviewerHostRows): null|sign-in|setup-guide
  - `row.ready` (useHostProbes()): true|false
  - `host away` (probe.kind not reported/checking): true|false
  - `terminal status` (HarnessTerminal internal): opening|live|exited|failed
- **Intended states:** no sign-in needed, sign-in offered, terminal open, signed in -> probe refreshed -> closed
- **Raw combinations:** 96
- **Unguarded:**
  - Reviewer: signingIn=hostKey while the row's action stops being sign-in (Harness changed, row became ready by another probe): the terminal unmounts without onDone, signingIn stays set, and the terminal remounts and re-runs the sign-in command by itself the next time that row needs sign-in
  - Harnesses: signingIn holds a snapshot of argv/host; the cell can turn ready or its Host go away while the terminal well for it stays open, and aria-pressed has no cell to sit on
  - the two pages run the same flow by different rules: Harnesses keeps the terminal after exit until Close, Reviewer closes it on exit (onExit = onDone) so the command's last output is never seen
  - Reviewer keys signingIn by Host only: a second Host's 'Sign in in terminal' silently closes the first Host's running terminal
- **Arrives asynchronously:** Host probes (useHostProbes refresh); terminal exit; reviewer settings saved on each Host
- **Traced bug (not run):** Settings -> Reviewer: click 'Sign in in terminal' on a Host, then pick another Harness that is ready there: ReviewerPage.tsx:232 drops the terminal (HarnessTerminal's cleanup closes it without calling onClose) and signingIn stays that hostKey; pick the first Harness again and the terminal reopens and runs the sign-in argv without a click.
- **Tests:** ui/ReadinessCard.test.tsx (one test: each cell's button runs its command); ui/ReviewerPage.test.tsx has no sign-in test

### 13-6 · Settings -> Sessions -> Archive dormant sessions (per-Host select)

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `HostAutoArchive`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/AutoArchive.tsx:33-44`, `apps/desktop/src/renderer/features/settings/ui/AutoArchive.tsx:46-58`, `apps/desktop/src/renderer/features/settings/ui/AutoArchive.tsx:71-79`
- **Decided by:**
  - `afterDays` (useState): undefined (unread)|null (never)|number
  - `connected` (host.status.state): true|false
  - `load in flight / refused` (sessions.autoArchive, result dropped unless ok): none|pending|refused
  - `save in flight` (sessions.setAutoArchive): none|pending
- **Intended states:** loading, value, saving (shown at once), save refused -> reloaded, offline, read failed
- **Raw combinations:** 36
- **Unguarded:**
  - read refused or timed out: afterDays stays undefined, so the select reads 'Loading…' and is disabled for good, with no reason and no retry
  - Host not connected when the card mounts: an offline row whose select says 'Loading…'
  - Host disconnects after a read: the select stays enabled on the offline row and a change is sent to a Host that cannot take it
  - reconnect triggers load() while a save is pending: the read (old value) can land after the optimistic set and before the save's answer, flipping the select back although the save then succeeds
  - two quick saves where the first is refused: its reload can land after the second's optimistic value
- **Arrives asynchronously:** sessions.autoArchive; sessions.setAutoArchive; Connection State
- **Traced bug (not run):** AutoArchive.tsx:36-40 only handles result.ok: when sessions.autoArchive is refused for a connected Host the row shows a disabled 'Loading…' select until the Host reconnects or the page is reopened.
- **Tests:** none found for this card (ui/SessionsPage.test.tsx does not cover a refused read)

### 13-9 · A Host's resources: Hosts -> Resources… and Settings -> Constellations -> Workers at once

**Medium** · derived · size M · split-decision, product-of-flags, sequence-in-flags

- **Component:** `useHostResources / HostResources / HostSlots`
- **Where:** `apps/desktop/src/renderer/features/settings/resources.ts:45-48`, `apps/desktop/src/renderer/features/settings/resources.ts:51-70`, `apps/desktop/src/renderer/features/settings/resources.ts:73-83`, `apps/desktop/src/renderer/features/settings/ui/HostResources.tsx:146`, `apps/desktop/src/renderer/features/settings/ui/ConstellationsPage.tsx:318-335`
- **Decided by:**
  - `state.kind` (useHostResources(hostKey)): loading|unavailable|loaded
  - `snapshot.workerCap` (loaded snapshot): null|cap
  - `open` (parent Workers in HostPage (decides to draw the Resources card)): true|false
  - `host.status.state === connected` (WorkersAtOnce parent): true|false
  - `get in flight (refetch on every feed change)` (client.get): none|pending
  - `mutation in flight` (run(): declare/remove/release): none|pending
- **Intended states:** reading, Daemon has no resources, resources listed, none on this Host, read failed
- **Raw combinations:** 96
- **Unguarded:**
  - HostResources returns null for both loading and unavailable, while the parent has already drawn the 'Resources' card: an empty titled card, and the unavailable reason is never shown
  - HostSlots tests 'cap === null' after 'loading': a failed read (unavailable, e.g. a timeout) and a Daemon without workers both say 'This daemon doesn't run workers'
  - a feed-triggered get pending when a mutation answers: the get's older snapshot lands last and undoes the mutation on screen (a removed resource is back) until the next feed change
  - after a failed refetch the state drops from loaded to unavailable, so the list vanishes instead of keeping the last good snapshot
  - WorkersAtOnce keeps caps reported by HostSlots in its own map through an effect; a Host that disconnects keeps its entry and is only filtered at read time
- **Arrives asynchronously:** host.resources.get; host.resources.declare / remove / release; hostModels[hostKey].resources feed
- **Tests:** ui/ConstellationsPage.test.tsx (slots and totals); none found for HostResources' unavailable or racing cases

### 14-4 · Settings → Usage (usage and Plan Limits per Host)

**Medium** · temporal · size M · product-of-flags, sequence-in-flags

- **Component:** `useUsage`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/useUsage.ts:75`, `apps/desktop/src/renderer/features/settings/ui/useUsage.ts:87`, `apps/desktop/src/renderer/features/settings/ui/useUsage.ts:96`, `apps/desktop/src/renderer/features/settings/ui/useUsage.ts:127`, `apps/desktop/src/renderer/features/settings/ui/useUsage.ts:201`
- **Decided by:**
  - `buckets[host]` (useState): absent|for another range|current
  - `queried` (useState string compared with `${days}|${hostKeys}`): stale|current
  - `indexing[host]` (useState, written by the query answer and by the usage feed): false|true
  - `changes` (useState counter that re-runs the query): n
  - `requery timer` (closure in effect): null|pending
  - `query result ok` (dropped: null view becomes []): ok|failed
- **Intended states:** loading, ready, ready and indexing, re-querying (keeps data), failed
- **Raw combinations:** 48
- **Unguarded:**
  - usage.query fails for a Host: `view === null` becomes `[]`, so the Host renders as having no usage; there is no failed state
  - range or Host set changes: `loading` is true while `buckets` still holds the previous range's rows; callers must remember not to draw them
  - a query that started before a UsageChanged{indexing:true} lands after it and writes indexing=false for that Host while the Daemon is still indexing (two writers, last one wins)
  - Promise.all over Hosts: one Host that never answers keeps `queried` stale, so every Host stays loading
- **Arrives asynchronously:** usage.query per Host; usage feed (PlanLimitChanged, PlanLimitRemoved, UsageChanged); codexBarStore changes; 5 s requery timer
- **Tests:** apps/desktop/src/renderer/features/settings/ui/UsagePage.test.tsx (not read)

### 12-10 · Settings → Editor → Languages card (rows, per-language switches, notice)

**Low** · temporal · size M · split-decision, product-of-flags, sequence-in-flags

- **Component:** `EditorSettings + useHostLanguages + useLanguageRecords + IntegrationRow`
- **Where:** `apps/desktop/src/renderer/features/settings/editor/EditorSettings.tsx:45`, `apps/desktop/src/renderer/features/settings/editor/EditorSettings.tsx:125`, `apps/desktop/src/renderer/features/settings/editor/EditorSettings.tsx:160`, `apps/desktop/src/renderer/features/settings/editor/hooks.ts:67`, `apps/desktop/src/renderer/features/settings/editor/hooks.ts:79`
- **Decided by:**
  - `facts.catalog` (useHostLanguages (picked Host)): null|catalog
  - `facts.failed` (useHostLanguages): true|false
  - `switches.records` (useLanguageRecords (hosts[0], a second independent read)): not read|read|read failed (kept as {})
  - `toggle in flight` (not held; toggle() is a bare async function): none|pending|rejected
- **Intended states:** no api, no Host picked, checking, couldn't read, rows with stored switches
- **Raw combinations:** 24
- **Unguarded:**
  - catalog loaded but the Language-scope records not read yet, or their read failed (the rejection is swallowed at hooks.ts:79): the rows show with every switch at rowEnabled's default and enabled, as if that were the stored value
  - a toggle whose write fails: toggle() rejects into `void`, the controlled switch simply stays where it was and nothing tells the user
  - a second toggle before the first reply writes from the same stale record (as in 12-8) and fails without a message
  - the feed's items callback throws on a bad item after the catalog loaded: outside load()'s catch, so failed never flips and stale availability stays
- **Arrives asynchronously:** languages.catalog reply; languages.host.state.watch feed; Language-scope record reads; record updates
- **Tests:** features/settings/editor/EditorSettings.test.tsx, model.test.ts

### 12-13 · Settings → Editor → Advanced → External images in Markdown previews (per Workspace)

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `WorkspaceImages`
- **Where:** `apps/desktop/src/renderer/features/settings/editor/MarkdownImages.tsx:44`, `apps/desktop/src/renderer/features/settings/editor/MarkdownImages.tsx:45`, `apps/desktop/src/renderer/features/settings/editor/MarkdownImages.tsx:66`, `apps/desktop/src/renderer/features/settings/editor/MarkdownImages.tsx:85`, `apps/desktop/src/renderer/features/settings/editor/MarkdownImages.tsx:93`
- **Decided by:**
  - `policy` (useState): null|LanguagePreviewPolicy
  - `failed` (useState (read and write failures share it)): true|false
  - `write in flight` (not held): none|pending
- **Intended states:** reading, ready, read failed, saving, save failed
- **Raw combinations:** 8
- **Unguarded:**
  - policy === null (reading, or the read failed): the select shows 'Ask before loading' as though it were the stored choice; a read failure leaves it there disabled, with no retry
  - two choices before the first reply: both send from the same policy; replies may land in either order and the select ends on whichever came last
  - a Host or Workspace change does not clear policy or failed: the effect reruns but the old Host's policy stays shown and editable until the new read lands, and a choice made in that window writes the old Host's policy object to the new hostKey
- **Arrives asynchronously:** languages.preview.policy.get; languages.preview.policy.set
- **Tests:** none found for this settings row (preview policy is tested in features/editor/markdown/preview.test.tsx and main/languages/bridge.test.ts)

### 12-14 · Settings → Keyboard: shortcut rows and the Rebind dialog

**Low** · temporal · size S · sequence-in-flags, product-of-flags, split-decision

- **Component:** `KeyboardPage / Recorder`
- **Where:** `apps/desktop/src/renderer/features/settings/keyboard/KeyboardPage.tsx:25`, `apps/desktop/src/renderer/features/settings/keyboard/KeyboardPage.tsx:36`, `apps/desktop/src/renderer/features/settings/keyboard/KeyboardPage.tsx:60`, `apps/desktop/src/renderer/features/settings/keyboard/Recorder.tsx:40`, `apps/desktop/src/renderer/features/settings/keyboard/Recorder.tsx:46`
- **Decided by:**
  - `recording` (useState in KeyboardPage): null|action
  - `saving (page)` (useState in KeyboardPage): true|false
  - `error (page)` (useState in KeyboardPage): null|message
  - `ready` (useState in Recorder (setKeybindingRecording reply)): true|false
  - `key` (useState in Recorder): null|chord
  - `error (dialog)` (useState in Recorder: start failure, unavailable chord and save failure share it): null|message
  - `saving (dialog)` (useState in Recorder, around the same save()): true|false
- **Intended states:** closed, preparing, couldn't start, waiting for a key, key recorded, key unavailable, saving, save failed
- **Raw combinations:** 64
- **Unguarded:**
  - recording could not start (reply false, or the call rejects): ready stays false, so the record button stays disabled on 'Preparing recorder…' while the line under it says 'Couldn’t start shortcut recording.'; there is no failed state and no retry
  - the same save is tracked twice: KeyboardPage.save sets its saving and error, Recorder.commit sets its own; a failed save shows in the dialog and in the page alert behind it, and the page alert stays after Cancel
  - the page error is only cleared by the next save: it outlives the dialog and a later successful recording start
  - Recorder's overrides prop is from the page render: Reset all or another save cannot run meanwhile only because both buttons read the page's saving, which the dialog's own saving duplicates
- **Arrives asynchronously:** setKeybindingRecording(true) reply; setKeybindings save reply
- **Traced bug (not run):** When setKeybindingRecording(true) resolves false or rejects, the dialog shows 'Preparing recorder…' on a disabled button and 'Couldn’t start shortcut recording.' at once, for as long as it is open (Recorder.tsx:52-57 set only the error; :131-136 pick the label from key and ready).
- **Tests:** features/settings/keyboard/KeyboardPage.test.tsx; none found for a failed recording start

### 12-16 · Settings → Memory → a lesson (view, Edit, Save, Forget, Reload lesson)

**Low** · temporal · size M · sequence-in-flags, product-of-flags, sibling-conditionals

- **Component:** `LessonEditor`
- **Where:** `apps/desktop/src/renderer/features/settings/memory/LessonDetail.tsx:92`, `apps/desktop/src/renderer/features/settings/memory/LessonDetail.tsx:101`, `apps/desktop/src/renderer/features/settings/memory/LessonDetail.tsx:106`, `apps/desktop/src/renderer/features/settings/memory/LessonDetail.tsx:112`, `apps/desktop/src/renderer/features/settings/memory/LessonDetail.tsx:139`
- **Decided by:**
  - `editing` (useState): true|false
  - `busy` (useState): true|false
  - `failure` (useState ({code, message}); `stale` is derived from four codes): null|stale (conflict, not-found, disabled, NotConnected)|other
  - `connected` (prop (HostMemory's `allowed`)): true|false
  - `writable` (prop (allowed && !busy of the Host switch)): true|false
- **Intended states:** viewing, editing, saving, forgetting, failed (may retry), stale (must reload), read-only (Host away)
- **Raw combinations:** 48
- **Unguarded:**
  - editing && !connected: the form is replaced by the read view (`editing && connected`), the typed title and body are hidden but kept, and the form returns with them when the Host reconnects, by then against a lesson that may have changed
  - stale && !connected: the alert shows but 'Reload lesson' does not (`stale && connected`), and Edit and Forget are disabled, so the pane has no action until the Host returns
  - a thrown request is recorded as NotConnected and treated as stale: Save and Forget lock until a reload even when the Host is connected and the lesson unchanged
  - busy during Forget is drawn by the read view (no 'Forgetting…' word; the confirm row is remounted by key={canWrite}), while busy during Save is drawn by the form
  - stale && editing: Save is disabled, Cancel leaves the stale alert, and the draft is discarded by the reload
- **Arrives asynchronously:** memory.revise / memory.forget replies; Host Connection State; the lesson re-read after a change
- **Tests:** features/settings/memory/MemoryPage.test.tsx (names 'Reload lesson')

### 13-10 · Settings -> Voice -> Deepgram key (per-Host row)

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `KeyRow / KeyField`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/VoicePage.tsx:100-122`, `apps/desktop/src/renderer/features/settings/ui/VoicePage.tsx:177-180`, `apps/desktop/src/renderer/features/settings/ui/VoicePage.tsx:205-209`, `apps/desktop/src/renderer/features/settings/ui/VoicePage.tsx:211-241`
- **Decided by:**
  - `unavailableLine(host)` (host status/capability): null|reason
  - `state.kind` (useVoiceKeys): loading|failed|ready
  - `settings.keySet` (Host answer): true|false
  - `replacing` (useState in KeyRow): true|false
  - `busy (removing)` (useState in KeyRow): true|false
  - `busy (saving)` (useState in KeyField): true|false
  - `error` (useState in KeyField): null|message
- **Intended states:** unavailable, asking, no key: paste field, key set, confirm remove, removing, replacing, saving, save refused
- **Raw combinations:** 192
- **Unguarded:**
  - removing=true and replacing=true: 'Replace' is not disabled while a removal is pending, so the paste field opens for a key that is being removed and a save races the removal
  - remove refused: setKey(null)'s IpcError is dropped; busy clears and the row looks as before with no reason
  - replacing=true survives the key being removed or set elsewhere (CLI): the next time keySet is true the row opens straight into the replace field
  - Cancel during a pending save unmounts KeyField; the save still lands and the row changes without the field
- **Arrives asynchronously:** voice key read per Host; set/remove key RPC; Connection State
- **Tests:** ui/VoicePage.test.tsx (save, refused save, remove, replace/cancel, offline); no remove-refused or overlap case

### 13-11 · Settings -> Sessions -> Hidden workspaces (row)

**Low** · temporal · size S · sequence-in-flags

- **Component:** `HiddenWorkspaces Row`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/HiddenWorkspaces.tsx:38-48`, `apps/desktop/src/renderer/features/settings/ui/HiddenWorkspaces.tsx:52-67`
- **Decided by:**
  - `busy` (useState): null|removing|unhiding
  - `removalBlocked(row)` (model): null|reason
  - `row.connected` (Host status): true|false
  - `confirm asking` (SettingsConfirmRow internal): true|false
- **Intended states:** idle, confirming removal, removing, unhiding, refused -> idle
- **Raw combinations:** 24
- **Unguarded:**
  - busy='unhiding': only Unhide is disabled; 'Remove workspace…' can still be confirmed, overwriting busy with 'removing' while the unhide is pending
  - then the unhide is refused: its handler sets busy=null although the removal is still in flight, re-enabling both actions
- **Arrives asynchronously:** SetWorkspaceHidden command; removeWorkspace
- **Tests:** ui/HiddenWorkspaces.test.tsx (remove, cancel, refused removal, unhide, offline)

### 13-12 · Settings -> GitHub accounts -> GitHub Enterprise -> Add a server

**Low** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `GitHubEnterprise / AddServerForm`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/GitHubEnterprise.tsx:90-101`, `apps/desktop/src/renderer/features/settings/ui/GitHubEnterprise.tsx:134-153`, `apps/desktop/src/renderer/features/settings/ui/GitHubEnterprise.tsx:160-163`, `apps/desktop/src/renderer/features/settings/ui/GitHubEnterprise.tsx:180-191`
- **Decided by:**
  - `adding` (useState): true|false
  - `servers.length` (view.hosts (feed)): 0|>0
  - `error` (useState): null|message
  - `github.hosts.add in flight` (implicit promise): none|pending
- **Intended states:** prompt line, card with servers, form, submitting, refused
- **Raw combinations:** 16
- **Unguarded:**
  - request pending: the form stays editable and 'Add server' enabled, so a second submit sends a duplicate add
  - error set, fields edited: the old refusal stays in the alert and on aria-invalid until the next answer
  - Cancel while pending unmounts the form; the add still lands and the server appears after the user backed out
- **Arrives asynchronously:** github.hosts.add; github accounts feed
- **Tests:** ui/GitHubPage.test.tsx (page-level; no pending or double-submit case found)

### 13-13 · Settings -> About -> Updates

**Low** · derived · size M · product-of-flags, sibling-conditionals

- **Component:** `AboutPage / Updates / UpdateRow`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/AboutPage.tsx:371-381`, `apps/desktop/src/renderer/features/settings/ui/AboutPage.tsx:389-393`, `apps/desktop/src/renderer/features/settings/ui/AboutPage.tsx:163-185`, `apps/desktop/src/renderer/features/settings/ui/AboutPage.tsx:234-257`, `apps/desktop/src/renderer/features/settings/ui/AboutPage.tsx:216-219`
- **Decided by:**
  - `view` (useUpdates store): null|AppUpdateView
  - `problem` (useUpdates store): null|message
  - `changing` (useUpdates store): true|false
  - `view.phase` (main's AppUpdateView): idle|checking|downloading|ready|failed|…
  - `row.action / row.spinner / row.progress` (appUpdateRow(view): three independent fields): null|check|restart|finder x bool x null|progress
  - `view.readyVersion` (AppUpdateView): null|version
  - `view.supported` (AppUpdateView): true|false
- **Intended states:** reading, could not read, up to date, checking, downloading, ready, failed, changing a setting
- **Raw combinations:** 8
- **Unguarded:**
  - view=null and problem set: the page is the error text alone, with no retry (the only 'Check now' lives inside the view branch)
  - view set and problem set: the update row (which has its own failed tone from view.phase) and a separate problem paragraph under the card can state two failures at once; problem from restart/finder persists until the next snapshot
  - the row is assembled from separate conditions (progress amount, spinner, Release notes on phase+readyVersion, action, bar) rather than one phase switch; phase 'ready' with readyVersion null shows Restart without Release notes
  - the card's 'Check now' is hidden when row.action==='check' and disabled on 'working', two separate derivations of the same phase
  - changing=true disables Channel and the automatic switch; it is cleared only after the awaited request returns (updates/store.ts changeSetting has no finally), so a rejected IPC call leaves both controls disabled
- **Arrives asynchronously:** updates.get; updates AppEvents; updates.check / setChannel / setAutomatic / restart / showInFinder
- **Tests:** ui/AboutPage.test.tsx

### 13-3 · Settings -> Product telemetry: Installation IDs reset and Last report copy

**Low** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `InstallationIds / LastReport`
- **Where:** `apps/desktop/src/renderer/features/settings/telemetry/TelemetryPage.tsx:115-130`, `apps/desktop/src/renderer/features/settings/telemetry/TelemetryPage.tsx:175-191`, `apps/desktop/src/renderer/features/settings/telemetry/TelemetryPage.tsx:204-218`
- **Decided by:**
  - `asking` (useState): true|false
  - `problem` (useState): null|message
  - `reset in flight` (implicit: the awaited resetInstallationIds promise): none|pending
  - `copied` (useState in LastReport): true|false
  - `picked` (latestReport(hosts)): null|report
- **Intended states:** idle, confirming, resetting, reset failed, copied (briefly)
- **Raw combinations:** 32
- **Unguarded:**
  - reset pending: asking is already false, so the card is back to idle with an enabled 'Reset IDs'; a second confirm runs a concurrent reset and whichever finishes last sets problem
  - problem set, then asking=true: the failure line is replaced by the confirm copy and returns on Cancel, although nothing was retried
  - copied=true never resets: status stays 'Copied' when a newer report replaces the JSON or the report changes from queued to sent
- **Arrives asynchronously:** telemetry.resetInstallationIds per Host; clipboard write; Host answers changing latestReport
- **Traced bug (not run):** Click Copy on Last report: TelemetryPage.tsx:130-133 sets copied and nothing clears it, so the card's status reads 'Copied' for the rest of the page's life, hiding 'Queued on …, not sent yet' / 'Exactly what left …' for every later report.
- **Tests:** telemetry/TelemetryPage.test.tsx (confirm, esc, reset and copy happy paths; no pending or failed reset)

### 13-7 · Settings -> Terminal -> Shell integration (per-Host switch)

**Low** · temporal · size M · sequence-in-flags, sibling-conditionals

- **Component:** `ShellIntegrationRow`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/TerminalPage.tsx:76-104`, `apps/desktop/src/renderer/features/settings/ui/TerminalPage.tsx:107-119`, `apps/desktop/src/renderer/features/settings/ui/TerminalPage.tsx:121-141`, `apps/desktop/src/renderer/features/settings/ui/TerminalPage.tsx:144-166`, `apps/desktop/src/renderer/features/settings/ui/TerminalPage.tsx:182-193`
- **Decided by:**
  - `read` (useState {key,state}; state only counts when key === readKey): null|stale key|current key
  - `state.kind` (derived HostSwitch): loading|value|value+refused|unsupported|unreadable
  - `connected` (host.status.state): true|false
  - `reads` (useState counter (Retry)): n
  - `confirmed` (useRef): null|true|false
  - `saves` (useRef counter): n
  - `pendingWrites[hostKey]` (module Map: active write plus one queued): idle|writing|writing+next
- **Intended states:** checking, on, off, saving, save refused (value shown as confirmed), unsupported, unreadable -> retry, offline
- **Raw combinations:** 40
- **Unguarded:**
  - connected=false and never read: the effect returns early, so state is 'loading' and an offline row says 'Checking…' indefinitely
  - connected=false after a read (same epoch): state stays 'value' and the switch stays live; a flip is shown at once and then refused
  - a save's optimistic setRead is keyed by the readKey of that render: Retry or a reconnect before the answer makes the refusal's setRead carry a stale key, so the refusal is dropped and the fresh read decides alone
  - confirmed is null after an unsupported/unreadable read, so a refused save falls back to '!on' as the confirmed value (a guess)
  - the switch and the Retry button are separate kind checks beside a fact built by a switch over the same union
- **Arrives asynchronously:** terminal.shellIntegration read; terminal.setShellIntegration writes (queued per Host across page mounts); Connection State / epoch
- **Tests:** ui/TerminalPage.test.tsx (11 tests: refusals, reconnect, rapid toggles, reopen during a write)

### 13-8 · Settings store: optimistic saves of Client Settings (Views, Product telemetry, Command completion, Appearance, Sessions, Harness defaults)

**Low** · temporal · size L · sequence-in-flags, product-of-flags

- **Component:** `settingsStore (connectSettings, saveViews, saveProductTelemetry, setCommandCompletion, setAppearance, setSessionPrefs, setSessionDefault)`
- **Where:** `apps/desktop/src/renderer/features/settings/store.ts:72-76`, `apps/desktop/src/renderer/features/settings/store.ts:84-126`, `apps/desktop/src/renderer/features/settings/store.ts:190-228`, `apps/desktop/src/renderer/features/settings/store.ts:231-254`, `apps/desktop/src/renderer/features/settings/store.ts:256-303`
- **Decided by:**
  - `store value` (settingsStore): default|optimistic|confirmed
  - `keybindingsRevision / viewsRevision / telemetryRevision` (module counters): n
  - `commandCompletionWrites / ConfirmedSeq / Confirmed` (module counters + last confirmed value): n|n|bool
  - `initial settings.get` (connectSettings): pending|landed|failed
  - `save request` (clientSettings.set / settings.set*): none|pending|ok|refused
  - `error` (useState in TerminalPage): null|message
  - `version !== ''` (settingsStore, used as 'loaded' by publishers and the notice): true|false
- **Intended states:** not loaded, loaded, changed locally (saving), saved, save refused -> reverted + reason
- **Raw combinations:** 72
- **Unguarded:**
  - three different protocols for one flow: revision counters (keybindings, views, telemetry), write/confirm sequence numbers with revert (command completion), and none at all (appearance, sessions, session defaults)
  - saveViews / saveProductTelemetry refused: the optimistic value stays in the store (no revert), so the page and title bar show a choice main does not hold; telemetry's error string is discarded by useConsentAction
  - setAppearance / setSessionPrefs / setSessionDefault: the request's result is ignored, a refusal is silent and the UI keeps the unsaved value
  - appearance or sessions changed (locally or by an AppEvent) before the initial settings.get lands: the get's answer overwrites it, because only keybindings, views and telemetry are revision-guarded
  - settings.get fails: version stays '', so 'loaded' is never true: the telemetry notice never shows and the Suggested Replies and Product telemetry publishers never run, with defaults on screen
  - useHostSessionDefaults: a settings.getSessionDefaults answer landing after setSessionDefault replaces the newer optimistic defaults for that Host
  - TerminalPage error: two overlapping setCommandCompletion calls resolving out of order leave the older refusal's message under a switch whose latest value saved
- **Arrives asynchronously:** settings.get; clientSettings.set; settings.setProductTelemetry / setAppearance / setSessions / setSessionDefault; AppEvents from main (other windows)
- **Tests:** clientSettings.test.tsx, commandCompletion.test.ts, ui/ViewsPage.test.tsx, ui/TerminalPage.test.tsx (command completion revert covered; no refused views/telemetry/appearance save)

### 14-1 · Settings → Workspaces → Language tooling trust row

**Low** · derived · size S · product-of-flags, sequence-in-flags

- **Component:** `Row (WorkspacesPage.tsx)`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/WorkspacesPage.tsx:43`, `apps/desktop/src/renderer/features/settings/ui/WorkspacesPage.tsx:47`, `apps/desktop/src/renderer/features/settings/ui/WorkspacesPage.tsx:54`, `apps/desktop/src/renderer/features/settings/ui/WorkspacesPage.tsx:70`, `apps/desktop/src/renderer/features/settings/ui/WorkspacesPage.tsx:79`
- **Decided by:**
  - `trust` (useWorkspaceTrust() store): null|WorkspaceTrust
  - `error` (useState): null|string
  - `busy` (useState): false|true
  - `row.connected` (prop from workspaceTrustRows(hosts)): false|true
  - `api` (prop): undefined|LanguageApi
- **Intended states:** not connected, checking, known, read failed, saving, save failed (known + message)
- **Raw combinations:** 32
- **Unguarded:**
  - connected, api undefined, trust null: the load effect returns early, so the caption says 'checking…' forever with a disabled toggle
  - trust known and error set by the mount-time load (another surface filled the store first, this row's own read failed): the caption shows the read failure on a working toggle and only the next change clears it
  - a save in flight while the load effect re-runs (hostLabel or connected changes): whichever promise lands last writes `error`, so a failed save can be cleared by a successful read, or the reverse
  - row disconnects while busy: caption says 'isn't connected' but busy stays until the request settles; `read` (loading/failed/known) is derived and then bypassed by the separate `error !== null && trust !== null` caption branch
- **Arrives asynchronously:** loadWorkspaceTrust on mount; setWorkspaceTrust reply; trust store updates from the editor banner
- **Tests:** apps/desktop/src/renderer/features/settings/ui/WorkspacesPage.test.tsx (not read)

### 14-2 · Settings → Sessions → Worker worktree setup row

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `WorkspaceSetup`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/WorktreeSetup.tsx:47`, `apps/desktop/src/renderer/features/settings/ui/WorktreeSetup.tsx:51`, `apps/desktop/src/renderer/features/settings/ui/WorktreeSetup.tsx:54`, `apps/desktop/src/renderer/features/settings/ui/WorktreeSetup.tsx:76`, `apps/desktop/src/renderer/features/settings/ui/WorktreeSetup.tsx:85`
- **Decided by:**
  - `mode` (useState, seeded from workspace.worktreeSetup): Auto|Disabled|Command
  - `command` (useState): empty|text
  - `busy` (useState): false|true
  - `connected` (prop (host.status.state)): false|true
  - `workspace.worktreeSetup` (Host model): null|Disabled|Command
- **Intended states:** saved Auto, saved Disabled, saved Command, editing a command (unsaved), saving, not connected
- **Raw combinations:** 72
- **Unguarded:**
  - mode 'Command' picked while the Host still has Auto/Disabled: the select reads 'Custom command' but nothing was sent and nothing marks it unsaved; leaving the page drops it
  - saved Command, text edited, Save refused: mode is reset to the saved tag (still Command) and the refused text stays in the field as if it were the saved one
  - save accepted: the row is re-keyed on the new worktreeSetup and remounts, so `busy` and the draft are reset by remount rather than by the save path; a Host that echoes the same value never remounts and relies on setBusy(false) alone
- **Arrives asynchronously:** SetWorktreeSetup command reply; Host model update that re-keys the row
- **Tests:** none found for this card by name (SessionsPage.test.tsx exists, not read)

### 14-3 · Settings → Reviewer (per Host)

**Low** · temporal · size S · sequence-in-flags

- **Component:** `useReviewers`
- **Where:** `apps/desktop/src/renderer/features/settings/ui/useReviewers.ts:15`, `apps/desktop/src/renderer/features/settings/ui/useReviewers.ts:38`, `apps/desktop/src/renderer/features/settings/ui/useReviewers.ts:46`, `apps/desktop/src/renderer/features/settings/ui/useReviewers.ts:57`
- **Decided by:**
  - `staticState(host)` (useApp hosts): null|unavailable
  - `loaded[hostKey]` (useState): undefined|loaded|unavailable
  - `save in flight` (promise, not held in state): 0|1|many
  - `refresh in flight` (promise, not held in state): 0|1|many
- **Intended states:** unavailable, loading, loaded, saving (optimistic), save refused
- **Raw combinations:** 24
- **Unguarded:**
  - review.setReviewerSettings refused: `.then(() => refresh(hostKey))` never reads result.ok, so there is no refused state; the optimistic value shows until the refresh lands and then silently reverts
  - two saves in a row: each starts its own refresh and the answers are applied in arrival order, so the older read can land last and show the previous Reviewer
  - Host reconnects with the same capable set: `loaded[h.key]` from before shows as loaded while the new read is in flight (no loading, no epoch)
- **Arrives asynchronously:** review.reviewerSettings reply; review.setReviewerSettings reply
- **Tests:** apps/desktop/src/renderer/features/settings/ui/ReviewerPage.test.tsx (not read)

### 14-5 · Settings → Updates (store behind the update row and K menu)

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `updatesStore`
- **Where:** `apps/desktop/src/renderer/features/settings/updates/store.ts:8`, `apps/desktop/src/renderer/features/settings/updates/store.ts:23`, `apps/desktop/src/renderer/features/settings/updates/store.ts:25`, `apps/desktop/src/renderer/features/settings/updates/store.ts:61`
- **Decided by:**
  - `view` (store): null|AppUpdateView
  - `problem` (store): null|string
  - `changing` (store): false|true
  - `revision vs expected` (module counter): same|moved
- **Intended states:** unknown, shown, changing a setting, request refused
- **Raw combinations:** 16
- **Unguarded:**
  - applySnapshot returns on `revision !== expected` before it looks at result.ok: a refused updates.setChannel, setAutomatic or check whose reply arrives after any AppEvent sets no `problem`, so the refusal is silent
  - `problem` is independent of view.phase: a restart/showInFinder refusal stays beside whatever phase the view has until the next AppEvent or successful snapshot clears it, and a failed phase can show with a second, unrelated problem
- **Arrives asynchronously:** onAppEvent updates; updates.get/check/setAutomatic/setChannel/restart/showInFinder replies
- **Tests:** apps/desktop/src/renderer/features/settings/updates/store.test.ts (not read)

## Desktop App · comments

### 01-6 · Review → line comment composer under the selected lines

**Medium** · temporal · size M · product-of-flags, sequence-in-flags, split-decision

- **Component:** `Composer / useSelectionComposer / openComposer (comments store) with withComposer`
- **Where:** `apps/desktop/src/renderer/features/comments/data/store.ts:26-35`, `apps/desktop/src/renderer/features/comments/data/store.ts:167-205`, `apps/desktop/src/renderer/features/comments/ui/CommentsSync.tsx:91-97`, `apps/desktop/src/renderer/features/comments/ui/CommentsSync.tsx:114`, `apps/desktop/src/renderer/features/comments/ui/CommentsSync.tsx:144-155`
- **Decided by:**
  - `composers[key]` (commentsStore): undefined|open
  - `composer.busy` (commentsStore): true|false
  - `composer.error` (commentsStore): null|message
  - `composer.moving` (commentsStore): null|draft comment id
  - `composer.text` (commentsStore): empty|text
  - `surface.selection` (review surfaceStore (a second store)): null|same anchor|other lines
  - `kind` (subjectKey prefix): pull|session
- **Intended states:** closed, writing, sending, send failed, moving an outdated draft
- **Raw combinations:** 192
- **Unguarded:**
  - writing (text typed) + a new selection on other lines: the selection effect calls openComposer with no seed, `same` is false, and the typed text is replaced by '' with no confirmation
  - sending + Cancel/Esc or a new selection + the send then fails: isOpen() is false so the outcome is dropped; the comment was not added and no error is shown anywhere
  - sending + more text typed + success: the composer stays open with busy false and the whole text (already-sent part included), so ⌘↵ adds the first comment again
  - composer open + selection set to null by the diff: the composer row stays without its tinted lines; the two stores only re-agree through closeComposer/openComposer
  - pull subject + detail null (GitHub failed): the destination label is absent but 'Add to review' stays enabled and can only answer 'The pull request hasn't loaded' after a click
- **Arrives asynchronously:** github.review.addThread / submit / editComment; pull detail refresh; SendFeedback dispatch (Send now); selection changes from the diff
- **Tests:** features/comments/data/actions.test.ts, features/comments/model/comments.test.ts (no Composer component test found)

### 01-7 · Review → pull request header → Submit review popover

**Medium** · temporal · size M · product-of-flags, sequence-in-flags, split-decision

- **Component:** `SubmitReviewAction / Dialog (with PullSync's detail/settled)`
- **Where:** `apps/desktop/src/renderer/features/comments/ui/SubmitReview.tsx:131-152`, `apps/desktop/src/renderer/features/comments/ui/SubmitReview.tsx:162-171`, `apps/desktop/src/renderer/features/comments/ui/SubmitReview.tsx:190-197`, `apps/desktop/src/renderer/features/comments/ui/SubmitReview.tsx:208-213`, `apps/desktop/src/renderer/features/comments/ui/SubmitReview.tsx:238-249`
- **Decided by:**
  - `pulls[key].detail` (commentsStore, mirrored from usePullDetail by PullSync): null|loaded
  - `pulls[key].settled` (commentsStore): true|false
  - `open` (SubmitReviewAction useState): true|false
  - `event` (Dialog useState): comment|approve|request-changes
  - `state.busy` (Dialog useState): true|false
  - `state.error` (Dialog useState): null|message
  - `choice.blocked (for the chosen event)` (submitChoices(detail, risk)): null|reason
  - `discard in flight` (untracked promise): true|false
- **Intended states:** detail loading (button disabled), detail failed, form, blocked choice, submitting, submit failed, discarding, closed
- **Raw combinations:** 384
- **Unguarded:**
  - detail null + settled true (GitHub failed): usePullDetail's loading|ok|failed is flattened to detail|null, so the button is just disabled, the same as loading, with no reason; settled is not read here
  - 'Discard them' clicked (not tracked as busy) + Submit: the submit button and ⌘↵ stay enabled while the discard request is in flight on the same pending review
  - discard fails: `.then(onDone)` closes the popover whatever the Done says, so the failure message is never shown and the pending comments remain
  - event approve/request-changes chosen + detail refreshes so that choice is now blocked: the radio renders chosen and dimmed, submitProblem ignores `blocked`, and the submit button stays enabled
  - popover open + detail goes null or state leaves 'open' (merged elsewhere): the trigger disables while the form stays mounted and submittable (or its content empties under an open popover)
- **Arrives asynchronously:** github pull detail (usePullDetail); github.review.submit; github.review.discard; Risk Findings on the review surface
- **Traced bug (not run):** When github.review.discard fails, SubmitReview.tsx:166 runs onDone regardless of the result: the popover closes with no error and the pending review is still there (path: Submit review → 'Discard them' with the request refused or offline).
- **Tests:** features/comments/model/comments.test.ts, features/comments/data/actions.test.ts (no SubmitReview component test found)

### 01-8 · Review of an Agent Session → draft feedback rows in the diff and the 'Feedback for turn N' card

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `DraftRow / FeedbackCard`
- **Where:** `apps/desktop/src/renderer/features/comments/ui/FeedbackRows.tsx:29-54`, `apps/desktop/src/renderer/features/comments/ui/FeedbackRows.tsx:63-69`, `apps/desktop/src/renderer/features/comments/ui/FeedbackRows.tsx:85-101`, `apps/desktop/src/renderer/features/comments/ui/FeedbackCard.tsx:55-75`, `apps/desktop/src/renderer/features/comments/ui/FeedbackCard.tsx:110-116`
- **Decided by:**
  - `draft` (commentsStore batches): undefined|present
  - `session / shared / latestTurnId` (commentsStore sessions): undefined|solo|shared with a Turn
  - `post in flight` (untracked promise in DraftRow): true|false
  - `error` (DraftRow useState): null|message
  - `FeedbackCard state` (useState {busy,error}): idle|busy|failed
  - `drafting` (commentsStore composers): true|false
- **Intended states:** draft, posting as a Comment, post failed, posted (row gone), batch sending, batch send failed
- **Raw combinations:** 144
- **Unguarded:**
  - DraftRow 'Comment' clicked twice before the first AddComment answers: there is no busy state, each click mints a new CommentId, and both succeed, so the Comment is posted twice
  - DraftRow post in flight + 'Remove': the draft row disappears, the Comment still lands; a failure after that has no row to show its error
  - FeedbackCard error set + batch later sent another way or emptied and refilled: the component stays mounted (returns null while empty) and the old error shows again on the new batch
  - FeedbackCard busy + worker/sendFeedback swapped under it: busy/error are a boolean pair beside the `sending` set in actions.ts, two sources for 'a send is in flight'
- **Arrives asynchronously:** AddComment dispatch; SendFeedback dispatch / worker send-back; session feed (nextTurn, shared, latestTurnId)
- **Traced bug (not run):** In a shared session, double-click 'Comment' on a draft row: FeedbackRows.tsx:86-97 has no pending guard and addComment (data/session.ts:120) uses a fresh UUID per call, so two Comments with the same body are added before removeFeedback drops the draft.
- **Tests:** none found for FeedbackRows/FeedbackCard (features/comments/data/actions.test.ts covers sendUnsent)

### 01-9 · Shared Agent Session → Comment draft under a message or diff line, and the 'N comments' fold

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `DraftEditor / MessageComments / ReplyField with the drafts store (postCommentDraft)`
- **Where:** `apps/desktop/src/renderer/features/comments/data/session.ts:33-38`, `apps/desktop/src/renderer/features/comments/data/session.ts:64-79`, `apps/desktop/src/renderer/features/comments/data/session.ts:129-146`, `apps/desktop/src/renderer/features/comments/ui/session/parts.tsx:142-190`, `apps/desktop/src/renderer/features/comments/ui/session/parts.tsx:195-210`
- **Decided by:**
  - `draft` (module drafts store, one per session): undefined|open
  - `draft.busy` (drafts store): true|false
  - `draft.error` (drafts store): null|message
  - `draft.text` (drafts store): empty|text
  - `draft.anchor vs. the place asked for` (drafts store): same|other
  - `open` (MessageComments useState): true|false
- **Intended states:** no draft, writing, posting, post refused, posted (closed), comments folded, comments shown
- **Raw combinations:** 64
- **Unguarded:**
  - posting + an edit: editCommentDraft sets busy false and the textarea is not disabled while busy, so the Comment button re-enables while the first post is in flight; the first post lands, the draft stays open with the same text plus the edit, and posting again adds a near-duplicate
  - posting + Esc/Discard: the draft closes but the post is not cancelled and the Comment appears anyway; if it is refused the reason is dropped (the draft it would patch is gone)
  - writing (text) + 'Comment' offered on another selection or line: openCommentDraft replaces the single per-session draft and its text with '' without asking; while busy at another anchor it also replaces the in-flight draft
  - drafting on this message + open false: shown is `open || drafting`, so clicking the 'N comments' disclosure calls setOpen(!shown) = false and nothing happens while the draft is there
  - ReplyField / SendComments keep {busy,error} pairs: a stale error stays under the field after later successful sends from elsewhere
- **Arrives asynchronously:** AddComment dispatch; ResolveComment / ReopenComment dispatch; session comments feed
- **Tests:** features/comments/ui/session/transcript.test.tsx, features/comments/model/session.test.ts

### 01-10 · Review → pull request thread card (inline and in the risk column)

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `ThreadCard / Body / ReplyBox`
- **Where:** `apps/desktop/src/renderer/features/comments/ui/ThreadCard.tsx:72-84`, `apps/desktop/src/renderer/features/comments/ui/ThreadCard.tsx:201`, `apps/desktop/src/renderer/features/comments/ui/ThreadCard.tsx:211`, `apps/desktop/src/renderer/features/comments/ui/ThreadCard.tsx:214-237`, `apps/desktop/src/renderer/features/comments/ui/ThreadCard.tsx:247-252`
- **Decided by:**
  - `thread.isResolved` (pull detail in commentsStore): true|false
  - `thread.isOutdated / has a pending comment` (pull detail): outdated published|outdated draft|current
  - `open` (ThreadCard useState (only ever set true)): true|false
  - `replying` (Body useState): true|false
  - `reply state` (ReplyBox useState {busy,error}): idle|busy|failed
- **Intended states:** folded, shown, replying, reply sending, reply failed, draft (pending) footer
- **Raw combinations:** 72
- **Unguarded:**
  - open latched true + Unresolve then Resolve again: `open` is never reset, so the thread no longer folds when resolved
  - replying with text typed + the thread refetches as resolved (someone resolved it, or the user's own Resolve elsewhere) while open is false: folds becomes true, Body unmounts and the typed reply is lost
  - Resolve / Discard clicked: no pending state, so the buttons stay live until the refetch; a second Discard on the same comment gets an error that is thrown away (`void deleteComment`)
  - reply sending + Cancel/Esc: ReplyBox unmounts, the reply still posts, and a failure has nowhere to show
- **Arrives asynchronously:** github.review.reply / resolve / editComment; pull detail refresh
- **Tests:** none found for ThreadCard (features/comments/model/comments.test.ts covers placeThreads/isDraft)

## Desktop App · shell

### 16-1 · Title bar → offline indicator and its hover card

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `OfflineIndicator`
- **Where:** `apps/desktop/src/renderer/shell/HostState.tsx:224`, `apps/desktop/src/renderer/shell/HostState.tsx:227`, `apps/desktop/src/renderer/shell/HostState.tsx:229`, `apps/desktop/src/renderer/shell/HostState.tsx:235`, `apps/desktop/src/renderer/shell/HostState.tsx:242`
- **Decided by:**
  - `open` (useState in OfflineIndicator): true|false
  - `byHover.current` (useRef, set in pointer and click handlers): true|false
  - `timer.current` (useRef setTimeout (300ms open, 150ms close)): none|pending-open|pending-close
  - `view` (offlineView(hosts, navigator.onLine, now)): null|network|hosts
- **Intended states:** hidden (view null), closed, hover-pending, open-by-hover, pinned (click or keyboard), hover-closing
- **Raw combinations:** 36
- **Unguarded:**
  - view null while open is true: the component returns null before the Popover, nothing calls setOpen(false), so `open` stays true with nothing rendered; useTicking(open) keeps its 1s interval re-rendering the title bar indicator for as long as the app stays connected
  - open left true from the previous outage, view becomes non-null again: the Popover mounts already open, so the card appears on its own; with byHover still true it takes no focus and closes only on Escape, an outside click, or a pointer enter-then-leave
  - pending-open timer while view turns null: the 300ms timer still fires setOpen(true) on the hidden indicator, giving the same stuck-open state
  - open by keyboard after an earlier hover: byHover is only reset in onClick, so any open that doesn't go through the trigger's click (onOpenChange(true) from another path) keeps the stale byHover and skips the first-Retry focus
- **Arrives asynchronously:** Host list updates (Connection State); window online/offline events; hover open/close timers
- **Traced bug (not run):** Believed reachable: with a remote Host unreachable, hover or click the indicator so the card is open, press Retry (or wait); when the Host reconnects offlineView returns null and the component returns null at HostState.tsx:242 without resetting `open`. From then on useTicking(open) ticks every second while nothing is shown, and the next time every remote Host drops (or the network goes) the card opens by itself. Not run in the app; traced in code only.
- **Tests:** shell/offline.test.ts covers offlineView (the data) only; no test renders OfflineIndicator's hover/pin/close behaviour

### 16-2 · Workspace bar → a Host's label, its collapse control and its chips

**Medium** · derived · size S · product-of-flags, split-decision

- **Component:** `HostLabel / WorkspaceBar`
- **Where:** `apps/desktop/src/renderer/shell/TopBar.tsx:161`, `apps/desktop/src/renderer/shell/TopBar.tsx:176`, `apps/desktop/src/renderer/shell/TopBar.tsx:179`, `apps/desktop/src/renderer/shell/TopBar.tsx:194`, `apps/desktop/src/renderer/shell/TopBar.tsx:207`
- **Decided by:**
  - `host.status.state` (useApp hosts (Connection State)): connected|reconnecting|offline|needs-attention
  - `group.collapsed` (useNav collapsedHosts (persisted per Mac)): true|false
  - `collapsible (group.workspaces[0] !== undefined)` (barHosts(listedWorkspaces)): true|false
  - `selected chip on this Host` (useSelection): true|false
- **Intended states:** expanded label + chips, collapsed label + summary (glyph, count, needs-you badge) + open chip only, Host without Workspaces: label selects the Host, needs-attention chip that opens the Host
- **Raw combinations:** 32
- **Unguarded:**
  - needs-attention AND collapsed: HostLabel returns the attention chip early (TopBar.tsx:179) with no aria-expanded button and no CollapsedSummary, while WorkspaceBar (TopBar.tsx:252) still folds every chip but the open one away from group.collapsed; the Host's Workspaces, their count and their needs-you badge are hidden with no control in the bar to expand them
  - needs-attention AND expanded: the chips render undimmed (dimmed() covers only reconnecting/offline) although the Host is not connected, and the Host cannot be collapsed until it reconnects
  - collapsed AND the Host's last Workspace is hidden or removed (collapsible false): the label turns into a select-the-Host button and CollapsedSummary is dropped, but the Host key stays in collapsedHosts so any peeking hidden chip is still folded away and takes no shortcut
- **Arrives asynchronously:** Connection State changes from the Host list; Workspace hide/remove events from the Host feed
- **Traced bug (not run):** Believed reachable: collapse a remote Host that has Workspaces (click its label), then let it go to Needs Attention (auth-failed, host-key-changed…). The label becomes the attention chip whose click selects the first Workspace; every other chip of that Host stays folded with no expand control and no collapsed count or needs-you badge until the Host connects again (toggleHostCollapsed is only called from the non-attention button at TopBar.tsx:200). Traced in code, not run.
- **Tests:** shell/TopBar.test.tsx covers collapsed Hosts (count, open chip, no shortcut) and Connection State labels separately; none combines collapsed with needs-attention

### 16-3 · Orchestrate sidebar → header, Sessions / Needs you switch and body

**Medium** · derived · size M · split-decision, product-of-flags

- **Component:** `WorkspaceSidebar / MachineSidebar / Header (useInboxHeader)`
- **Where:** `apps/desktop/src/renderer/shell/sidebar/Sidebar.tsx:87`, `apps/desktop/src/renderer/shell/sidebar/Sidebar.tsx:99`, `apps/desktop/src/renderer/shell/sidebar/Sidebar.tsx:131`, `apps/desktop/src/renderer/shell/sidebar/Sidebar.tsx:296`, `apps/desktop/src/renderer/shell/sidebar/Sidebar.tsx:309`
- **Decided by:**
  - `selection.sidebar` (useSelection (nav.sidebar, persisted; not reset by selectHost/selectWorkspace)): sessions|needs-you
  - `workspace` (model.workspaces.get(selection.workspaceId)): undefined|Workspace
  - `host` (useApp hosts.find(hostKey)): undefined|HostView
  - `inbox items` (useDismissAll().items): 0|n
  - `canStart` (prop computed per branch (shown host connected / true / workspaces.length > 0)): true|false
- **Intended states:** sessions list for a Workspace, Needs you inbox, no Workspace yet (Sessions · None yet), no Hosts yet, machine groups
- **Raw combinations:** 32
- **Unguarded:**
  - sidebar = needs-you AND no Workspace resolved (WorkspaceSidebar early return, Sidebar.tsx:296): Header independently reads `sidebar` and shows "Inbox" / "N waiting" with Dismiss all and the switch on Needs you, while the body of this branch ignores `sidebar` and renders "Sessions · None yet" plus Shared with you; the inbox the header announces is not shown
  - sidebar = needs-you AND no Host (MachineSidebar early return, Sidebar.tsx:370): header says Inbox, body is empty
  - Header title/caption/wrap chosen by `inbox === null` while actions are chosen by `inbox?.dismissAll || canStart`: in the inbox the New session button still follows the hidden Workspace branch's canStart, so the same Inbox header has or lacks New session depending on which branch rendered it
- **Arrives asynchronously:** Host feed (Workspace removed or hidden); Host list
- **Traced bug (not run):** Believed reachable: in the Workspace bar, switch the sidebar to Needs you, then click the label of a Host that has no Workspaces (HostLabel → selectHost sets workspaceId null and leaves nav.sidebar). resolveSelection keeps the Host-only choice, WorkspaceSidebar takes the early return and shows the Inbox header with a count and Dismiss all over a body that reads "Sessions · None yet". The same happens when the open Workspace's Host has no shown Workspace at launch with sidebar persisted as needs-you. Traced in code, not run.
- **Tests:** none found for Sidebar.tsx (no Sidebar test file; routes/selection.test.ts and navigation.test.ts cover the selection, not this render)

### 16-4 · Session rows (Workspace sidebar, machine groups, Pinned, Needs you elsewhere) and the chip/tab summary

**Medium** · derived · size M · product-of-flags, split-decision

- **Component:** `SessionRow / CompactSessionRow / WithHover / useWaiting / sessionLine / shownState`
- **Where:** `apps/desktop/src/renderer/shell/sidebar/SessionRow.tsx:75`, `apps/desktop/src/renderer/shell/sidebar/SessionRow.tsx:112`, `apps/desktop/src/renderer/shell/sidebar/SessionRow.tsx:174`, `apps/desktop/src/renderer/shell/sidebar/SessionRow.tsx:198`, `apps/desktop/src/renderer/shell/sidebar/SessionRow.tsx:223`
- **Decided by:**
  - `entry.session.state` (Host read model): starting|working|needs-you|idle|in-terminal|dormant|failed|limited|archived
  - `entry.pendingApprovals.length` (Host read model): 0|n
  - `dismissed` (prop from SessionList (useDismissedSessions); absent on CompactSessionRow): true|false
  - `entry.watchTurn` (Host read model, seen live (rowEntry masks Working as Idle)): true|false
  - `waiting (background tasks / Subagents)` (useWaiting: open session feed turns + session.backgroundTasks): none|some
  - `activity` (activityOf(open session feed)): null|string
- **Intended states:** needs you (approval / question / secret), dismissed, calm until the session changes, working with activity, idle, idle, waiting on background work, failed, usage limit, dormant, starting, in terminal
- **Raw combinations:** 288
- **Unguarded:**
  - dismissed AND a pending approval: the tile, data-state and aria-label come from shownState(entry, dismissed) = idle and the tone is default, but the description still comes from sessionLine(entry…) ("Wants to …" / the question) and WithHover still wraps the row in the NeedsYouHover card because both read needsYou(entry) without `dismissed`
  - dismissed AND failed: tile and aria-label say idle while the description shows lastError / "Failed"
  - the same dismissed session in a CompactSessionRow (machine groups, Pinned, Needs you elsewhere): it takes no `dismissed`, so the glyph and tone are needs-you while the machine tab / Workspace chip summary (summarize with `quiet`) and the full SessionRow show it calm; MachineGroup's `lively` also uses shownState(e) without dismissed, so the group auto-opens for a session the tab shows as idle
  - Watch Turn in a CompactSessionRow: the glyph uses rowEntry(entry) (Idle) but tone, WithHover and SessionMenu get the raw entry; SessionRow passes rowEntry everywhere, so the two rows derive the same session from different inputs
  - idle AND waiting AND compact density: the visible meta and aria-label say "waiting" while data-state and the tile say idle; four attributes (tile, tone, description, meta) are each computed from a different subset of the inputs
- **Arrives asynchronously:** Host feed (state, approvals, watchTurn); open session feed (activity, waiting); dismissals stored on this Mac
- **Traced bug (not run):** Believed reachable: dismiss a Needs You session from the inbox on a Host shown in the machine bar/sidebar (11+ Workspaces, or one Host). MachineSidebar → MachineGroup → CompactSessionRow (Sidebar.tsx:239, SessionRow.tsx:251/269) renders it with the needs-you glyph and tone because no `dismissed` reaches it, while the machine tab's SummaryGlyph and badge (summarize with quiet, topBar.ts:104) count it as idle. Traced in code, not run; whether Needs you elsewhere should also honour dismissal is a product call.
- **Tests:** shell/sidebar/SessionRow.test.tsx covers rename only; shell/copy.test.ts covers sessionLine and routes/topBar.test.ts covers shownState/summarize separately; none asserts the row's parts agree for a dismissed or Watch Turn session

### 16-5 · Title bar → mode switch and New session

**Low** · derived · size S · product-of-flags

- **Component:** `TitleBar`
- **Where:** `apps/desktop/src/renderer/shell/TitleBar.tsx:39`, `apps/desktop/src/renderer/shell/TitleBar.tsx:79`, `apps/desktop/src/renderer/shell/TitleBar.tsx:91`, `apps/desktop/src/renderer/shell/TitleBar.tsx:92`, `apps/desktop/src/renderer/shell/TitleBar.tsx:95`
- **Decided by:**
  - `selection.mode` (useSelection): orchestrate|review|edit|data|traces|requests|vulnerabilities|exposure
  - `selection.settings` (useSelection): null|SettingsRoute
  - `mode in visibleViews(views)` (useSettings views): true|false
  - `tracesUnavailable` (useTracesUnavailable(hostKey): connected Host without the traces capability): null|reason
  - `hostKey` (useSelection): null|key
- **Intended states:** a shown mode selected, a hidden mode visited (dashed segment at the end), Settings open (no mode selected), Traces disabled with its reason
- **Raw combinations:** 128
- **Unguarded:**
  - mode = traces AND tracesUnavailable !== null: the selected segment is also the disabled one; reached by opening Traces on a capable Host and then choosing a Workspace on a Host whose Daemon lacks the capability (selectWorkspace keeps the mode), or when the Host reconnects to an older Daemon
  - Settings open AND mode is a hidden view: `visiting` requires settings === null, so the dashed segment disappears while Settings is open and comes back when it closes, though the user has not left the view
  - Settings open AND mode = review: New session stays hidden by `mode !== "review"` although no mode is selected and Settings is what is on screen
- **Arrives asynchronously:** Host capabilities arriving on connect
- **Tests:** shell/TitleBar.test.tsx covers Settings-open selection, the disabled Traces tab from another mode, and the dashed hidden view; not traces selected-and-disabled, nor the dashed segment under Settings

## Desktop App · harness

### 06-11 · Model picker card: the Models list

**Medium** · derived · size M · product-of-flags, sibling-conditionals

- **Component:** `ModelsWell / useHarnessModels / listings store`
- **Where:** `apps/desktop/src/renderer/features/harness/listings.ts:25`, `apps/desktop/src/renderer/features/harness/listings.ts:29`, `apps/desktop/src/renderer/features/harness/listings.ts:63`, `apps/desktop/src/renderer/features/harness/listings.ts:76`, `apps/desktop/src/renderer/features/harness/live.ts:261`
- **Decided by:**
  - `models.loading` (listings store / NO_MODELS): true|false
  - `models.error` (listings store): null|string
  - `models.models` (listings store): []|list
  - `blocked (modelBlocked)` (HarnessChip prop): undefined|reason
  - `note (modelNote)` (HarnessChip prop): undefined|text
- **Intended states:** loading, models listed, listing failed, blocked (a Turn in flight), refreshing
- **Raw combinations:** 32
- **Unguarded:**
  - blocked and loading, or blocked and error: the blocked reason and 'Loading…' or the error line render together as separate siblings
  - refresh in flight: fetchModels writes the store only when answered, so nothing says a refresh is running, and a stale error line stays up during the retry
  - refresh fails after a good answer: the listing is replaced by NO_MODELS plus error, so the list empties while the `answered` cache still reports the old capabilities
  - answered with no Models: an empty radiogroup and no line
  - enabled=false or 'cached' with nothing stored: NO_MODELS reports loading=true though nothing is being asked
  - ModelsState keeps loading/error/models as three fields; listingOf() folds them to loading|answered|failed for the gate only, the view reads the fields
- **Arrives asynchronously:** harness.models request, superseded by refresh
- **Traced bug (not run):** After a failed harness.models the request is dropped 'to be asked again the next time a picker opens' (listings.ts:76-78), but HarnessChip only fetches from useHarnessModels' mount effect (live.ts:261-263), so reopening the card shows the same error until 'Refresh models' is pressed, and pressing it shows no loading state.
- **Tests:** harness/ui/HarnessChip.test.tsx, harness/sendGate.test.tsx

### 06-12 · Model picker card: staged picks, sent on close

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `HarnessChip`
- **Where:** `apps/desktop/src/renderer/features/harness/ui/HarnessChip.tsx:86`, `apps/desktop/src/renderer/features/harness/ui/HarnessChip.tsx:90`, `apps/desktop/src/renderer/features/harness/ui/HarnessChip.tsx:91`, `apps/desktop/src/renderer/features/harness/ui/HarnessChip.tsx:113`, `apps/desktop/src/renderer/features/harness/ui/HarnessChip.tsx:132`
- **Decided by:**
  - `open` (props.open (controlled) or useState): true|false
  - `staged` (useState): null|Staged
  - `cancelled` (useRef, set on Escape): true|false
  - `sheet` (useState): true|false
  - `harness / model props` (parent): change while open
- **Intended states:** closed, open, nothing staged, open, staged, closing and sending, closing by Escape (dropped), availability sheet
- **Raw combinations:** 16
- **Unguarded:**
  - staged set and the Harness is switched from the card's header: the new-session page keys the chip by Harness, so it remounts with open still true and the staged picks are neither sent nor cancelled
  - controlled open set false by the parent rather than through Radix: onOpenChange never runs, so nothing is sent and staged survives into the next opening
  - cancelled=true is cleared only inside onOpenChange: an Escape that does not close the card makes the next ordinary close drop the staged picks
  - staged holds model, effort and tier as one snapshot built from shownModel/shownEffort/shownTier at click time, so a session Model change arriving while open is overwritten by the stale snapshot on close
- **Arrives asynchronously:** session Model/effort props changing under the open card; models listing refresh
- **Traced bug (not run):** New session page: open the card, pick a Model (staged), then click another Harness segment; NewSessionPage renders <HarnessChip key={hue}> so the chip remounts and the staged pick for the first Harness is dropped without onModel being called (HarnessChip.tsx:90, 132-137).
- **Tests:** harness/ui/HarnessChip.test.tsx (send on close, staged change not sent once access is revoked)

### 06-13 · New session page: Harness cards and the 'No harness is ready' panel

**Medium** · derived · size S · product-of-flags, split-decision

- **Component:** `HarnessChoiceRow / useAvailability`
- **Where:** `apps/desktop/src/renderer/features/harness/ui/HarnessCards.tsx:163`, `apps/desktop/src/renderer/features/harness/ui/HarnessCards.tsx:200`, `apps/desktop/src/renderer/features/harness/live.ts:149`, `apps/desktop/src/renderer/features/harness/live.ts:158`, `apps/desktop/src/renderer/features/harness/model/options.ts:146`
- **Decided by:**
  - `canWatch` (useAvailability: connected && 'harness.availability' capability): true|false
  - `report` (live store): undefined|AvailabilityReport
  - `loading` (canWatch && report === undefined): true|false
  - `noneReady(options)` (options statuses): true|false
  - `listed cards` (cardOptions()): 0|n
- **Intended states:** checking, some Harness ready (cards + Other harnesses), report in, none ready (panel), Daemon cannot report (drivers offered, status unknown)
- **Raw combinations:** 16
- **Unguarded:**
  - canWatch=false (a Daemon without harness.availability, or a Host that is not connected): loading=false and every option is 'unknown', so noneReady is true and the panel says 'No harness is ready on <host> · Install and sign in…' with rows '<name> · couldn't check', while the same Harnesses are offered as startable cards above it
  - that panel's 'Check again' calls refreshAvailability, which such a Daemon cannot answer; nothing reflects the refusal
  - noneReady's contract ('its report is in, and none is ready') is not checked: 'report in' is inferred from !loading, which is also true when there will never be a report
  - NoHarnessChip reads the same loading flag: not loading reads as 'No harness ready' even when nothing could be checked
- **Arrives asynchronously:** harness.availability ask and watch; Connection State and capabilities
- **Traced bug (not run):** For a Host whose Daemon lacks the harness.availability capability, useAvailability returns loading=false with catalogue options of status 'unknown' (live.ts:149-160, options.ts:152-166); HarnessChoiceRow then shows NotReadyPanel under cards for those same Harnesses (HarnessCards.tsx:200-201).
- **Tests:** none found for HarnessChoiceRow or NotReadyPanel

## Desktop App · needs-you

### 07-4 · Sidebar session row / Workspace chip → Needs You hover card

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `NeedsYouHover`
- **Where:** `apps/desktop/src/renderer/features/needs-you/ui/Hover.tsx:163`, `apps/desktop/src/renderer/features/needs-you/ui/Hover.tsx:164`, `apps/desktop/src/renderer/features/needs-you/ui/Hover.tsx:168`, `apps/desktop/src/renderer/features/needs-you/ui/Hover.tsx:179`, `apps/desktop/src/renderer/features/needs-you/ui/Hover.tsx:186`
- **Decided by:**
  - `open` (useState): true|false
  - `item` (useWaiting → inbox.waiting): defined|undefined
  - `modal` (modalOpen external store): true|false
  - `hovering` (useRef, pointer enter/leave on the trigger): true|false
  - `clicked` (useRef, pointer down, reset on leave): true|false
  - `keyboard` (useRef, focus-visible on focus, reset on blur): true|false
  - `overCard` (useRef, pointer enter/leave on the content): true|false
  - `closing` (useRef timer (150 ms)): none|pending
- **Intended states:** closed, opening (Radix 350 ms delay), open from hover, open from keyboard focus, pointer over card, closing (150 ms grace), suppressed after click, suppressed by a modal
- **Raw combinations:** 256
- **Unguarded:**
  - open true + item undefined: the early return (Hover.tsx:186) unmounts HoverCard and its trigger handlers without resetting open, overCard or the timer
  - overCard true after the content unmounted under the pointer: closeSoon's `if (!overCard.current)` can never close again; only Radix's own onOpenChange(false) can
  - open true + modal true: the card is hidden but open stays true, so it reappears by itself when the modal closes even if the pointer left meanwhile through a path that only ran closeSoon
  - clicked true is cleared only on pointer leave: after a click, keyboard focus returning to the same trigger sets keyboard true and can reopen while the pointer still rests on it
- **Arrives asynchronously:** inbox.waiting changing as requests resolve or arrive; Radix open/close delays; the 150 ms close timer; modalOpen store
- **Traced bug (not run):** Believed reachable (traced in code, not run): hover a Workspace chip (or a session row that stays mounted), answer the only waiting request from the card (Approve/Deny/answer). The request resolves, useWaiting returns undefined and the component returns bare children while open is still true and overCard is true. When any session in that Workspace next asks, HoverCard mounts with open={true} and the card shows with nobody hovering; it stays until the pointer enters and leaves the trigger or presses it.
- **Tests:** none found for NeedsYouHover (needs-you/ui has Inbox.test.tsx and InboxPopover.test.tsx only)

### 07-5 · Needs You: title bar badge, its popover, and the sidebar inbox

**Medium** · derived · size M · split-decision, sibling-conditionals

- **Component:** `useNeedsYouCount / useCardSlots (InboxPopover) / NeedsYouInbox`
- **Where:** `apps/desktop/src/renderer/features/needs-you/hooks.ts:83`, `apps/desktop/src/renderer/features/needs-you/ui/InboxPopover.tsx:279`, `apps/desktop/src/renderer/features/needs-you/ui/InboxPopover.tsx:304`, `apps/desktop/src/renderer/features/needs-you/ui/InboxPopover.tsx:306`, `apps/desktop/src/renderer/features/needs-you/ui/Inbox.tsx:322`
- **Decided by:**
  - `inbox.count` (buildInbox + withConstellations + applyDismissed: sessions where sessionNeedsYou, plus Constellation items by session): 0|n
  - `waited.length` (InboxPopover useItems: waiting + every Constellation item + also): 0|n
  - `inbox.waiting` (useInboxView): empty|rows
  - `inbox.also` (useInboxView (failed, in-terminal, interrupted)): empty|rows
  - `constellations.groups` (useConstellationInbox): empty|groups
  - `inbox.answered` (useInboxView): empty|rows
  - `reviews` (useRequestedCount (pulls store)): 0|n
  - `hidden` (dismissed store): 0|n
- **Intended states:** nothing needs you, sessions waiting, Constellation groups, also waiting, answered elsewhere, reviews only, all dismissed
- **Raw combinations:** 256
- **Unguarded:**
  - one session on an approval + one Failed (or In Terminal) session: the badge says 1 (count ignores failed and in-terminal), the popover header says 'Needs you 2', the sidebar lists both
  - only Failed/In Terminal sessions: count is 0 so the badge, the popover's only trigger, is absent, while the sidebar inbox shows 'Also waiting on you' cards
  - a worker with an approval and a context item: two popover rows and two sidebar cards for one counted session
  - sidebar: 'Sessions' label needs waiting and groups, 'Also waiting on you' needs also, Empty needs four lists empty and reviews 0: each sibling re-derives its own condition from the same lists instead of one view value (e.g. answered-only shows cards with no heading and no Empty)
  - popover lists no Reviews and no answered rows; the sidebar treats both as 'something', so the two disagree on empty
- **Arrives asynchronously:** Host models; Constellation views; GitHub pulls feed; dismissed and answeredHere stores
- **Traced bug (not run):** With one session waiting on an approval and another session Failed, TitleBar's badge shows 1 (buildInbox counts only sessionNeedsYou, which is false for 'failed') while the popover it opens has header state 2 and two rows (waited includes inbox.also).
- **Tests:** needs-you/ui/Inbox.test.tsx and InboxPopover.test.tsx; model tests under needs-you/model; none found asserting the badge count against the popover's

### 07-6 · Needs You → Constellation cards under a Lead (sidebar inbox and popover rows)

**Medium** · derived · size L · product-of-flags, split-decision

- **Component:** `ConstellationGroups Item cards / ConstellationRow`
- **Where:** `apps/desktop/src/renderer/features/needs-you/ui/ConstellationGroups.tsx:134`, `apps/desktop/src/renderer/features/needs-you/ui/ConstellationGroups.tsx:182`, `apps/desktop/src/renderer/features/needs-you/ui/ConstellationGroups.tsx:203`, `apps/desktop/src/renderer/features/needs-you/ui/ConstellationGroups.tsx:278`, `apps/desktop/src/renderer/features/needs-you/ui/ConstellationGroups.tsx:373`
- **Decided by:**
  - `item.kind` (ConstellationItem (needs-you/model/constellation.ts), a flat record): 11 kinds
  - `item.hostKey` (WorkerRow.hostKey: null when this Client doesn't know the worker's Host): string|null
  - `item.entry` (the session in that Host's model): entry|null
  - `item.request` (optional): set|unset
  - `item.question + questionAttemptId` (optional): set|unset
  - `item.worker` (optional): set|unset
  - `item.setup` (optional): set|unset
  - `answering` (useState in Question): true|false
- **Intended states:** approval, secret, harness question (open the session), Constellation question (answer in place), claim handed up, claim while paused, unclaimed, setup failed, stale, stalled, worker context, lead context, navigator decision
- **Raw combinations:** 1408
- **Unguarded:**
  - kind 'claim' + hostKey null: the sidebar card renders 'Review <task>' whose handler returns without doing anything (ConstellationGroups.tsx:438), while the popover row for the same item drops 'Open review' (InboxPopover.tsx:211)
  - kind 'stalled' + hostKey null: 'Start' renders and silently does nothing (ConstellationGroups.tsx:373)
  - kind 'worker-approval'/'lead' + request unset, or hostKey null: Approval/Secret return null, leaving a Lead heading with no card while the item is still counted; only the builder prevents it, the type does not
  - kind 'setup' + setup unset: SetupFailed returns null
  - every action (Send answer, Approve, Retry, Start, Compact, Restart fresh, Hand over) has no in-flight state: a second click or ⌘↵ before the Daemon answers sends the command again (AnswerField.send at :209)
  - answering true + the question answered from elsewhere: the card unmounts with the typed text; answering true + item.question replaced by a different question keeps the field open for the new one
- **Arrives asynchronously:** Constellation views; Host models; sendConstellation answers
- **Tests:** needs-you/ui/Inbox.test.tsx, InboxPopover.test.tsx; needs-you/model tests for the builder; none found for a claim or stalled item with hostKey null

## Desktop App · pulls

### 07-9 · Review → Pull requests list: account filter, notices and the empty pane

**Medium** · derived · size S · product-of-flags, sibling-conditionals

- **Component:** `PullList`
- **Where:** `apps/desktop/src/renderer/features/pulls/ui/PullList.tsx:209`, `apps/desktop/src/renderer/features/pulls/ui/PullList.tsx:110`, `apps/desktop/src/renderer/features/pulls/ui/PullList.tsx:290`, `apps/desktop/src/renderer/features/pulls/ui/PullList.tsx:303`, `apps/desktop/src/renderer/features/pulls/ui/PullList.tsx:306`
- **Decided by:**
  - `github` (githubStateOf(accounts, list)): loading|no-keychain|signed-out|unreachable|ok
  - `model.total` (listModel after the account filter (pull rows + ready Agent Sessions)): 0|n
  - `accountId` (useState in PullList): null|a signed-in account|an account no longer offered
  - `model.accounts` (listModel: signed-in accounts, empty under two): []|2+
  - `notices` (noticesOf(list, dismissed)): none|some
- **Intended states:** loading, signed out (pane), no keychain (pane), unreachable (notice only), no open pull requests, rows, rows with an account notice above
- **Raw combinations:** 120
- **Unguarded:**
  - accountId set + model.accounts empty (the account's state left 'ok', or only one remains): AccountFilter returns null so the filter cannot be seen or reset, yet listModel still filters by it and hides every ready Agent Session; the pane says 'No open pull requests'
  - accountId set to an account with no pulls + other accounts with pulls + ready sessions: emptyOf(ok, 0) shows 'No open pull requests · Nothing waiting for review across your workspaces' beside a selected account segment
  - the header caption, account notice, notices, empty pane and the groups are five siblings each gated by its own function of (github, total); nothing ties them to one view value (e.g. 'unreachable' + rows 0 relies on noticesOf emitting the error notice, or the page is a bare header)
  - signed-out + rows > 0 with accountId still set from before sign-out: the notice shows over an empty filtered list
- **Arrives asynchronously:** github.pulls feed; github.accounts feed; Host models (ready sessions)
- **Traced bug (not run):** Pick an account in the filter, then that account stops being 'ok' (token revoked or expired) while the list stays mounted, leaving fewer than two signed-in accounts: listModel returns accounts [] so the filter disappears, accountId still filters every group, and the list reads 'No open pull requests' with no control to clear it until PullList remounts.
- **Tests:** pulls/model/githubState.test.ts, list.test.ts, notices.test.ts cover the pure parts; none found rendering PullList with a stale accountId

### 07-10 · Review → Pull requests list rows: Risk lane and Changes lane

**Low** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `useRiskLanes / useSessionChanges`
- **Where:** `apps/desktop/src/renderer/features/pulls/ui/useRiskLanes.ts:24`, `apps/desktop/src/renderer/features/pulls/ui/useRiskLanes.ts:33`, `apps/desktop/src/renderer/features/pulls/ui/useRiskLanes.ts:54`, `apps/desktop/src/renderer/features/pulls/ui/useRiskLanes.ts:84`, `apps/desktop/src/renderer/features/pulls/ui/useSessionChanges.ts:21`
- **Decided by:**
  - `asked` (module Set keyed by checkout head / session Turn count): not asked|asked
  - `request` (review.riskSummary / session.acceptPlan promise): none|in flight|ok|failed
  - `cached entry` (module zustand store keyed by subject, one slot per subject): none|for an older head or Turn|current
  - `live riskStore state` (riskStore (an open Review)): absent|not ready|ready
- **Intended states:** not asked, asking, answered: none cached, answered: summary, stale (older head/Turn), failed
- **Raw combinations:** 72
- **Unguarded:**
  - asked + request in flight (or Host away): the Risk lane already reads 'Not run', the same words as a Host that answered 'none cached'
  - two requests for one subject (head or Turn moved while the first was in flight): each answer overwrites the single slot, so if the older one lands last the slot holds the old head/Turn, the lane falls back to 'Not run'/blank, and `asked` blocks asking again until the head or Turn changes
  - session.acceptPlan fails once (Host dropped mid-request): useSessionChanges keeps the key in `asked` and never asks again for that Turn count, so the Changes lane stays blank after the Host returns (useRiskLanes does delete its key on failure)
  - live riskStore state present but not 'ready' (a Review is running the summary): the lane shows the cached answer or 'Not run', never 'Running…' from the live state
- **Arrives asynchronously:** review.riskSummary answers per checkout head; session.acceptPlan answers per Turn count; riskStore updates; Review Checkout head changes
- **Tests:** pulls/model tests cover laneOf's inputs indirectly (list.test.ts); none found for useRiskLanes or useSessionChanges

### 07-11 · Review header / PR list → stack chip and its popover

**Low** · temporal · size S · sequence-in-flags

- **Component:** `StackChip`
- **Where:** `apps/desktop/src/renderer/features/pulls/ui/StackParts.tsx:202`, `apps/desktop/src/renderer/features/pulls/ui/StackParts.tsx:203`, `apps/desktop/src/renderer/features/pulls/ui/StackParts.tsx:205`, `apps/desktop/src/renderer/features/pulls/ui/StackParts.tsx:207`, `apps/desktop/src/renderer/features/pulls/ui/StackParts.tsx:212`
- **Decided by:**
  - `open` (useState): true|false
  - `timer` (useRef setTimeout (open after 150 ms, close after 200 ms)): none|pending open|pending close
  - `byHover` (useRef, set on pointer enter while closed, cleared on click): true|false
- **Intended states:** closed, opening on hover, open by hover (focus stays), open by click or ↵ (focus moves in), closing after pointer leave
- **Raw combinations:** 12
- **Unguarded:**
  - open by click or ↵ + pointer leaves the chip or popover: later(false, 200) closes it although it was pinned by a click and may hold keyboard focus
  - pending open + choose(): entering the popover re-arms later(true, 150); choosing a layer within 150 ms closes the popover and the timer reopens it
  - open by hover + click on the chip: setOpen(!open) closes what the user was trying to pin
  - pending timer + unmount: the timeout is never cleared
  - byHover true left over from a hover that never opened (pointer left within 150 ms) + Radix opening it by another path: focus is kept out though it was not a hover open
- **Arrives asynchronously:** hover open/close timers
- **Tests:** pulls/ui/StackHero.test.tsx covers the hero; none found for StackChip's hover and click sequence

## Desktop App · sharing

### 14-6 · Agent Session header → Share / presence / role chip

**Medium** · derived · size M · split-decision, product-of-flags

- **Component:** `HeaderShare (OwnerShare, TeammateShare, RoleChip) with useOnSharedHost, useSharedRole, useIsShared`
- **Where:** `apps/desktop/src/renderer/features/sharing/ui/HeaderShare.tsx:73`, `apps/desktop/src/renderer/features/sharing/ui/HeaderShare.tsx:77`, `apps/desktop/src/renderer/features/sharing/ui/HeaderShare.tsx:92`, `apps/desktop/src/renderer/features/sharing/ui/HeaderShare.tsx:109`, `apps/desktop/src/renderer/features/sharing/ui/HeaderShare.tsx:143`
- **Decided by:**
  - `sharedHosts has hostKey` (useApp): false|true
  - `store feed view` (withMe store (one shared sharing.withMe)): null|lists session|doesn't
  - `component feed view` (useSharedWithMe: a second, per-component sharing.withMe subscription): null|lists session|doesn't
  - `shared.byHost[hostKey]` (store, read per connection epoch): unknown|previous epoch|current epoch
- **Intended states:** own session, never shared: Share only, own session, shared: presence + Share, teammate: presence + role
- **Raw combinations:** 54
- **Unguarded:**
  - a session on someone else's Host shown before `sharedHosts` and the store feed have answered (both empty at launch): useOnSharedHost is false, so OwnerShare renders a Share button and share sheet for a session you don't own
  - useOnSharedHost true (store feed) while the RoleChip's own subscription has no item yet, or lists no such session: the teammate header shows neither Share nor a role
  - sharing.sharedSessions fails for the new epoch: the handler returns without writing, `known.epoch` stays behind, nothing retries, and the previous connection's ids keep the people glyph and presence on
  - refreshSharedSessions(hostKey) after a share/revoke and the per-epoch read overlap: answers are written in arrival order, so the older list can replace the newer
- **Arrives asynchronously:** sharing.withMe (two subscriptions); sharing.presence; sharing.sharedSessions; Host connection epoch
- **Tests:** apps/desktop/src/renderer/features/sharing/data/feeds.test.ts (not read); none found for HeaderShare

### 14-7 · Share sheet (Share this session)

**Medium** · temporal · size M · product-of-flags, sequence-in-flags, split-decision

- **Component:** `ShareDialog / ShareForm / Access (PersonRow)`
- **Where:** `apps/desktop/src/renderer/features/sharing/ui/ShareDialog.tsx:51`, `apps/desktop/src/renderer/features/sharing/ui/ShareDialog.tsx:61`, `apps/desktop/src/renderer/features/sharing/ui/ShareForm.tsx:152`, `apps/desktop/src/renderer/features/sharing/ui/ShareForm.tsx:170`, `apps/desktop/src/renderer/features/sharing/ui/ShareForm.tsx:176`
- **Decided by:**
  - `accounts view` (usePolarisAccounts()): null (not answered)|no signed-in account|accounts
  - `busy` (useState): false|true
  - `refusal` (useState): null|string
  - `isLogin(login)` (useState text): false|true
  - `shares` (useState): null (loading)|[] (none, or the read failed)|rows
  - `PersonRow.busy` (useState): false|true
- **Intended states:** accounts loading, signed out, form idle, sharing, refused, access list loading, access list, renewing or revoking
- **Raw combinations:** 144
- **Unguarded:**
  - accounts feed not answered yet (view null): `accounts` is [] and the sheet shows 'Sign in with GitHub' to a signed-in user until the first item
  - sharing.list fails: shares becomes [], and Access returns null as if nobody had access; no error and no retry
  - renew or revoke refused: `sent.then` ignores the result, clears busy and reloads; the person keeps access and nothing says the revoke failed
  - share in flight while the user types the next handle: the success branch runs setLogin('') and wipes it; the input isn't disabled while busy
  - the chosen account signs out while the sheet is open: `account` silently falls back to another account and the share goes out as that one
- **Arrives asynchronously:** accounts feed; sharing.list; sharing.share; sharing.renew / sharing.revoke
- **Tests:** none found for ShareDialog/ShareForm/Access (sharing/model/copy.test.ts and login.test.ts cover copy)

### 14-8 · Sidebar → Shared with you → invite card

**Medium** · temporal · size S · sequence-in-flags, product-of-flags

- **Component:** `InviteCard with useOpenShared`
- **Where:** `apps/desktop/src/renderer/features/sharing/ui/SharedWithYou.tsx:27`, `apps/desktop/src/renderer/features/sharing/ui/SharedWithYou.tsx:30`, `apps/desktop/src/renderer/features/sharing/ui/SharedWithYou.tsx:56`, `apps/desktop/src/renderer/features/sharing/ui/SharedWithYou.tsx:59`, `apps/desktop/src/renderer/features/sharing/ui/SharedWithYou.tsx:72`
- **Decided by:**
  - `busy` (useState): false|true
  - `failure` (useState): null|string
  - `waiting for sharedHosts` (store subscription + 15 s timer in a closure): no|waiting
  - `decline in flight` (promise, not held in state): no|yes
- **Intended states:** idle, accepting, accepted, waiting for the Host to list, opened, accept failed, declining, decline failed
- **Raw combinations:** 16
- **Unguarded:**
  - accept succeeds but main doesn't list the Host as shared within 15 s: the timer only unsubscribes; busy is false, failure is null, and the session never opens
  - Decline sets no busy and reads no result: Open stays enabled after Decline (accept and decline both in flight for one invite), and a refused decline is silent
  - accept succeeded and the invite leaves the feed: the card unmounts while the wait is still subscribed, so the session can be selected up to 15 s later, wherever the user is by then
- **Arrives asynchronously:** sharing.invite.accept reply; sharing.invite.decline reply; connection store sharedHosts; 15 s timer
- **Tests:** none found

## Desktop App · attachments

### 01-2 · Conversation → sent image thumbnail and its viewer dialog

**Medium** · derived · size S · product-of-flags, split-decision

- **Component:** `SentAttachments / Thumbnail / Viewer / useFull`
- **Where:** `apps/desktop/src/renderer/features/attachments/ui/SentAttachments.tsx:40-53`, `apps/desktop/src/renderer/features/attachments/ui/SentAttachments.tsx:71-93`, `apps/desktop/src/renderer/features/attachments/ui/SentAttachments.tsx:105-107`, `apps/desktop/src/renderer/features/attachments/ui/SentAttachments.tsx:131-132`
- **Decided by:**
  - `full` (useFull() local state): null (loading and failed are the same value)|url
  - `thumb` (usePreview() PreviewState): loading|ready|failed
  - `open` (SentAttachments useState): null|attachment
- **Intended states:** thumbnail loading, thumbnail ready, no preview, viewer loading, viewer showing thumbnail while full loads, viewer showing full image, viewer: image gone
- **Raw combinations:** 12
- **Unguarded:**
  - full=null because readStaged returned null + thumb failed: the viewer says 'Loading the image…' forever; there is no failed branch because useFull cannot tell 'not yet' from 'gone'
  - thumb failed ('No preview') + click: the thumbnail button still opens the viewer for a file the thumbnail already knows is unreadable
  - full=null (gone) + thumb ready (from Cache Storage): the viewer shows the small thumbnail stretched, with no sign the full image is unavailable
- **Arrives asynchronously:** files.read of the staged file on the Host (readStaged); preview load from Cache Storage / Host
- **Traced bug (not run):** After the staged file is deleted on the Host (Settings → Attachments → Clear now, or the cleanup policy) and no cached preview exists, the thumbnail shows 'No preview'; clicking it opens the dialog, useFull's readStaged resolves null and returns without setting anything (SentAttachments.tsx:78-79), thumb is failed, so src stays null and line 132 shows 'Loading the image…' indefinitely.
- **Tests:** none found for SentAttachments (features/attachments/preview.test.ts covers preview.ts only)

### 01-3 · Settings → Attachments → Host card

**Low** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `HostCard / useCleanup`
- **Where:** `apps/desktop/src/renderer/features/attachments/ui/AttachmentsPage.tsx:231-265`, `apps/desktop/src/renderer/features/attachments/ui/AttachmentsPage.tsx:116-129`, `apps/desktop/src/renderer/features/attachments/useCleanup.ts:20-34`, `apps/desktop/src/renderer/features/attachments/useCleanup.ts:36-52`
- **Decided by:**
  - `connected` (host.status.state): true|false
  - `supported` (host.status.capabilities): true|false
  - `state` (useCleanup local state, never reset): loading|failed|ready
  - `busy` (ClearRow useState): true|false
- **Intended states:** not connected, too old, asking, failed, ready, clearing
- **Raw combinations:** 24
- **Unguarded:**
  - state failed + Host reconnects: `enabled` flips and load() runs, but state is never set back to loading, so the old failure line (or stale ready data) shows as current until the new answer lands; failed has no retry of its own
  - two load() calls in flight (a refused save's reload and a clear's reload, or a reconnect): no revision guard, so the older answer can land last and overwrite newer settings/usage
  - optimistic save + concurrent load: a reload that started before the save lands after it and reverts the select to the old policy until the next load
- **Arrives asynchronously:** attachments.settings RPC; attachments.setSettings RPC; attachments.clear RPC; Host Connection State
- **Tests:** features/attachments/ui/AttachmentsPage.test.tsx, features/attachments/cleanup.test.ts

## Desktop App · editor-finder

### 04-3 · Go to file (Cmd-P file finder)

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `FileFinder Results / useSearch`
- **Where:** `apps/desktop/src/renderer/features/editor-finder/FileFinder.tsx:31`, `apps/desktop/src/renderer/features/editor-finder/FileFinder.tsx:41`, `apps/desktop/src/renderer/features/editor-finder/FileFinder.tsx:98`, `apps/desktop/src/renderer/features/editor-finder/FileFinder.tsx:125`
- **Decided by:**
  - `search.kind` (useState in useSearch (last answer, never reset)): idle|ready|failed
  - `search.query vs query.text` (stored on ready but never compared): same|older query
  - `query.text` (parseQuery(raw)): empty|text
  - `recentRows.length` (useRecent store): 0|n
- **Intended states:** recent files, no recent files, searching, hits, no files match, failed
- **Raw combinations:** 24
- **Unguarded:**
  - text typed, request in flight, search still idle (or the previous answer had no hits) and no matching recents: CommandEmpty says 'No files match' before any answer exists; there is no searching state
  - search=ready for an older query while a new one is in flight: the older query's hits are listed under the new text (`search.query` is stored and never checked)
  - search=failed then the field is cleared: the effect returns early without resetting, so with no recents the empty line shows the old error instead of 'No recent files'; the same error also stays up while the next query is in flight
- **Arrives asynchronously:** files.searchPaths per keystroke on the Workspace's Host
- **Traced bug (not run):** Open Cmd-P in a Workspace with no matching recent files and type: `search` is still {kind:'idle'} so hits=[] and CommandEmpty renders 'No files match' until files.searchPaths answers (FileFinder.tsx:98-101, 125-131); on a remote Host that is visible for the whole round trip.
- **Tests:** none found for the component (editor-finder/model.test.ts covers parseQuery/rows only)

### 04-4 · Find in workspace (Cmd-Shift-F)

**Medium** · temporal · size S · product-of-flags, sequence-in-flags

- **Component:** `WorkspaceSearch Results / useGrep`
- **Where:** `apps/desktop/src/renderer/features/editor-finder/WorkspaceSearch.tsx:51`, `apps/desktop/src/renderer/features/editor-finder/WorkspaceSearch.tsx:60`, `apps/desktop/src/renderer/features/editor-finder/WorkspaceSearch.tsx:103`, `apps/desktop/src/renderer/features/editor-finder/WorkspaceSearch.tsx:181`, `apps/desktop/src/renderer/features/editor-finder/WorkspaceSearch.tsx:211`
- **Decided by:**
  - `results.kind` (useState in useGrep (last answer; not keyed to the options that produced it)): idle|ready|failed
  - `pattern` (useState): empty|text
  - `regex / caseSensitive` (useState toggles): 4 combinations
  - `settle timer / request in flight` (setTimeout 150 ms then files.grep): none|waiting|in flight
- **Intended states:** hint (empty pattern), searching, matches, no matches, failed
- **Raw combinations:** 72
- **Unguarded:**
  - pattern typed, 150 ms settle plus grep in flight, results still idle: CommandEmpty reads 'No matches' although nothing has been searched
  - results=ready from the previous pattern or toggles while the new search runs: the old files and the footer count show against the new pattern, with nothing marking them as stale
  - results=failed (a bad regex) then the pattern is fixed: the old error stays as the empty line until the new answer lands
- **Arrives asynchronously:** files.grep after a 150 ms settle timer
- **Traced bug (not run):** Open Cmd-Shift-F and type a pattern: until the timer fires and files.grep answers, `results` is {kind:'idle'} mapped to files=[] and the empty line is 'No matches' (WorkspaceSearch.tsx:181, 211-217).
- **Tests:** none found for the component (editor-finder/searchModel.test.ts covers groupHits/resultsLabel)

## Desktop App · browser

### 01-4 · Output → Browser tab (tabs, toolbar, URL bar, pick mode)

**Medium** · temporal · size M · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `BrowserPane / Toolbar / UrlBar / usePick`
- **Where:** `apps/desktop/src/renderer/features/browser/BrowserPane.tsx:156-173`, `apps/desktop/src/renderer/features/browser/BrowserPane.tsx:203-216`, `apps/desktop/src/renderer/features/browser/BrowserPane.tsx:227`, `apps/desktop/src/renderer/features/browser/BrowserPane.tsx:277-283`, `apps/desktop/src/renderer/features/browser/BrowserPane.tsx:334-361`
- **Decided by:**
  - `tabs.ready` (useBrowserUi store (main's Snapshot)): true|false
  - `tabs.tabs` (useBrowserUi store): empty|non-empty
  - `active` (tabs.active looked up in tabs.tabs): null|tab
  - `adding` (BrowserPane useState): true|false
  - `picking` (usePick useState (a tab id)): null|the active tab|another tab
  - `active.agentDriving` (tab event feed): true|false
  - `devtools` (Toolbar useState, not per tab): true|false
  - `draft` (UrlBar useState): null|text
  - `error` (UrlBar useState): true|false
- **Intended states:** not ready, empty (no tabs), tab showing, adding a tab, editing the URL, navigation failed, picking an element, agent driving the tab, DevTools open
- **Raw combinations:** 1152
- **Unguarded:**
  - devtools=true + the active tab changes: the one boolean follows the Toolbar, not the tab, so tab B's button reads 'Close DevTools' and its click sends open:false for a tab whose DevTools were never open (and tab A's stay open)
  - tabs non-empty + active null + ready (after Closed, before main's Activated): the tab strip and the 'Open a host address' empty state render together, and the URL bar switches to open-a-tab mode with autofocus
  - picking = tab A + user switches to tab B: `on` is false, the 'Click an element' strip and pressed state vanish while A's pick is still live in main; toggling on B overwrites `picking`, so A's pick can no longer be cancelled from here
  - pick on + agent starts driving: the Driving strip and the Picking strip both show until cancelPick's answer returns
  - error=true + blur or tab switch: draft is cleared but error is only cleared by typing or Esc, so the red border stays around the real URL (and carries over to another tab)
  - draft being typed + an agent opens a tab (Opened makes it active): ↵ navigates the agent's new tab with the user's text
- **Arrives asynchronously:** browser tab events from main (Snapshot/Opened/Changed/Activated/Closed); browser.pick result; browser.navigate / browser.openTab result; agentDriving changes with the session's Turn
- **Traced bug (not run):** Open DevTools on one tab, then click another tab: Toolbar is not keyed by tab and `devtools` (BrowserPane.tsx:227) stays true, so the button reads 'Close DevTools' and line 282 sends browser.devtools open:false for the second tab. Closing the DevTools window itself also leaves the flag true.
- **Tests:** features/browser/model.test.ts, pick.test.ts, placement.test.ts (model and helpers; no BrowserPane component test found)

## Desktop App · command-install

### 01-5 · Settings → About → Command line card, and the 'Install polaris command' setup row under the title bar

**Medium** · derived · size M · product-of-flags, sibling-conditionals, sequence-in-flags

- **Component:** `CommandInstallCard / CommandStatus / CommandInstallSetup / commandInstallStore`
- **Where:** `apps/desktop/src/renderer/features/command-install/store.ts:7-11`, `apps/desktop/src/renderer/features/command-install/store.ts:23-26`, `apps/desktop/src/renderer/features/command-install/store.ts:28-41`, `apps/desktop/src/renderer/features/command-install/store.ts:43-58`, `apps/desktop/src/renderer/features/command-install/store.ts:60-68`
- **Decided by:**
  - `view` (commandInstallStore): null|unsupported|supported
  - `view.available` (commandInstallStore): true|false
  - `link.state` (view.links for the chosen location): absent|installed|conflict
  - `link.onPath` (view.links): true|false
  - `problem` (commandInstallStore): null|message
  - `busy` (commandInstallStore): true|false
  - `view.dismissed` (commandInstallStore): true|false
- **Intended states:** reading, unsupported (hidden), daemon not installed, not installed, installing/uninstalling, installed, installed but not on PATH, conflict, failed
- **Raw combinations:** 288
- **Unguarded:**
  - view null + problem set (the first read failed): 'Reading command installation…' and the failure line render together, the select and button stay disabled, and nothing retries until the card remounts
  - link absent or conflict + onPath false: the 'Add … to PATH' instructions show for a command that is not installed (line 95 never checks link.state), alongside 'Install the local daemon … first' when available is false
  - busy + a refresh request (Host connects during an install): refreshCommandInstall returns early and is dropped, not queued, so availability stays stale after the change
  - dismiss in flight (no busy) + Install clicked: both answers carry a whole view; if the dismiss answer lands last it overwrites the installed state with the pre-install view
  - problem from a failed change + setup row: the row's caption becomes the error text while its buttons still offer the same action; the problem persists across later successful refreshes only until receive() clears it
- **Arrives asynchronously:** commandInstall.get; commandInstall.change; commandInstall.dismiss; local Host connecting
- **Traced bug (not run):** If commandInstall.get answers with an error (or throws) on first read, receive()/the catch set only `problem` (store.ts:25,39) and view stays null, so CommandStatus renders line 91 'Reading command installation…' and line 110's failure together, permanently for that mount.
- **Tests:** features/command-install/store.test.ts, features/command-install/CommandInstall.test.tsx

## Desktop App · composer

### 01-11 · Composer → the `/` Skills and Slash Commands menu and the `@` file picker

**Medium** · derived · size M · product-of-flags, sibling-conditionals, split-decision, sequence-in-flags

- **Component:** `PromptEditor (useMenu) / useMentionPicker / CommandMenu / MentionMenu / useHarnessCommands`
- **Where:** `apps/desktop/src/renderer/features/composer/ui/PromptEditor.tsx:85-98`, `apps/desktop/src/renderer/features/composer/ui/PromptEditor.tsx:110-118`, `apps/desktop/src/renderer/features/composer/ui/PromptEditor.tsx:256-275`, `apps/desktop/src/renderer/features/composer/ui/PromptEditor.tsx:354-376`, `apps/desktop/src/renderer/features/composer/ui/useMentionPicker.ts:20-21`
- **Decided by:**
  - `typed` (editor's typed-word hook → useState): null|/ or $ word|@ word
  - `dismissed` (useState (the word esc was pressed on)): equals the word|not
  - `props.options` (useHarnessCommands listing): empty|non-empty
  - `props.loading` (useHarnessCommands: enabled && wanted with nothing cached or fetched): true|false
  - `props.notice` (daemonNotice (outdated Daemon)): null|notice
  - `mention.results.query` (useMentionResults state, kept after the picker closes): null|older query|current query
  - `mention.results.rows` (useMentionResults state): empty|rows
  - `mention.results.failed` (useMentionResults state): null|message
  - `index` (one useState shared by both lists): in range|past the end (clamped)
- **Intended states:** no menu, commands loading, command list, daemon notice, placement notice, mentions searching, mention rows, mention search failed
- **Raw combinations:** 1152
- **Unguarded:**
  - loading + no options + harness or cwd null: useHarnessCommands has no key, its effect never asks, and `loading` is `enabled && wanted` forever, so a `/` word shows 'Reading skills and commands…' with no end
  - waiting + esc on the word: `waiting` ignores `dismissed`, so the loading card stays up after Esc while the editor's menu.open() already says closed (↵ sends the message under a visible menu)
  - a new `@` word + results left from an earlier `@` session: the state is not reset when the query goes null, so the old query's rows (or its 'failed' line) show until the new answer; ↵/⇥ are swallowed (rows guarded by the query check, pick does nothing) while a mouse click picks the stale row unguarded
  - @ query answered with zero rows and no failure: showsResults is false, the picker disappears and nothing says 'no matches' (the same render as 'no picker'), though MentionMenu's rows-empty branch would say 'Searching files…'
  - index left at N by one list + the other list opens: the highlight starts at row N (only a pick resets it), and the two lists each clamp it their own way
  - which panel shows is decided in three places from different inputs: `mention.shown` (hook), `open || waiting || notice` (PromptEditor) and `notice !== null` / `menu === null && !loading` (CommandMenu)
- **Arrives asynchronously:** harness.commands RPC (asked on first focus); mention file search per query; machine install flow (daemon notice)
- **Traced bug (not run):** live.ts:77-81 returns loading: enabled && wanted when nothing is cached, including when `key` is null because harness or cwd is null (the effect at 61-62 returns without asking). useComposerCommands passes enabled = the Host's harness.commands capability regardless of cwd, so on a composer with no directory or Harness yet (the new-session page before one is picked), focusing the prompt and typing `/` shows 'Reading skills and commands…' until a cwd and Harness exist.
- **Tests:** features/composer/ui/PromptEditor.test.tsx, features/composer/model/commands.test.ts, notice.test.ts, mentions.test.ts (no test for live.ts found)

## Desktop App · computer-use

### 01-12 · Orchestrator empty panel → 'Let agents use apps on this Mac' first-run card (and the Host page's setup well)

**Low** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `OnboardingCard / Live with useComputerUseActions`
- **Where:** `apps/desktop/src/renderer/features/computer-use/ui/OnboardingCard.tsx:16-30`, `apps/desktop/src/renderer/features/computer-use/ui/OnboardingCard.tsx:102-122`, `apps/desktop/src/renderer/features/computer-use/ui/OnboardingCard.tsx:148-160`, `apps/desktop/src/renderer/features/computer-use/hooks.ts:29-35`, `apps/desktop/src/renderer/features/computer-use/hooks.ts:79-101`
- **Decided by:**
  - `closed` (useState seeded from localStorage): true|false
  - `feed.status.state` (computerUse.watch feed (null until first status)): undefined|NoDesktop|Off|NeedsSetup|Ready
  - `started` (Live useState, set by an effect, lost on unmount): true|false
  - `actions.opened` (useComputerUseActions useState, one per hook instance): undefined|null|screen-recording
  - `actions.busy` (useComputerUseActions useState, one boolean for every action): true|false
- **Intended states:** settled (hidden), waiting for status, already ready (never shown), step: turn on and open setup, step: pane opened, waiting, step: Screen Recording, ready (Done)
- **Raw combinations:** 120
- **Unguarded:**
  - started lost + Ready: the card unmounts with the empty panel (or when the Host drops), so finishing setup and coming back gives Ready with started=false: no ready view, and the onboarding key is never settled; turning computer use Off later brings the first-run card back
  - opened set + the user closes System Settings without granting: the well keeps 'Drag it in, then turn it on · this card updates when it's on' until the switch is turned off; nothing ends the waiting step
  - opened is per hook instance: opening setup from the transcript's inline prompt or this card leaves the Host page's well on the '0 of 2 permissions' copy, and the reverse
  - busy shared by enable, openSetup, checkAgain, remove and add: one boolean stands for five different in-flight actions, so the switch, the step button, Remove and the confirm panel all disable for any of them and a failed openSetup (status === null) leaves no trace beyond the toast
- **Arrives asynchronously:** computerUse.watch feed; computerUse.enable / openSetup / status RPCs; macOS permission grants outside Polaris; window focus refresh
- **Tests:** features/computer-use/ui/OnboardingCard.test.tsx, features/computer-use/model.test.ts

## Desktop App · devices

### 04-2 · Settings -> Devices (reach map, Linked devices, Link a device)

**Medium** · temporal · size M · sequence-in-flags, sibling-conditionals, product-of-flags

- **Component:** `Devices / useDevices / DeviceRow`
- **Where:** `apps/desktop/src/renderer/features/devices/useDevices.ts:87`, `apps/desktop/src/renderer/features/devices/useDevices.ts:95`, `apps/desktop/src/renderer/features/devices/useDevices.ts:105`, `apps/desktop/src/renderer/features/devices/useDevices.ts:120`, `apps/desktop/src/renderer/features/devices/DevicesPage.tsx:48`
- **Decided by:**
  - `answered[host].kind` (useState in useDevices, replaced only when Promise.all over every Host resolves): offline|unsupported|loading|failed|ready
  - `host.status.state (roster)` (useApp hosts prop): connected|reconnecting|offline|needs-attention
  - `watched.get(hostKey)` (devices.watch feed): absent|device list
  - `link.panel.kind` (useLink): closed|starting|waiting|ended
  - `busy` (useState in DeviceRow): null|Unlinking…|Sharing…
  - `devices.length` (devicesOf(relays)): 0|n
- **Intended states:** checking, no relay host, no devices, devices, linking, link ended, row busy
- **Raw combinations:** 960
- **Unguarded:**
  - Host now offline in the roster but its answered row is still `ready` (the reload waits on Promise.all of every Host, so one slow Host holds all rows): the reach map draws its live route and `canLink` keeps 'Link a device' offered
  - A Host added to the roster after mount has no row at all (not even 'Checking…') until every Host has answered; `answered` is seeded with pending() only once
  - panel=waiting and canLink=false with no devices: the QR code keeps waiting while the empty line under it says 'Turn on the Polaris Relay for a host to link a device.'
  - DeviceRow busy cleared (finally) before the reload's answer lands: the unlinked device's row is enabled again and Unlink can be confirmed a second time, toasting "Couldn't unlink"
  - panel=ended: the ended line stays under the list beside a fresh 'Link a device' button until the next start or close
- **Arrives asynchronously:** relayRoute.status and devices.list per Host; devices.watch feed items and end; devices.startLink / devices.finishLink; devices.unlink / devices.share then reload
- **Tests:** apps/desktop/src/renderer/features/devices/DevicesPage.test.tsx, apps/desktop/src/renderer/features/devices/model.test.ts, apps/desktop/src/renderer/features/devices/reach.test.ts

## Desktop App · empty

### 06-6 · First run / a Host with no Workspaces: the setup card

**Medium** · derived · size S · split-decision, product-of-flags

- **Component:** `HostStage (AddWorkspaceRow, StartRow)`
- **Where:** `apps/desktop/src/renderer/features/empty/ui/HostStage.tsx:36`, `apps/desktop/src/renderer/features/empty/ui/HostStage.tsx:46`, `apps/desktop/src/renderer/features/empty/ui/HostStage.tsx:79`, `apps/desktop/src/renderer/features/empty/ui/HostStage.tsx:82`, `apps/desktop/src/renderer/features/empty/ui/HostStage.tsx:99`
- **Decided by:**
  - `host.status.state` (useApp hosts): connected|reconnecting|offline|needs-attention
  - `host.status.host` (useApp hosts (HostInfo, independent of state)): null|HostInfo
  - `selection.pane === 'new-session'` (useSelection()): true|false
- **Intended states:** Host connected: both rows live, Host not connected: both rows locked, starting a session
- **Raw combinations:** 16
- **Unguarded:**
  - state != connected with status.host kept from the last connection: 'Choose folder' is disabled while 'Start session' is enabled in the same card
  - state = connected with status.host = null: 'Choose folder' is enabled while Start is locked 'Needs a connected host'
  - the two rows ask 'is this Host usable' of different fields, and useReadyLine(host) is a third reading for the caption
- **Arrives asynchronously:** Connection State feed
- **Tests:** empty/model.test.ts (copy only); none for the rows

## Desktop App · onboarding

### 07-7 · Onboarding → Welcome: 'Found on this Mac' and the tagline's Harness names

**Medium** · derived · size S · product-of-flags

- **Component:** `Welcome / useAvailability`
- **Where:** `apps/desktop/src/renderer/features/onboarding/ui/useAvailability.ts:7`, `apps/desktop/src/renderer/features/onboarding/ui/useAvailability.ts:11`, `apps/desktop/src/renderer/features/onboarding/ui/useAvailability.ts:28`, `apps/desktop/src/renderer/features/onboarding/ui/Welcome.tsx:29`, `apps/desktop/src/renderer/features/onboarding/ui/Welcome.tsx:70`
- **Decided by:**
  - `canAsk` (useApp: local Host present with capability harness.availability): true|false
  - `report` (useState in useAvailability): null|{value}|{value:null} (request failed)
  - `sshHosts` (onboarding store, null until onboarding.found answers): null|0|n
- **Intended states:** looking, found harnesses, found none, could not look
- **Raw combinations:** 18
- **Unguarded:**
  - canAsk false (local Daemon not connected yet) or request in flight: availability null renders as 'No agents yet' (foundLine) and the tagline names the catalogue's first two Harnesses, the same as a real empty answer
  - request failed (value null) is also 'No agents yet'; nothing distinguishes it and it is not asked again
  - sshHosts null (not read yet) + availability answered empty: 'No agents yet' before the ssh hosts arrive, then the line changes
- **Arrives asynchronously:** local Host connecting and announcing capabilities; harness.availability answer; onboarding.found answer
- **Traced bug (not run):** On first launch the Welcome shows as soon as settings.get answers; until the local Daemon is connected and harness.availability returns, the footer reads 'Found on this Mac No agents yet' and the tagline lists catalogue names, then both change once the answer lands (useAvailability returns null for not-asked, in-flight and failed alike; onboarding/model.ts foundLine maps null to no harnesses).
- **Tests:** none found for Welcome or useAvailability in this shard (onboarding/model has pure copy helpers)

## Desktop App · open-folder

### 07-8 · ⌘O Open folder dialog (Add workspace)

**Medium** · temporal · size M · sequence-in-flags, product-of-flags

- **Component:** `Browser / Body / useOpenFolder`
- **Where:** `apps/desktop/src/renderer/features/open-folder/useOpenFolder.ts:22`, `apps/desktop/src/renderer/features/open-folder/useOpenFolder.ts:25`, `apps/desktop/src/renderer/features/open-folder/useOpenFolder.ts:41`, `apps/desktop/src/renderer/features/open-folder/useOpenFolder.ts:48`, `apps/desktop/src/renderer/features/open-folder/useOpenFolder.ts:81`
- **Decided by:**
  - `busy` (useState in useOpenFolder): true|false
  - `error` (useState in useOpenFolder, cleared only when the next open starts): null|message
  - `picked / host` (useState in Body; Browser is keyed by host.key): same Host as the open in flight|another Host
  - `browsable(host)` (Host Connection State): true|false
  - `native folder picker` (dialog.pickFolder promise in finder(); busy not set while it is up): closed|open
  - `create step` (files.create then git.init then path() inside create()): none|making|git init|opening
- **Intended states:** browsing, opening a folder, creating a folder, picking in Finder, failed (message under the list), Host unavailable
- **Raw combinations:** 128
- **Unguarded:**
  - busy on Host A + user changes Host: HostStrip (and Ctrl+Tab in actionFor) are not gated by busy; Browser remounts for Host B with busy false, and A's pending path() still runs closeFolder() and selectWorkspace/startNewSessionIn for A
  - busy + Host stops being browsable: Unavailable replaces Browser (keyed), same orphaned completion
  - error set + user steps into another folder or types: the earlier folder's error stays under the new listing until another open is tried
  - native picker open + busy false: rows and the path field stay enabled behind it; a row opened meanwhile races the picker's path()
  - create: busy is set false between git.init and path() setting it true again, and a git init failure reports an error for a folder that was already made
- **Arrives asynchronously:** createShowFolder (workspace registration over the Host's Daemon); files.create; git.init; dialog.pickFolder; Host Connection State
- **Traced bug (not run):** Start opening a folder on a slow Host, then click another Host in the strip (or Ctrl+Tab) while the field is disabled: the dialog shows the second Host's browser, and when the first open completes it closes the dialog and selects the first Host's Workspace (useOpenFolder.ts:38-44 runs on the unmounted Browser's closure).
- **Tests:** none found for OpenFolderDialog or useOpenFolder (open-folder has model.test.ts and rows.test.ts)

## Desktop App · sessions

### 12-7 · Sidebar → a Lead's worker row (state word, 'waiting · 2m', hover)

**Low** · derived · size S · split-decision, product-of-flags

- **Component:** `WorkerMeta / AttemptMeta`
- **Where:** `apps/desktop/src/renderer/features/sessions/ui/LeadGroup.tsx:120`, `apps/desktop/src/renderer/features/sessions/ui/LeadGroup.tsx:173`, `apps/desktop/src/renderer/features/sessions/ui/LeadGroup.tsx:201`, `apps/desktop/src/renderer/features/sessions/ui/LeadGroup.tsx:205`
- **Decided by:**
  - `row.state` (LeadWorker (model/leadGroups.ts WorkerState, 17 values, includes waiting-slot and waiting-background)): 17 worker states
  - `row.waiting` (LeadWorker, from the phase 'waiting-on-background'): null|PhaseWaiting
  - `row.slotSince` (LeadWorker, from the Host's resources): null|time
- **Intended states:** setting up, setup failed, waiting on background work, waiting for a slot, blocked, a state word, age
- **Raw combinations:** 68
- **Unguarded:**
  - glyph, tone and word come from shownWorker(row), which reads row.state, while the meta text re-decides from row.waiting then row.slotSince: with both set the row says 'waiting' with the background hover while its state (and glyph) is waiting-slot
  - slotSince !== null on a row whose state is not waiting-slot (blocked, needs-you, review): the meta says 'waiting · Nm' for a slot and drops the state's word and the blocked hover
  - waiting !== null on a state other than waiting-background: the needs-you or failed tone is kept on text that only says 'waiting'
- **Tests:** features/sessions/model/workerCopy.test.ts and leadGroups.test.ts cover the model; none found for the row's meta

## Desktop App · userAccess

### 15-10 · Settings → Hosts → Desktop apps card, and the 'is asking' Allow/Deny toast

**Medium** · temporal · size M · sequence-in-flags, split-decision

- **Component:** `UserAccessWatcher (`asked` map, ask/settle) + DesktopAppsCard RequestRow`
- **Where:** `apps/desktop/src/renderer/features/userAccess/Watcher.tsx:15`, `apps/desktop/src/renderer/features/userAccess/Watcher.tsx:22`, `apps/desktop/src/renderer/features/userAccess/Watcher.tsx:30`, `apps/desktop/src/renderer/features/userAccess/Watcher.tsx:43`, `apps/desktop/src/renderer/features/userAccess/Watcher.tsx:85`
- **Decided by:**
  - `userAccess[hostKey]` (zustand store set from the userAccess.watch feed; removed on end or cleanup): undefined|waiting|held|denied view
  - `asked` (module-level Map of host+request → toast id): absent|toast up
  - `state.requests` (feed): open|answered or gone
  - `Host connection / roster` (useApp hosts (state, epoch, label) joined into one string): connected|away|renamed
  - `allow/deny in flight` (not held anywhere): none|allow|deny
- **Intended states:** no access info, waiting, denied, held, nothing asking, held, request asking, request being answered
- **Raw combinations:** 32
- **Unguarded:**
  - feed ended or Host disconnected with a request toast up: end and cleanup (Watcher.tsx:85, 89-92) clear the store entry but never call settle, so the infinite-duration Allow/Deny toast stays for a Host that is away while the Desktop apps card has already disappeared
  - the same request is answerable from the toast and from RequestRow, and neither has a pending state: Allow then Deny (or Allow twice) can both be sent before the feed removes the request
  - ask() never reads state.standing: a view that lists requests while this app is not 'held' would still raise Allow/Deny toasts, though the card (DesktopAppsCard.tsx:57) hides the same requests
  - Host renamed: the roster string changes, the feed restarts, and the toast already up keeps the old label (asked skips it)
- **Arrives asynchronously:** userAccess.watch items and end; Connection State / epoch; userAccess.allow / deny results
- **Tests:** features/userAccess/userAccess.test.tsx

## Desktop App · routes

### 15-11 · The shell's stage and overlays: mode, session pane vs new-session vs shared session vs Settings, and Mission Control / palette / shortcut help / Open folder

**Medium** · temporal · size L · product-of-flags, sequence-in-flags

- **Component:** `createNavigation (NavState patches, startNewSessionIn, shown())`
- **Where:** `apps/desktop/src/renderer/routes/navigation.ts:42`, `apps/desktop/src/renderer/routes/navigation.ts:183`, `apps/desktop/src/renderer/routes/navigation.ts:226`, `apps/desktop/src/renderer/routes/navigation.ts:255`, `apps/desktop/src/renderer/routes/navigation.ts:273`
- **Decided by:**
  - `mode` (NavState): orchestrate|review|edit|data|traces|… (ViewId)
  - `pane` (NavState): session|new-session
  - `settings` (NavState): null|{section, adding}
  - `shared` (NavState): null|{hostKey, sessionId}
  - `jumpOpen / paletteOpen / helpOpen` (NavState, three booleans): true|false each
  - `folder` (NavState): null|{hostKey}
  - `ensureWorkspace in flight` (a promise per startNewSessionIn call, guarded only by pane and hostKey on return): none|pending (one or several)
- **Intended states:** a mode's view, own session, shared session, new session (ready), new session (waiting for a Workspace), Settings over any of them, exactly one overlay or none
- **Raw combinations:** 256
- **Unguarded:**
  - settings non-null + helpOpen or folder: openSettings (line 413-420) clears only jumpOpen and paletteOpen, so the 'one shell overlay at a time' rule at line 378 does not cover Settings; `set` is a raw patch, so any of the 16 overlay combinations is representable
  - pane=new-session + mode other than orchestrate: setMode (line 330) leaves pane alone, so the new-session pane is still pending under Edit/Data and reappears on return
  - ensureWorkspace resolving after the user re-targeted the new-session pane on the same Host (⌘N in a registered Workspace): the guard at line 276 checks only pane and hostKey, so line 278 overwrites workspaceId with the home Workspace
  - two ensureWorkspace calls in flight for one Host: each resolution patches workspaceId; an id===null result from the older one closes a pane the newer one still needs
  - shown() (line 296-308) re-derives 'what is on stage' from settings, shared, mode, pane, hostKey and sessionId by priority, separately from resolveSelection in selection.ts; every action hand-patches the same five fields (shared, pane, mode, settings, sessionId) to stay consistent
- **Arrives asynchronously:** ensureWorkspace (onboarding's home Workspace); host feed changing hosts and hostModels under a persisted selection
- **Tests:** routes/navigation.test.ts, routes/selection.test.ts, routes/history.test.ts, features/onboarding/ensureWorkspace.test.ts

## Desktop App · store

### 16-6 · Every Host-level view's freshness (onboarding stage, pull request publisher, Output rail baseline) via the Host read model

**Low** · temporal · size M · product-of-flags, sequence-in-flags

- **Component:** `HostModel.synchronized / fromCache (reduceUpdates, applyHostItem, cachedModel, toCached)`
- **Where:** `apps/desktop/src/renderer/store/hostModel.ts:95`, `apps/desktop/src/renderer/store/hostModel.ts:97`, `apps/desktop/src/renderer/store/hostModel.ts:646`, `apps/desktop/src/renderer/store/hostModel.ts:670`, `apps/desktop/src/renderer/store/store.ts:37`
- **Decided by:**
  - `model.synchronized` (Host feed's Synchronized item): true|false
  - `model.fromCache` (cache.get paint, cleared only by a live Snapshot): true|false
  - `host.status.state` (Host list from main (a separate subscription)): connected|reconnecting|offline|needs-attention
  - `hostsListed` (first Host list): true|false
- **Intended states:** nothing yet, painted from cache, live, catching up, live, current, away, last known
- **Raw combinations:** 32
- **Unguarded:**
  - synchronized = true AND Host not connected, or connected again before its resumed feed lands: unlike session feeds (which get an `epoch` reset when their Host leaves connected, store.ts:113-150) the Host model's `synchronized` is never cleared, so readers must pair it with the Host list themselves (Publisher does `connected.has(hostKey) && model.synchronized`; OutputRail and the onboarding model read the flag alone) and a reconnected Host reads as current until its Snapshot arrives
  - fromCache = true AND synchronized = true: `Synchronized` spreads the model and keeps fromCache, so a Synchronized (or Events) that reaches a cached model without a Snapshot first leaves it marked cached forever and toCached returns null, so the cache is never rewritten
  - hostsListed = false with hostModels already painted from cache: Workspaces and sessions exist for Hosts that `hosts` does not list yet, so views keyed on the Host list and views keyed on the models disagree for the first frames
- **Arrives asynchronously:** cache.get result; hosts subscription; per-Host feed (Snapshot, Event, Synchronized); frame queue batching
- **Tests:** store/store.test.ts and store.feeds.test.ts cover the session feed epoch and cache writes; hostModel.test.ts covers Synchronized on a live model; none covers a Host model's synchronized across a reconnect or Synchronized on a cached model

## Already explicit

State the survey found already held in an XState machine, a reducer with named states, or one tagged value behind one switch. These are the examples to copy.

- `apps/desktop/src/renderer/features/accept/model/action.ts`: headerAction(): pending/critical/working/pullNumber folded into one HeaderAction union (accept|paused|working|linked|none); acceptEnd() folds remote/repo/choice/linked into pull|push|commit
- `apps/desktop/src/renderer/features/arcade/model/game.ts`: GameStatus playing|paused|over with a total PAUSED transition table (togglePause)
- `apps/desktop/src/renderer/features/arcade/model/invaders.ts`: stepInvaders: pure step reducer gated on the single status value
- `apps/desktop/src/renderer/features/arcade/model/pong.ts`: stepPong: pure step reducer gated on the single status value
- `apps/desktop/src/renderer/features/attachments/previews.ts`: PreviewState union loading|ready|failed read through previewSrc()'s exhaustive switch
- `apps/desktop/src/renderer/features/browser/model.ts`: applyTabEvents: exhaustive Match.tagsExhaustive fold of tab events; agentOpened(): three booleans folded to stay|dot|show
- `apps/desktop/src/renderer/features/computer-use/model.ts`: cardView(): ComputerUseState folded exhaustively into one CardView union (collapsed|unavailable|off|mac-setup|linux-setup|ready)
- `apps/desktop/src/renderer/features/computer-use/ui/AllowApp.tsx`: Step union idle|typing|confirm rendered through Match.discriminatorsExhaustive
- `apps/desktop/src/renderer/features/constellation/model/fold.ts`: stepFor/applyEvent: a pure fold of ConstellationEvents through Match.tagsExhaustive into the ConstellationRecord (Attempt state, Inspection state, open questions, digests); the Client's copy of the Daemon's reducer.
- `apps/desktop/src/renderer/features/constellation/model/loop/fold.ts`: foldLoop/reached: a Loop's status (running|exited|capped|unchecked|ended) read off its events with Match.tagsExhaustive; hand-up cleared on leaving a stop.
- `apps/desktop/src/renderer/features/constellation/model/loop/view.ts`: loopView: the Loop header (state word, glyph, note, actions) derived from the one LoopData.status through Match per status; a good viewOf(inputs) example, though it returns a flat record of nullable fields rather than a tagged union.
- `apps/desktop/src/renderer/features/data/sql/state.ts`: SqlRun tagged union (idle | running | done | cancelled | failed) per SQL tab in a zustand store, moved only by runSqlTab / cancelSqlRun / setSqlSource, each guarded on the current status and on run identity (settle drops a stale run's answer); not XState or a reducer, but named states with guarded transitions. Results.tsx renders it through one exhaustive chain.
- `apps/desktop/src/renderer/features/data/ui/table/edits/store.ts`: CommitState tagged union (idle | confirming | committing | failed | committed) per Table tab, moved by stageEdit / restage / requestCommit / cancelCommit / runCommit with 'committing' guards; named states, but the views around it re-derive from it plus other values (see 03-4).
- `apps/desktop/src/renderer/features/devices/LinkPanel.tsx`: useLink keeps one LinkPanelState tagged union (closed|starting|waiting|ended) with an attempt counter that drops late answers; LinkPanel renders it through Match.discriminatorsExhaustive.
- `apps/desktop/src/renderer/features/devices/model.ts`: HostRelay tagged union (offline|unsupported|loading|failed|ready) per Host, read through relayLine's exhaustive Match; the per-Host half of Settings -> Devices.
- `apps/desktop/src/renderer/features/editor/explorer/data/sync.ts`: The SyncRun store: startSync/cancelSync/dismissSync move one named-state value per explorer and refuse a second run while one is running (no run identity, though: a late `end` is told apart only by kind).
- `apps/desktop/src/renderer/features/editor/explorer/model/suggest.ts`: Suggestion tagged union (idle|writing|replaced|failed) for the Commit box's 'Write a message', with suggestBlock as its one guard; it is one of the four values 04-8 multiplies.
- `apps/desktop/src/renderer/features/editor/explorer/model/sync.ts`: SyncRun tagged union (idle|running|failed) plus the pure syncView(input) that derives the whole Sync bar and status-bar item (standing, primary, menu, running, failure, away) from facts, run and Connection State.
- `apps/desktop/src/renderer/features/editor/menu/entries.ts`: serverStateOf() derives one ServerState tagged union (none | starting | ready) from two stores; the menu rows are built from it as data
- `apps/desktop/src/renderer/features/editor/origins/data.ts`: Each Host's Origins answer is one HostAnswer tagged union (pending | offline | answered) settled per Host; the card derives everything from mergeLine()
- `apps/desktop/src/renderer/features/editor/prediction/card/managed.ts`: Managed model server setup states read ManagedServerPhase (protocol tagged union) through Match.tag only
- `apps/desktop/src/renderer/features/editor/prediction/card/model.ts`: Not a machine: completionCard()/cardKind() derive one CardKind (14 named kinds) and the whole card view from CardInput; good derived-view example, though it never sees the store's `loaded` flag (finding 05-5)
- `apps/desktop/src/renderer/features/editor/runtime/store.ts`: BufferStatus tagged union (loading | ready | binary | too-large | missing | error); the ready model is stepped by the pure reducer step() in model/buffer.ts (unlisted). The flags beside it are finding 05-7
- `apps/desktop/src/renderer/features/editor/status/model.ts`: Not a machine: statusView() is one pure derived view (StatusInput -> StatusView with PillKind), runtime handled by an exhaustive Match over LanguageRuntime tags
- `apps/desktop/src/renderer/features/editor/trust/TrustBanner.tsx`: Local Phase tagged union (asking | submitting | failed) in one useState; setWorkspaceTrust never rejects, so submitting always resolves
- `apps/desktop/src/renderer/features/editor/trust/TrustCard.tsx`: Renders one TrustPhase value from the store (no local flags); busy and the failure line both read phase.kind
- `apps/desktop/src/renderer/features/editor/trust/model.ts`: TrustPhase tagged union (asking | submitting | failed) held per open ask in the trust store; TrustCard renders from it
- `apps/desktop/src/renderer/features/exposure/data/hooks.tsx`: SnapshotState / Loaded tagged unions (loading|ready|failed) for the Exposure snapshot; the transitions between them are still implicit (06-7)
- `apps/desktop/src/renderer/features/extensions/ui/ExtensionsPage.tsx`: Panel union (closed|form|paired) rendered with Match.discriminatorsExhaustive, over useExtensions' PairingsState union
- `apps/desktop/src/renderer/features/extensions/useExtensions.ts`: PairingsState tagged union (loading|failed|ready) for a Host's Pairings
- `apps/desktop/src/renderer/features/harness/listings.ts`: listingOf() folds ModelsState's flags into Listing.state (loading|answered|failed) for the access gate; the view still reads the flags (06-11)
- `apps/desktop/src/renderer/features/machines/AddWsl.tsx`: wslSection() union (hidden|loading|empty|distros) rendered through one exhaustive Match
- `apps/desktop/src/renderer/features/machines/page/DaemonCard.tsx`: consumes useRestart's RestartState union (idle|confirm|restarting|back|failed); read by sibling comparisons, see 06-19
- `apps/desktop/src/renderer/features/machines/page/DiagnosticsRow.tsx`: Step union (idle|exporting|saved) for Export diagnostics, with availability derived by diagnosticsUnavailable()
- `apps/desktop/src/renderer/features/mission-control/ui/MissionControl.tsx`: useReducer over nextPrompt (prompt/state.ts: text, scope chip, drill-in, folds, rounds, gone; events input/drill/back/toggle/round/gone) and nextFocus (model/focus.ts) govern the Mission Control card's prompt, list and focus; list() is one ordered chain over that state
- `apps/desktop/src/renderer/features/mission-control/ui/visits.ts`: createVisitTracker runs the pure nextDwell decider (model/frecency.ts: DwellState/DwellEvent view|tick, dwellDeadline) for what counts as a visit; the tracker only schedules the tick
- `apps/desktop/src/renderer/features/requests/ui/states/SendFailure.tsx`: explanation() switches over FailedOutcome; failureTitle/failureCode use Match.exhaustive
- `apps/desktop/src/renderer/features/review/checkout/model/chip.ts`: chipView(input) folds checkout, Host state, run, clone and removal into one ChipView union (14 kinds); chipAction and blockView match on it exhaustively (see 08-5 for the inputs it drops)
- `apps/desktop/src/renderer/features/review/checkout/run.ts`: RunCommand union (reading|none|found) from useRunCommand; the run itself is derived from the terminal tab's status
- `apps/desktop/src/renderer/features/review/checkout/ui/ChipFace.tsx`: face(view) renders ChipView through Match.discriminatorsExhaustive('kind'): one switch over one value
- `apps/desktop/src/renderer/features/review/data/load.ts`: ReviewDiff union (idle|loading|failed|ready with complete) set only by loadReviewDiff; tested without IPC
- `apps/desktop/src/renderer/features/review/data/pullDetail.ts`: PullDetail union (loading|ok|failed) per pull request in one store, revision-guarded (its consumers fold it to null: 08-10)
- `apps/desktop/src/renderer/features/review/data/source.ts`: pullSource returns PullSourceState (ready | waiting with CheckoutWait none|fetching|failed): a pure viewOf for where a Review's diff comes from
- `apps/desktop/src/renderer/features/review/data/useReviewDiff.ts`: holds the ReviewDiff union in one useState with a liveness guard per source key (a previous ready diff is kept while the next source loads)
- `apps/desktop/src/renderer/features/review/merge/data/reviewers.ts`: SearchState union (idle|searching|ok|failed) for the debounced reviewer search
- `apps/desktop/src/renderer/features/review/merge/data/store.ts`: ActionsState union (loading|ok|failed) per pull request (collapsed by the header: 08-11)
- `apps/desktop/src/renderer/features/review/model/queue.ts`: advanceFrom returns an Advance union (open|done|stay) for where the queue goes after a review or merge
- `apps/desktop/src/renderer/features/review/overview/ui/Walkthrough.tsx`: WalkthroughCard switches once over walkthrough.state (off|waiting|writing|ready|failed) to Waiting/Failed/Written
- `apps/desktop/src/renderer/features/review/traces/model.ts`: TracesAnswer (ready|failed, ± loading) and tracesListRows/RouteChange: the Traces section's view as tagged values decided in one pure function
- `apps/desktop/src/renderer/features/risk/model/answer.ts`: answerOf(TurnSnapshot|null) → Answer (thinking|answered|failed): a pure decider to one tagged union, rendered by AnswerBody; a small viewOf example
- `apps/desktop/src/renderer/features/session/model/polarisCard.ts`: polarisFeed(): one SubagentFeed value (loading|empty|live|stale|away) derived from Connection State, synchronized and Turn count; a viewOf-style function, not a machine
- `apps/desktop/src/renderer/features/session/output/front/store.ts`: XState frontMachine (output/front/machine.ts) run as a pure transition() per session uiKey; governs which Output front tab shows (Subagent show/preview/report) and emits dot/offer effects
- `apps/desktop/src/renderer/features/session/output/gitStatus.ts`: GitFacts tagged union (loading|none|ready) in key-guarded state, so a stale answer for another cwd never shows
- `apps/desktop/src/renderer/features/session/output/rail/model.ts`: activity(): the rail's Activity block as one precedence function over Connection State, pending request, Session State and background tasks; pure and tested per state (not a tagged union, but a single decision point)
- `apps/desktop/src/renderer/features/session/turnDiff.ts`: DiffState tagged union (loading|ready|too-large|error) held in key-guarded state with a cache; consumers still combine it with other values (see 10-4)
- `apps/desktop/src/renderer/features/session/ui/NoticeStrip.tsx`: Notices arrive as the `Notice` tagged union from `notices()` (model/notices.ts) and `NoticeRow` switches over `kind` exhaustively; only the surrounding flags are implicit (finding 11-3).
- `apps/desktop/src/renderer/features/session/ui/SessionOutput.tsx`: Output's shown tab comes from the XState `frontMachine` (output/front/machine.ts, one state per tab, kept Subagent and preview in context) through `useShownTab`/`shownTab`; the Changes body switches exhaustively over the `DiffState` union.
- `apps/desktop/src/renderer/features/session/ui/SubagentOutput.tsx`: `useShownSubagent` reads the kept and previewed Subagent from the same `frontMachine` snapshot context (subagent.show / subagent.preview / subagent.close events).
- `apps/desktop/src/renderer/features/session/ui/SubagentPicker.tsx`: The ↓ Subagent list holds one `Opened | null` value and steps it with the pure decider `navKey` (model/subagentNav.ts), whose outcomes are named stay / keep / restore.
- `apps/desktop/src/renderer/features/session/ui/computerUse/LiveView.tsx`: `liveState()` (model/computerUse/index.ts) folds failure, holder, hostLive and idle into the `LiveState` union (live / last-frame / in-use / locked) that the kicker and footer read; the picture inside is still implicit (finding 11-8).
- `apps/desktop/src/renderer/features/session/ui/subagentComposer.tsx`: subagentSendMode(): pure function from (gate reason, working, canSteer) to a tagged SubagentSendMode (send | steer | queue | away) that picks button, placeholder and command (the caller's inputs are finding 12-5)
- `apps/desktop/src/renderer/features/session/ui/subagentStop.tsx`: StopAbility tagged result ({can:true} | {can:false, reason}) from useSubagentStop, read by one early-return chain in StopSubagent; not a machine, but one value decides the button
- `apps/desktop/src/renderer/features/session/ui/useStop.tsx`: stopPhase() in model/stopping.ts: pure function to a named StopPhase (running | stopping | unconfirmed) rendered by one switch in workingStrip (the local press flag around it is finding 12-6)
- `apps/desktop/src/renderer/features/session/ui/visualization/index.tsx`: VisualizationView.phase (drawing | shown) from the model picks Drawing or ShownCard in one ternary (ShownCard's own flags are finding 12-4)
- `apps/desktop/src/renderer/features/sessions/model/tiers.ts`: tierOf / groupTierOf / navigatorTierOf: pure functions folding SessionState, needsYou and background waits into one Tier that orders and labels the sidebar
- `apps/desktop/src/renderer/features/settings/codexBar.ts`: Per-Host CodexBarSetting driven only through named pure transitions in settings/model/byHost.ts (readStarted, readSettled, flipped, writeSettled) with canRead/canFlip guards; a reducer over a flags record (known, confirmed, op, pending, error) rather than named states
- `apps/desktop/src/renderer/features/settings/editor/EditPredictionRows.tsx`: ClearHistoryRow keeps one status value (idle | clearing | cleared | failed) for its button and messages
- `apps/desktop/src/renderer/features/settings/memory/reads.ts`: useMemoryRead returns MemoryRead<T> ({kind:'loading'} | Result<T>) keyed so a stale reply is never shown; ReadMessage renders it through one early-return chain
- `apps/desktop/src/renderer/features/settings/model/reviewer.ts`: HostReviewer tagged union (loading | unavailable | loaded) per Host, folded to one row by reviewerHostRows
- `apps/desktop/src/renderer/features/settings/model/voice.ts`: VoiceKeyState tagged union (loading | failed | ready) for a Host's Deepgram key row
- `apps/desktop/src/renderer/features/settings/model/workspaceTrust.ts`: TrustRead tagged union (loading|failed|known) read through trustCaption; not a machine, but one value per row's Trust read
- `apps/desktop/src/renderer/features/settings/resources.ts`: ResourcesState tagged union (loading|unavailable|loaded) for a Host's resources; its consumers collapse it again (finding 13-9)
- `apps/desktop/src/renderer/features/settings/telemetry/model.ts`: HostTelemetry tagged union (loading|offline|reconnecting|needs-attention|older-daemon|failed|ready) rendered through the exhaustive switch in hostNode/problemLine; governs each Host's row on Settings -> Product telemetry
- `apps/desktop/src/renderer/features/settings/ui/TerminalPage.tsx`: HostSwitch tagged union (loading|value(+refused)|unsupported|unreadable) through the exhaustive switch shellIntegrationFact; the sequencing around it is still flags (finding 13-7)
- `apps/desktop/src/renderer/features/settings/updates/model.ts`: appUpdateRow: one exhaustive switch over AppUpdateView.phase returning an AppUpdateRow (a viewOf for the Settings update row); quietRow orders the idle/current sub-cases
- `apps/desktop/src/renderer/features/terminal/model/tabs.ts`: TabStatus (opening | live | exited | failed) is a tagged union rendered by endedLine's exhaustive switch in model/launch.ts; the Drawer around it is still flags (finding 14-11)
- `apps/desktop/src/renderer/features/traces/data/hooks.tsx`: Loaded<A> (loading | ready | failed) is the single status every Traces read returns; useLoadedWith owns when it goes back to loading (example of one value per read; the file also holds findings 14-17 and 14-18)
- `apps/desktop/src/renderer/features/traces/model/profile/restarts.ts`: Restart union (idle | pending | refused) per service:pid in a store; startRestart refuses a second restart while pending; governs 'Restart with profiling'
- `apps/desktop/src/renderer/features/traces/model/setup.ts`: setupState: Loaded<TracesSnapshot> plus the Host's Connection State folded into one SetupState tagged union with Match.exhaustive; governs what Traces shows in place of a trace
- `apps/desktop/src/renderer/features/traces/ui/setup/SetUpWithAgent.tsx`: SetupProgress tagged union (idle | installing | starting | started | failed) held in one useState and rendered through one switch (progressLine); busy and the button label derive from it.
- `apps/desktop/src/renderer/features/traces/ui/setup/TracesSetup.tsx`: SetupState tagged union (model/setup.ts) rendered through one Match.discriminatorsExhaustive: loading, reconnecting, offline, needsAttention, failed, unavailable, userExported, empty. A viewOf-style example for Traces' empty area.
- `apps/desktop/src/renderer/features/traces/ui/setup/actions.ts`: Defines the SetupProgress and Asked tagged unions that setUpTracing and askAgent report; askAgent routes over askRoute(session.state) with Match.exhaustive.
- `apps/desktop/src/renderer/features/vulnerabilities/ui/List.tsx`: ListRow tagged union (record | none | waiting-heading | hidden) built by listRows() and rendered through Match.discriminatorsExhaustive: the list's empty, waiting and hidden-by-filter rows are one derived value.
- `apps/desktop/src/renderer/routes/review.ts`: ReviewSubject: one tagged union (pull | session | null) in a zustand store; what Review shows is a single value, not flags
- `apps/desktop/src/renderer/routes/topBar.ts`: topBarMode: a pure decider over the named modes workspaces|machines|hidden that takes the previous mode as input (hysteresis between 9 and 11 Workspaces); governs which top bar and sidebar render
- `apps/desktop/src/renderer/shell/activity.ts`: itemActivity: Match.tagsExhaustive over TurnItem tags for a Working row's activity line
- `apps/desktop/src/renderer/store/hostModel.ts`: fold/applyHostItem: an exhaustive Match.tagsExhaustive reducer over every DomainEvent and HostStreamItem tag that builds a Host's read model (not named view states, but the exhaustive-fold pattern)
- `apps/mobile/src/app/navigation.tsx`: NavigationState changed only through the pure transitions in app/navigationState.ts (pushed, replaced, selected, opened, wentBack, hostsOpened/Closed); governs the route stack, the tab and the Settings sub-route.
- `apps/mobile/src/composer/useVoiceInput.ts`: The dictation lifecycle lives in composer/mic.ts's openMic (one current Operation, latched toggle, callbacks checked with owns()); the hook only mirrors MicState.
- `apps/mobile/src/constellation/ConstellationScreen/sheets.tsx`: OpenSheet tagged union (task | tasks | claim | stats | null): one value says which constellation sheet is open (but see 17-10 for the values beside it).
- `apps/mobile/src/constellation/claim.tsx`: ClaimSheet's Foot switches over claimStep(detail, delivery, askingReason) from claimSheet.ts (read-only | choose | reason | delivering | delivered): a derived viewOf over the outbox Delivery, a good model for the rail's version (17-9).
- `apps/mobile/src/constellation/stats/useStats.ts`: StatsState tagged union (loading | ready | failed) for constellation.stats; StatsSheetContent renders from it (Host-away is outside it, see 17-8).
- `apps/mobile/src/constellation/useConstellation.ts`: ConstellationFeed tagged union (connecting | live | failed) for the constellation stream (staleness and Host status are outside it, see 17-8).
- `apps/mobile/src/duo/DuoShell.tsx`: Arrangement tagged union from the pure arrangementOf(posture, top route) in duo/arrangement.ts; primaryStyle switches over it (but see 17-2).
- `apps/mobile/src/duo/contextRows.ts`: TurnFiles tagged union (loading|working|ready|failed) rendered through one exhaustive switch in fileProblem/contextRows
- `apps/mobile/src/duo/posture.ts`: Posture tagged union (folded|unfolded|halfFolded) derived by the pure postureOf(report); not a machine, a derived view-of function
- `apps/mobile/src/home/ui/EmptyHome.tsx`: Renders the HomeEmpty union (no-hosts|loading|unreachable|no-sessions|filtered) through early returns plus an exhaustive Match; the union itself is derived in home.ts (finding 18-2)
- `apps/mobile/src/hosts/linkAnother.ts`: Link another Mac's sheet as one {open, round} value with pure opened/closed transitions; a new round keys a fresh ScanSheet
- `apps/mobile/src/link/ScanSheet.tsx`: useLinking drives the scan sheet from link/linking.ts: a LinkStep tagged union (scan|paste|linking|linked|failed) advanced by model.ts advance(step, event); ScanSheetView renders it through one switch
- `apps/mobile/src/review/ReviewScreen.tsx`: Review's gate and Accept are tagged unions from pure deciders (ReviewScreen/gate.ts reviewGate, model.ts acceptState) over useReview's loading|ready|failed values and useReviewSubmissions' per-slot states
- `apps/mobile/src/review/ReviewScreen/gate.ts`: reviewGate(): a pure viewOf(host, session) returning the ReviewGate tagged union (ready|loading|away|missing) for what a Review shows before its Turn is known; not a machine, but the derived-union pattern (gate.test.ts).
- `apps/mobile/src/review/model.ts`: acceptState(): pure decider returning the AcceptState tagged union (ready|paused|checking|unchecked|working|accepted|sending) that Review's and the queue's Accept render from (model.test.ts).
- `apps/mobile/src/review/ready.ts`: readyToReview(): pure function returning rows plus a ReadyEmpty literal (no-hosts|unreachable|none) that ReviewTab renders through one exhaustive Match (ready.test.ts).
- `apps/mobile/src/runtime/hostConnection.ts`: Connection State goes through @polaris/client's XState connectionMachine (connectionMachine.transition on connected/failed/retry); the values kept beside the snapshot are finding 19-6.
- `apps/mobile/src/settings/telemetry/model.ts`: SettingAccess (loading|no-host|too-old|failed|ready) and HostTelemetry (loading|offline|unsupported|failed|status) tagged unions, each rendered through Match.discriminatorsExhaustive (accessBlocked, settingLine, hostLine).
- `apps/mobile/src/thread/fold.ts`: applySessionItem/foldEvent: a pure event-fold reducer (exhaustive Match.tagsExhaustive over SessionStreamItem) that derives the SessionFold the thread renders; not named states, but the one place session data changes
- `apps/mobile/src/thread/outbox.ts`: OutgoingSteer.status ('sending'|'sent'|'failed') advanced only by the pure settleSteers(outbox, turns); governs a steer's bubble until it lands or fails
