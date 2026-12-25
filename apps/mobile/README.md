# apps/mobile

The Mobile App (`@polaris/mobile`): Expo React Native on Hermes, sharing `@polaris/protocol`,
`@polaris/client` and `@polaris/sdk` with the other Clients (ADR 0081): Home, Hosts and the
constellation view, in midnight, over one `HostConnection` per Host.

## Run it in the iOS simulator

Needs Xcode with an iOS simulator runtime (`xcodebuild -downloadPlatform iOS`) and CocoaPods.

```sh
bun run --cwd apps/mobile dev:daemon   # a dev Daemon; prints the dev bridge line
EXPO_PUBLIC_POLARIS_DEV_BRIDGE='polaris-dev-bridge:v1:…' bun run --cwd apps/mobile ios
```

`ios` is `expo run:ios`: it writes `ios/` from `app.json` (Continuous Native Generation, not
committed), builds, installs, starts Metro and opens the app. CocoaPods needs a UTF-8 locale
(`export LANG=en_US.UTF-8`). Later runs only need `bun run --cwd apps/mobile start`.

`dev:daemon` runs `polaris serve` from source on a throwaway `POLARIS_HOME` with the scripted
bench Harness (the SDK's test Daemon), registers a Workspace and starts two agent sessions. A
prompt such as `bench:{"approvalEvery":1,"approvalQuestion":{"question":"…","choices":["A","B"]}}`
makes a session ask for approval or answer, to try Home's inline replies.

`dev:sharing` sets up shared sessions instead (ENG-941): a local Account Server with a fake GitHub
(Postgres in Docker), a local relay (`POLARIS_RELAY_BIN`, or one built with cargo), this phone's
dev Daemon, and an owner's Daemon (@octocat) that shares two sessions with @hubot. Sign the app in
to the Account Server it prints, as @hubot. On stdin, `turn <text>` sends a Turn as the owner and
`offline` / `online` take the owner's Host off the relay and back. Nothing reaches GitHub or
Polaris Cloud; both Daemons keep their secrets under their own home, not the Keychain.

## Hosts and the dev bridge

The app is a Client, not an Extension: every screen shares one `HostConnection` per Host
(`src/runtime/hostConnection.ts`), a `DaemonRpcs` client over a pluggable byte transport with
`@polaris/client`'s Connection State machine. `src/runtime/hosts.tsx` provides them to React
(`HostsProvider`, `useHosts`, `useHost`, `useHostStatus`, `useLiveHost`, `useHostRegistry`).
Coming back from the background, `CheckAlive` calls each connection's `checkAlive`, the one entry
point for it: the relay socket is checked once per relay and Hosts that aren't live are tried at
once ([ADR 0167](../../docs/adr/0167-coming-to-the-front-checks-the-relay-socket-with-a-stand-by.md)).
Release builds reach Hosts through the Polaris Relay; development builds also have the dev bridge.

`dev:daemon` starts the dev bridge (`scripts/devBridge.ts`): a WebSocket on 127.0.0.1 that
forwards each connection to the Daemon's Unix socket, so the simulator gets a Client's power. It
requires the random token the script prints and admits only its own Host and Origin (the one iOS
derives from the URL; the bridge serves no pages), so a web page can't reach it. Start Metro with the line it prints:

```sh
EXPO_PUBLIC_POLARIS_DEV_BRIDGE='polaris-dev-bridge:v1:…' bun run --cwd apps/mobile start
```

Only `__DEV__` builds read the variable; the bridge itself is a script and never bundled.

## Home and Hosts

`src/home/` is Paper H4. `feed/` follows each Host's feed (`openHostFeed` over its
`HostConnection`, so a Host offline at launch is followed once it connects) and folds it
(`fold.ts`); `model/` turns the folded Hosts into Home's sections, lines and replies; `ui/` draws
them. An approval whose command runs past four lines is answered in the agent session, never
inline. An Unseen agent session (ADR 0140) that stays in front for 5 seconds is marked seen on its
Host (`feed/visits.ts`, run from the shell), so it leaves Finished on every Client.

A cold start draws each linked Host's last known rows at once (ADR 0168). `cache/` keeps them:
`record.ts` is the file's Schema and limits, `homeCache.ts` the writes and deletes, and
`modules/polaris-widgets` holds the files (complete data protection, out of backups). A build whose
module lacks them keeps nothing and starts from an empty Home. `feed/quiet.ts` decides what is said of a Connection State:
"Updating" for a first attempt, nothing for a brief drop, else the true state. Screens read
`shownHostsOf`; anything outside them (widgets, the Live Activity) reads `homeHostsOf`, which never
holds a kept row. `bunx tear test src/home/cache/homeCache.tear.ts` checks unlinks against late
writes.

`scripts/home.daemon.slow.test.ts` approves, denies and answers against a real Daemon.
`src/hosts/` is Paper M7: each Host's Connection State and route, read only.

## Navigation

Expo Router (ADR 0145): `src/app/` holds only route files, and every file there is a route.

- **Routes.** `_layout.tsx` is a native stack inside the shell (`src/App.tsx`: the providers, the
  sheets, `DuoShell`, the Link-first gate of a release build). Its first screen is `(tabs)`, the
  system tab bar (`NativeTabs`): Sessions, Review and Settings, each its own stack under a large
  title (`src/navigation/TabStack.tsx`), with Hosts on the Settings tab's stack so the tab bar
  stays. Devices and Product telemetry are pushed over the tabs under the system's header too
  (`SETTINGS_PAGES` in `presentation.ts`; `LargeTitlePage` is their list over the horizon). The
  thread, New agent session, the constellation, a Turn's review and Link are pushed over the tabs
  with chrome of their own. Sessions has the system's
  search and the New agent session button in its header.
- **The adapter.** Screens still push a `Route` (`src/navigation/route.ts`). `href.ts` turns a
  Route into its path and the router's focused segments back into the Route on top, which
  `useNavigation` (`navigation.ts`) hands to `DuoShell` and the inbox. Both are pure and tested.
- **Moves.** `moves.ts` holds what the app does with the router (open a link's route over
  Sessions, Hosts over Settings, a late callback only while its screen is in front) over a small
  port. Its tests (`moves.test.ts`) run it over Expo Router's own resolver and stack reducer, with
  the route tree read from the files in `src/app` (`router.testing.ts`).
- **Links.** `src/app/+native-intent.ts` maps the widgets' links (`intent.ts`); a notification's
  tap goes through `usePushLinks`. Both land on Sessions with the route on top.
- **Entry.** `index.ts` registers the router's root, or a development preview root.
- `-polarisDevRoute hosts|review|settings|telemetry` opens a development build there.

## Long-press menus

`src/menus/` gives Home's rows, the Review tab's rows and Hosts the Desktop App's right-click
items (ENG-490): `model.ts` decides which items a row offers in which state, and every command one
sends must be granted to a linked device (`DEVICE_COMMANDS`; the test checks it). The menu is
native: `modules/polaris-context-menu` is a local Expo view with a `UIContextMenuInteraction`
that lifts the row as its preview, and the pasteboard for the Copy items. It is a native module:
rebuild the development client (`bun run --cwd apps/mobile ios`); a build without it draws the
rows with no menu.

## New agent session (MR-4a–4d)

`src/newSession/` is New (`NewSessionScreen`, the `newSession` route): the Desktop App's New session
page over the horizon, whose first send creates the session. The kicker, "What should happen next?"
and "Runs on {Host} in {path}, in place." (each part opens the workspace sheet, recent workspaces
first), the composer with the Harness · Model chip and the permission-mode chip, then up to three
Harness cards and Fork a turn, side by side in a wide column (four go two to a row) and compact rows
in a narrow one. Keyboard up, the
heading, cards and horizon give way to a compact title (MR-4c). It reads Home's followed feeds
(`useFollowedHosts`) and calls the Host's `DaemonRpcs` through its `HostConnection`, following the
Desktop App's new-session rules: the last used workspace with its Host, the most recently used ready
Harness and that Harness's last Model, the Models' shortlist, in place unless New worktree is on (a
branch from the prompt and the session's id). The workspace sheet (MX-AQ) lists recent workspaces,
then workspaces by Host with Connection State and round trip, then New worktree; the model chip opens
the composer's model sheet, and the permission chip its own sheet of modes. With no Harness ready the setup panel takes the sky (MX-AR).
Fork a turn (ENG-1668, where the Host announces `session.fork`
and `linked-devices.fork`: released Daemons fork but refuse a Linked Device, `runtime/deviceMay.ts`) puts a Session and a Turn row under
the cards, each opening a sheet: the workspace's sessions with a Turn, then that session's finished
Turns among its last 30, the latest picked (`forkSource.ts`, `useForkSource.ts`). Send makes the fork on the
Model the chip shows, then sends the prompt, if any, as its first Turn; a prompt the Host refuses
opens the fork with it in the composer, and one whose answer was lost waits in the fork's thread to be sent
again under the same command id (`sendFork.ts`, `thread/handoff.ts`). That prompt is kept on the phone, with
its command id, until its Turn shows, so an app restart doesn't lose it (`thread/unsentStore.ts`, ENG-1798). The fork keeps its session's permission mode
and takes the Worktree ADR 0005 gives it, so neither choice shows. Drafts stay on
the phone, one per Host and Workspace, until the send. Once started, the thread replaces the screen
and the celestial rises into its header (MX-AS; `src/thread/Rise.tsx`). Plan first starts in `plan`
where the Host announces `session.plan-mode`, and sends `supervised` where it doesn't
(`permissionModeFor`, ENG-466). `scripts/newSession.test.ts` starts a real session on a test Daemon
through the dev bridge. `-polarisDevNewSession <ao|aq|ar|as|away|signin|pending|failed>` (with `-polarisDevTheme`, and
`-polarisDevSlowRise 10` to slow the rise) opens the states from fixtures in a development build.

A draft is kept per Host and Workspace until the first send (`draftStore.ts`, SecureStore). The
store's key is a hash of ids the Host picks, so each record holds the whole ids and one that differs
isn't read (V-532). An earlier app's draft is text alone: the first place to open it takes it, and it
is written back with that place's ids.

## Attach and the mic

`src/composer/` is shared by the thread's composer (M4) and a new agent session (MX-AO); each
renders Attach and the mic only when given them, and they are given only where the Host announces
`attachments.stage` and `voice`. `useAttachments` picks a photo or file (expo-image-picker,
expo-document-picker), stages it at once with `attachments.stage`, the bytes sent as a Wire blob,
and shows a chip; Send and Start carry the staged ids. A steer is text only, so a draft with
attachments during a Turn waits as a follow-up. Pasting images into either composer's field
(the edit menu's Paste, or ⌘V) stages them the same way: `modules/polaris-paste` extends React
Native's text views so Paste is offered for an image alone in a field `usePastedImages` watches
(its `nativeID`), writes each as PNG or JPEG to the caches directory and reports them; any text
pastes as before. `useVoiceInput` records 16 kHz s16le mono PCM
(expo-audio's `useAudioStream`; `pcm.ts` mixes down and resamples when the phone gives another
format), streams it to `voice.transcribe`, and writes what the Host hears after what was typed. A
Host without a key says so in the composer with its own message. These are native modules: after
pulling them in, rebuild the development client (`bun run --cwd apps/mobile ios`).
`scripts/composer.test.ts` stages, starts with an attachment and dictates against a real Daemon.

## The constellation view

`src/constellation/` is Paper C2: `ConstellationScreen({ hostId, constellationId, onBack? })` follows `constellation.subscribe` and re-reads `constellation.status` on each event (a read has 10 s, doubling to 160 s for a Host that needs longer; while reads go unanswered the graph says "Updates delayed · Polaris keeps trying"; a first Snapshot 10 s late says "Still loading · {Host} is taking longer than usual"); `model.ts` folds it into the lead row, the task bar and the rail (finished groups fold; a parent task has no row of its own). Accept approves the claim (`constellation.review`) and then messages the lead; Send back only messages the lead, who sends it back (`verdict.ts`). `scripts/verdict.test.ts` checks both against a real Daemon over the dev bridge.

## Widgets

Paper MX-AW and MX-AX: the inline lock-screen widget ("✦ 2 need you · 3 working" beside the
date) and the medium home-screen widget (Home's top three agent sessions with their glyphs, and
the horizon), in the app's theme. They are
WidgetKit in Swift (ADR 0081) under `targets/widgets/`, a target `@bacons/apple-targets` (a
devDependency, its config plugin only) adds to the Xcode project at prebuild.

- **Data.** `src/widgets/snapshot.ts` turns an unfiltered Home into the snapshot: the summary
  parts, three rows with their deep links, the empty line and whether every Host is offline.
  `WidgetSync` (mounted under `FollowedHostsProvider`, so the feeds outlive Home) rebuilds it on
  every feed change; `publish.ts` writes it, with `writtenAt`, as JSON to the App Group
  `group.dev.lux.polaris` under `polaris.widgets.snapshot` through the local Expo module
  `modules/polaris-widgets`, and reloads the timelines only when it changed. Until a Host has
  been reached this launch the last snapshot stays.
- **Pushes (R5).** The Notification Service Extension writes opened pushes to the same App Group
  (`polaris.push.recent`) and reloads the timelines. `targets/widgets/Snapshot.swift` counts and
  lists a needs you push newer than the snapshot's `writtenAt` until the app writes again.
  `refreshWidgets()` in `src/widgets/WidgetSync.ts` reloads them from JavaScript after a wake.
- **Links.** `polaris://home` opens Home; `polaris://session/<hostId>/<sessionId>` opens the
  agent session (`src/widgets/links.ts`, handled by `src/app/+native-intent.ts`). W2's rows each link to
  their agent session, the rest of the widget to Home; W1 opens Home.
- **Checks.** `scripts/widgets.swift.slow.test.ts` compiles `Snapshot.swift` with `swiftc` and feeds
  it the app's real snapshot, so the Swift reader, its merge of pushes, its ages and its links
  can't drift from the TypeScript (skipped where there is no `swiftc`).
  `scripts/widgets.render.slow.test.ts` draws W2 on macOS through `scripts/widgetsDriver/render.swift`
  and checks it takes each theme's colours; `render.swift <midnight|moonlit> <out.png>` saves a
  render to look at. That one, `widgets.live.slow.test.ts` and `widgets.theme.test.ts`'s Swift run need
  Apple's frameworks (SwiftUI, CryptoKit, `os`), so they run only on macOS; Linux CI runs the rest.

## The Live Activity and Dynamic Island

Paper MX-AZ and MX-BA, decided in ADR 0088: one aggregate activity for every followed Host. It
lives in the widgets extension (`targets/widgets/Live*.swift`); the app half is the local Expo
module `modules/polaris-live-activity` and `src/live/`.

- **Content.** Each Host's slice (`HostSlice` in `@polaris/protocol/relay`) is sealed to this
  device's push key; the extension opens them with the key from the shared Keychain group and
  folds them (`LiveSlices.swift`). A slice it can't open shows "Open Polaris to see every host".
- **In front.** `useLiveActivity` (mounted with `usePush`) builds each Host's slice from its feed
  (`src/live/content.ts`, cut to fit as the Daemon cuts) and the module seals them. It starts the
  activity when anything works or waits on the user, updates it at most every 2 s, and ends it
  once every Host has been idle 10 minutes.
- **Suspended.** The activity's update token is registered with each linked Host
  (`devices.registerLiveActivity`, `src/live/registration.ts`); each Daemon pushes its slice
  through the Relay, which merges them into one liveactivity push. Unlink unregisters it.
- **Answers.** Approve, Always here and Deny are `LiveAnswerIntent`s (`LiveActivityIntent`, Face ID
  first). iOS runs the module's copy in the app; it hands the answer to JS (`takeAnswers`), which
  sends it as a notification action's answer, with the same command id (`src/live/answer.ts`).
  A command request uses the exact command the Harness supplied, with secrets redacted. The takeover
  opens its agent session for questions, legacy requests with separate details, or command text
  that is shortened or does not fit on one line (up to 72 characters). The app checks the exact
  line against the Host's request before sending an answer (V-542).
- **Looks.** The lock screen follows the app's theme (`Theme.swift`); the island is system black
  in Midnight's text colours. The celestials are generated: `bun scripts/liveCelestials.ts`.
- **Checks.** `scripts/widgets.live.slow.test.ts` folds the app's slices with `LiveSlices.swift` and
  checks the generated celestials. `bun scripts/liveRender.ts <simulator udid> <out dir>` renders
  every state in both themes to PNGs, for review without a lock screen.
- **Probe.** A Debug build launched with `-PolarisLiveActivityProbe` seals two Hosts' slices,
  starts the activity and takes it over, logging `POLARIS_LIVE …` (`log show --predicate
  'eventMessage CONTAINS "POLARIS_LIVE"'`); the extension logs each render the same way.

## Phase 3's shared pieces

- **The scan sheet.** `src/link/ScanSheet.tsx` is pairing's sheet (MX-AH, MX-AJ) and Link another
  Mac's (MX-AU): `ScanSheet({ open, title?, instruction, pasteInstruction, onClose?, onLink,
  onLinked?, onStep? })`, with `PAIRING_COPY` and `LINK_ANOTHER_COPY`. `onLink` is
  `useRelay().link`; `onStep` reports scan, paste, linking, linked and failed for a screen that
  lights its star by them. `src/link/linking.ts` is the step logic.
- **The states pattern.** `src/states/` (MX-AV): `StatePanel` for a top-level screen,
  `ReconnectingLine` above the composer, and `BubbleFootnote` with `useBubbleTreatment` for queued
  and failed sends. Launch a development build with
  `-polarisDevStates pair|another|empty|offline|review|thread` (and `-polarisDevTheme moonlit`).
- **Themes outside the app.** `WidgetSync` writes the theme's name to the App Group under
  `polaris.theme`; `targets/widgets/Theme.swift` reads it (`PolarisTheme.current`) and holds both
  palettes. `scripts/widgets.theme.test.ts` checks them against `@polaris/ui`'s tokens and the foot
  scene's hill colours, so the widgets' ridges read as the horizon's hills.
- **The horizon.** `src/horizon/` draws the theme's foot scene from `design/assets/scenes`, the
  same pixel scene the Desktop App draws along its window's foot: `scene-night-foot.png` in
  Moonlit, `scene-midnight-foot.png` in Midnight (Metro watches that folder,
  `metro.config.mjs`). It shows one image pixel per device pixel, its foot on the screen's,
  centred and cropped, and fades in over its top so content scrolling behind fades out.
  `RIDGE_TOP` and `HORIZON_CLEAR` follow the pixel ratio: a 2x iPhone shows taller hills.
  `scene.test.ts` reads the PNGs, so a regenerated scene that moves its hills fails there.

## Visualizations

`src/visualization/` draws the `visualize` Tool Call (ENG-599, ADR 0101, DESIGN.md Visualizations) as
a card in the thread, never folded into a run: `model.ts` reads the Daemon's `viz_…` id from the
call's output and finds the earlier ones a later call `replaces` (they collapse to "Revised below");
`VisualizationFrame` renders `@polaris/visualization`'s `buildFrameDocument` in a
`react-native-webview` WebView. The frame:

- loads only its own HTML string: `onShouldStartLoadWithRequest` lets `about:blank` through until
  the first load and refuses everything after, which shows the Stopped notice. `originWhitelist` is
  `["*"]` on purpose: a URL the whitelist fails is opened in Safari by the library without asking;
- has no file access, no cache, an incognito data store, WebRTC and `navigator.mediaDevices`
  removed in every frame before any script, and media capture denied;
- posts through `window.ReactNativeWebView` (the kit detects it); messages are schema-checked
  (`FrameMessage`): the height (clamped, inline at most 260pt under the 40pt title line), an https
  link opened only after the native action sheet, and `pv.state` kept in the document directory
  under `visualizations/<id>.json`. Theme changes go in as `pv:theme` through `injectJavaScript`.
- writes `pv.state` through `stateWriter.ts`: a state over 64 KB (UTF-8) is dropped, and writes
  land at most twice a second, the latest winning.

A frame nested in the fragment (even inside a closed shadow root) loads `about:srcdoc`, which the
policy refuses, so the card stops. `live.ts` caps live WebViews at three, the ones nearest the
screen; the others keep their height without a WebView. Expand opens a `FormSheet` (RN's
`Modal` doesn't present here) with the frame at `mode: expanded`; the inline frame unmounts while
it is open and reads the saved state when it closes.

react-native-webview is a native module: rebuild the development client after pulling it in
(`bun run --cwd apps/mobile ios`); prebuild adds its pod, nothing else. The thread gallery's
Visuals data (`EXPO_PUBLIC_POLARIS_GALLERY=thread`, launched with `-polarisDevData visuals`) shows
the package's examples, a counter kept in `pv.state`, a revised one, one still drawing, an egress
probe that tries `fetch`, an image, WebRTC and navigating away, and a nested-frame probe.
`-polarisDevVisuals loan|revised|probe` ends the thread at that Turn.

## Markdown

`src/markdown/` draws agent messages as Markdown, as the Desktop App does with Words: marked's
lexer (GFM), with remend closing what a stream left open (`**bol`, an unterminated fence), mapped to
`Text` and `View` in Midnight. Text only grows at its end, so the blocks before the last are kept and
only the open block is lexed again; a parse is cached by its text, so a finished message scrolled
back into view isn't parsed again. `MarkdownLine` is the few-line form (the lead's note). Links open
only for `http`, `https` and `mailto`; images show their alt text; HTML shows as written.

## Review

`src/review/` is Paper M5: `ReviewScreen({ hostId, sessionId, turnId?, colourblind?, onBack? })` reviews one agent session's Turn. It reads the Turn's diff (`git.diff`, as a blob), runs or reads its Risk Summary (`review.runRiskSummary`, then `review.watchRiskSummary`), and shows the Polaris summary with its tally, the files ordered by risk (or by path under Files), and findings inline under the line they flag. Accept sends `AcceptTurns` and is paused while a Critical finding is open. Send back sends the user's reply as a feedback Turn, and "Ask {harness} to fix" quotes the flagged lines. A Critical finding can't be hidden: a dismissed one stays listed, and its card stays visible when its file is closed.

The diff renderer is Pierre Diffs' patch parser on Hermes. Metro resolves `@pierre/diffs` to its DOM-free `parsePatchFiles` module only, about 13 KB, without Shiki or the DOM renderer. Rows are drawn by a React Native `FlatList`. There is no syntax colouring or word-level highlighting yet. `colourblind` switches to the `-cvd` diff pair.

The app is portrait: `expo-screen-orientation`'s plugin starts it locked to portrait, and the file
diff screen unlocks landscape while it is open (`src/diff/orientation.ts`), where it lays out MX-R's
before/after split. Adding the module needs a new native build or dev client.

The diff bench measures it on a device or simulator. It renders Review over a synthetic 2,000-line Turn and reports parse time and frame intervals on screen (and as `POLARIS_DIFF_BENCH {json}` in the log):

```sh
EXPO_PUBLIC_POLARIS_DIFF_BENCH=auto bunx expo run:ios --configuration Release   # JS-driven scroll at 5,000 pt/s
EXPO_PUBLIC_POLARIS_DIFF_BENCH=manual:2000 …                                    # 15 s of your own swipes
```

Home opens Review (the `review` route) from a session row that reads "Ready to review"; the bench replaces the app's root in `index.ts`.

## iPhone Duo

The Duo is laid out from the window's metrics, not its hinge (ADR 0146). `modules/polaris-hinge`
is a Swift Expo view (`PolarisLayoutMetricsView`, adapted from T3 Code) that `DuoShell` stretches
over the window: on every layout, safe-area and trait change it reports the window's size,
horizontal size class, safe area, vertical bar edge and its `division` and `occlusion` reserved
regions (the 40pt fold), and whether the device has a hinge (sticky; 0.25 s of silence means none).
The first screen waits for the first report, at most 1 s. `src/duo/posture.ts` turns it into a
posture, with `expo-hinge`'s status only to tell a half fold:

- **Two panes (unfolded):** a regular-width window with at least 600pt of usable width. The first
  pane ends at the fold; unfolded in portrait the Duo reports no fold, so the halves meet in the
  middle. Any window that wide gets them, a Duo with a silent hinge included.
- **Half-folded:** `partiallyOpen` over a lying fold: a top half and a bottom half.
- **Single:** anything else, such as the compact cover display. The iPhone app is unchanged.

A window with a hinge turns with the device (`src/duo/orientation.ts` unlocks
`expo-screen-orientation`); every other iPhone stays portrait. Each pane gets the safe-area insets of
the window edges it touches, and the thread reads them from context (`PaneSafeArea`), so landscape
keeps it clear of the side bar.

`DuoShell` (`src/duo/`) keeps the screen on top mounted in one place and only moves it, so
folding never navigates and the focus stays put. `arrangement.ts` decides what it draws:

- **Output (MR-3a–3c):** an unfolded thread. The second pane is the thread's Output
  (`src/constellation/output/`): tabs Constellation · Changes · Review, Constellation only for a
  Lead, Navigator or worker (`subject.ts`), side by side in a wide window and stacked under the
  thread in a tall one. The Constellation tab ports the Desktop App's (header, strip, rows, loops,
  gates, the claim inline with Accept and Send back through the verdict outbox); a worker's opens
  on its own Task with "led by {lead}" back to the Lead. Changes is `ContextPane`, which follows
  the step, file or finding tapped in the thread (`onFocus`/`focusedKey`); Review holds the
  latest ended turn's review in the pane (`output/OutputReview.tsx`), following the Risk Summary the
  Host already has for that turn (`turnSummary.ts`, by `review.turn-summary` where the Host has it, so another agent session ending
  on the same commit doesn't hide it); only "Review turn" starts one. `-polarisDevOutput lead|worker` shows a synthetic constellation there.
- A constellation is its Lead's thread (MR-2a): once its screen names the Lead's agent session
  (`useLeadThread`), `frontOf` arranges it as that thread, with its Output or as the laptop.
- Any other screen unfolded keeps the first pane (`aside`).
- **D7:** a half-folded thread is the laptop. `composerSlot` keeps the chips and composer below
  the fold.
- **D8:** half-folded Home is the monitor: sky, time and stars above the fold, and needs you as
  56pt targets below it, dimmed from 22:00 to 6:00. "Reply…" opens that session as the laptop.

`__DEV__` builds log each report as `POLARIS_POSTURE {"posture":…,"metrics":…,"hinge":…}`.
`-polarisDevPosture unfolded|halfFolded` fakes the metrics and hinge on a simulator without them; the
iPhone Duo simulator (Xcode 27.1+) reports the real ones, and agent-device poses it without the
Simulator app: `agent-device fold closed|half-open|open` and `agent-device orientation
portrait|landscape-left|landscape-right` (unfolded, `portrait` is the wide window and
`landscape-left` the tall one). A debug build has no development client; point it at your Metro
with `xcrun simctl spawn <udid> defaults write dev.lux.polaris.mobile RCT_jsLocation 127.0.0.1:<port>`.

## Push

Needs You, finished Turns, agents' `notify` and a constellation needing you arrive as notifications (apps/daemon/src/push/README.md). The Daemon
seals each one to this device's push key with HPKE; the relay and the push service carry it
opaquely; the Notification Service Extension opens it.

- `modules/polaris-push`: a local Expo module. `pushKey()` makes the P-256 push key on first use
  and keeps it in the Keychain group `HWD6374DUX.dev.lux.polaris.shared`, which the extension
  shares (accessible after first unlock, this device only). `rotatePushKey()` replaces it in one
  Keychain update, so the extension reads the old key or the new one; only `src/push/pushKeys.ts`
  calls it. `apnsEnvironment()` reads the provisioning profile: sandbox for
  development builds and the simulator, production otherwise.
- `targets/notification-service`: the extension (@bacons/apple-targets). It opens the payload
  with CryptoKit (`P256_SHA256_AES_GCM_256`), sets title, subtitle, body, thread and category, and
  keeps the routing ids in `userInfo.polaris`. If it can't open it, the generic alert stays.
- `src/push`: `usePush(identity, linkedHosts)`, mounted in `App.tsx` with `useRelay()`'s keys and linked Hosts, sets the categories, registers with each linked
  Host as its connection comes live (`devices.registerPush`, again after a reconnect), and answers.
  The `approval` category has Approve, Always here and Deny; each needs Face ID or the passcode and
  doesn't open the app. The answer is a RespondToApproval with a command id per request, sent
  once the Host's connection is live, within a background task (about 30 s). The app first
  reads the request from its session and answers only when the notification showed that request
  in full (`confirmRequest`, shared with the Live Activity; V-531, V-542), since any linked Host
  can seal a push naming another's. The body uses the Harness's redacted command when known, or
  the whole title and detail otherwise. Command approvals need the whole body in at most 300
  characters and six lines, without hidden control or format characters. Approve names the scope
  an Origin Approval needs (older Daemons deny a write without it). On a mismatch, a secret or a
  question, or when the Host can't be read, nothing is sent,
  for Deny too, and a notice opens the session.
  `usePushLinks`
  (in `Shell`) opens what a tap points at: the constellation for one about a constellation
  (`constellationId` in `userInfo.polaris`), else the session.
- This iPhone's switches ride on each registration, and a change registers again (ENG-561):
  - per Host, on its details sheet (`src/push/hostNotifications.ts`, SecureStore
    `polaris.push.hosts-off`, on by default), as `notifications`: off, that Host sends this
    iPhone no pushes at all (Needs You, finished Turns, notifications and failures);
  - when a constellation needs you, for every Host, in Settings → Notifications
    (`src/push/constellations.ts`, SecureStore `polaris.push.constellations`, kept from when it
    sat on the Host sheet), as `automatic`: off, each Host stops sending Polaris's own
    constellation notifications here.

Unlinking asks each Host it covers to drop its registration (`devices.unregisterPush`, up to 3 s)
before the connection closes. Then the push key is replaced, whether one Host was unlinked or all
of them, so nothing sealed to the old key opens here (V-555):

- **When.** `src/push/pushKeys.ts` records the relay address of each Host before sending it the key
  (Keychain, `polaris.push.key-holders`). Once a recorded Host is no longer linked, the key is
  rotated. The app closing midway loses nothing: the next launch compares the record with the
  linked Hosts, and coming back to the front retries what the Keychain refused. An install with no
  record yet rotates once.
- **The Hosts that remain** are registered with the new key, for push and the Live Activity, over
  their open connections (`useHostRegistrations.ts`). `registrar.ts` sends a Host one registration
  at a time, so an earlier one never lands after the new key's.
- **A Host offline then** gets the new key when the app next connects to it. Until that, and for a
  push already on its way, the notification keeps the generic alert ("Open Polaris to see what
  changed.") and the Live Activity shows that Host's slice as one it can't open.

`pushKeys.tear.ts` runs unlinks, links, Hosts going offline, refused writes and relaunches in any
order, and checks who ends up with the current key.

An unlink survives the app closing (ENG-1630, `src/relay/linked.ts` and `linkStore.ts`). A Host
that revoked this iPhone is marked in the Keychain (`polaris.relay.revoked`: Host ids only,
writable while the phone is locked) until its entry is gone, and the next launch finishes a marked
unlink without asking the Host. With the last Host, both keys go before the Host list, so Hosts
without keys mean a forget cut short, which the next launch also finishes. A Host that answers
after the 5 s wait is dropped when it does; one whose answer never arrives stays listed as still
trusting.

### The widget hook

Each push the extension opens is added to the App Group `group.dev.lux.polaris`, UserDefaults
key `polaris.push.recent`: a JSON array, newest first, at most 20, of `{ kind, hostId, hostName,
sessionId, requestId, subtitle, at }` (no bodies). Then it calls
`WidgetCenter.shared.reloadAllTimelines()`; S7's `targets/widgets/Snapshot.swift` reads it (see
Widgets). After an answer from a notification is sent, the app calls `refreshWidgets()`.

### Try it in the simulator

`app.json` sets `aps-environment` to development; Xcode switches it to production when exporting
for TestFlight or the App Store. The simulator has no APNs token, but `xcrun simctl push` runs the
extension: seal a PushMessage to the key `pushKey()` returns (`sealPush` in
`apps/daemon/src/push/seal.ts`) and send
`{"aps":{"alert":{"title":"Polaris","body":"Open Polaris to see what changed."},"mutable-content":1},"p":"<sealed>"}`.

## Self-Traces

`src/selfTraces/` is the Mobile App's Tracer (ENG-713, ADR 0095), service `polaris-mobile`.
Developer Mode is read only here: `SelfTraceSync` (under `HostsProvider`) follows
`developerMode.watch` on each Host that announces `developer-mode` and `traces.self`, and points
the Tracer at the first Host, by id, whose mode is effective and that holds the Polaris
Workspace. With no such Host it is off: Spans are no-ops, commands carry no `traceparent`, the
buffer is empty and no timer runs.

- **Spans.** `mobile.connect` (transport and hello, with the route), `mobile.feed.subscribe`
  (each Home feed (re)subscription until its first item) and `mobile.dispatch.<Command>` (send,
  steer, start, approvals from Home and notifications). `tracer.traced` runs an Effect in a client
  Span; its RPCs carry the `traceparent` header and nested traced work becomes its child.
- **Buffer.** At most 1 MiB or 5 minutes of Spans, the oldest dropped first; every 5 s while on,
  batches that fit `traces.ingestSelf` go to the target Host. An unreachable Host keeps them;
  a refused batch is dropped. Turning off drops the buffer.

## The Hermes check

`src/runtime/selfCheck.ts` exercises Effect 4, the frame codec and pairing strings, the
Connection State machine, the resumable feed, the Markdown parser, the Self-Trace Tracer and the
relay handshake's ML-KEM-768 (ADR 0127). The app runs it at startup in development, and
the Mobile App's test suite checks it on Hermes:

- `hermesc` (the `hermes-compiler` React Native ships) must compile the bundled check, always;
- the `hermes` VM runs it when one is built: `bun run --cwd apps/mobile hermes:build` (git,
  cmake and ninja) builds it from facebook/hermes at the release React Native's prebuilt
  `hermes-engine` uses, into `node_modules/.cache/hermes/<version>`. Ubuntu and macOS
  Nightly tier jobs build or restore the VM before testing; a local Nightly tier run
  without the VM can still skip.

`bun run --cwd apps/mobile hermes` runs the same check and prints each result.
`src/runtime/vmHost.ts` supplies the two things React Native adds over the bare VM that the check
needs: `console` and timers that honour their delay.

The app's own code runs on Bun in its tests, so those tests run without Hermes' gaps:
`src/runtime/hermesMissing.json` lists the builtin methods Bun has and the app's Hermes lacks
(`Array.prototype.toSorted` among them), and `bunfig.toml` preloads
`src/runtime/hermesBuiltins.preload.ts`, which deletes them, so a test that reaches one fails as the
app would. The list comes from the VM: `bun run hermes` fails when it is stale and `--write`
rewrites it. Run the tests from `apps/mobile` (`bun run --cwd apps/mobile test`); a `bun test` from
the repository root reads the root's `bunfig.toml` and keeps Bun's builtins.

## Fixtures in a release bundle

Fixtures and worst-case data live in `*.testing.ts` modules. Galleries and dev data use them only
in `__DEV__`, so `metro.config.mjs` resolves them to an empty module when Metro bundles for
release. A module that imports one may read it only inside a function or a `__DEV__` branch, never
while it loads: `scripts/testingImports.test.ts` fails on a load-time read, directly or through a
local helper. Build gallery data in a `*.testing.ts` module (as `home/ui/galleryRows.testing.ts`).

## Tokens

Colours and type come from `@polaris/ui/tokens` (Midnight and the mobile type scale), plain
constants with no DOM or Tailwind.
