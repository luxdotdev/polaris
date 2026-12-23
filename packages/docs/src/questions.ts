/** The search benchmark: questions phrased as users ask them, each with the sections ("slug#anchor") that answer it. */
export type Question = { readonly question: string; readonly answers: readonly string[] };

export const questions: readonly Question[] = [
  // Start here
  {
    question: "how do I run agents in parallel",
    answers: [
      "tour#0910-start-three-agent-sessions-on-two-hosts",
      "tldr#use-a-constellation-for-large-changes",
      "constellations#",
    ],
  },
  { question: "what do I need before installing", answers: ["install#what-you-need"] },
  {
    question: "does it work on windows",
    answers: [
      "install#install-on-windows-experimental",
      "remote-hosts#windows-wsl-and-windows-hosts",
    ],
  },
  {
    question: "claude code says I'm not logged in",
    answers: [
      "install#check-that-each-harness-is-signed-in",
      "mobile-sessions#if-no-harness-is-ready",
    ],
  },
  {
    question: "what happens to my agents if I shut my laptop",
    answers: [
      "how-it-fits#what-keeps-running-when-you-close-the-app-or-the-laptop",
      "tour#1830-close-the-laptop-while-devbox-keeps-working",
    ],
  },
  {
    question: "can I lose messages if the connection drops",
    answers: ["how-it-fits#why-no-message-is-lost-or-repeated"],
  },
  {
    question: "make the agent work in a separate git worktree",
    answers: ["first-session#choose-where-the-agent-works"],
  },
  {
    question: "stop the agent asking me before every command",
    answers: [
      "first-session#choose-how-often-the-agent-asks",
      "approvals#choose-how-often-an-agent-asks-permission-modes",
    ],
  },
  {
    question: "what is the daemon and what does it do",
    answers: ["how-it-fits#the-parts-of-polaris", "how-it-fits#"],
  },
  { question: "quickest way to get going", answers: ["tldr#set-up-in-three-steps", "tldr#"] },
  // The app
  {
    question: "how are sessions grouped in the left list",
    answers: [
      "orchestrate#which-agent-sessions-the-sidebar-shows",
      "orchestrate#what-the-sidebar-lists",
    ],
  },
  { question: "order sessions by most recent", answers: ["orchestrate#sort-the-agent-sessions"] },
  {
    question: "does closing the window kill my agents",
    answers: [
      "orchestrate#what-happens-when-you-close-the-window",
      "words#closing-the-window-vs-quitting",
    ],
  },
  {
    question: "what does the right hand pane show",
    answers: ["orchestrate#what-the-output-pane-shows"],
  },
  {
    question: "how does polaris decide which changes are risky",
    answers: ["review#how-risk-findings-work"],
  },
  { question: "leave a note on a line the agent changed", answers: ["review#comment-on-a-change"] },
  {
    question: "try the change out before merging it",
    answers: ["review#run-the-change-before-you-accept-it"],
  },
  { question: "turn on git blame in the editor", answers: ["edit#inline-blame"] },
  { question: "autocomplete suggestions while typing code", answers: ["edit#tab-completion"] },
  { question: "go to definition and type errors in the editor", answers: ["edit#language-tools"] },
  {
    question: "look at rows in my postgres database",
    answers: [
      "data-traces-requests#data-query-the-databases-of-the-checkout",
      "data-traces-requests#read-and-change-rows",
    ],
  },
  {
    question: "how does it find my database connection",
    answers: ["data-traces-requests#how-polaris-finds-data-sources"],
  },
  {
    question: "see why an http request in my app is slow",
    answers: ["data-traces-requests#traces-follow-a-request-through-your-app"],
  },
  {
    question: "send a curl style request from the remote machine",
    answers: ["data-traces-requests#requests-send-http-requests-from-the-host"],
  },
  {
    question: "point at a button on the page so the agent sees it",
    answers: ["browser-simulator-terminal#show-the-agent-an-element-on-the-page"],
  },
  {
    question: "run my ios app in a simulator",
    answers: ["browser-simulator-terminal#simulator-run-a-mobile-app-on-the-host"],
  },
  {
    question: "open a shell in the project folder",
    answers: ["browser-simulator-terminal#terminal-run-commands-in-the-workspace"],
  },
  {
    question: "let the agent click around in mac apps",
    answers: ["browser-simulator-terminal#computer-use-let-an-agent-operate-desktop-apps"],
  },
  { question: "where is the config file saved", answers: ["settings#where-settings-are-stored"] },
  {
    question: "keyboard shortcut to approve",
    answers: ["keyboard#shortcuts-for-turns-and-approvals"],
  },
  {
    question: "shortcuts are different on my pc",
    answers: ["keyboard#shortcuts-that-differ-on-windows"],
  },
  // Working with agents
  {
    question: "my session says limited what does that mean",
    answers: ["session-states#limited-is-a-wait-not-an-error", "words#limited-vs-failed"],
  },
  {
    question: "how do I mark a session as finished",
    answers: [
      "session-states#archive-a-session-when-you-finish-there-is-no-done-state",
      "words#archive-vs-done",
    ],
  },
  {
    question: "what happens to running agents when the daemon restarts",
    answers: ["session-states#what-happens-to-sessions-when-the-daemon-restarts"],
  },
  {
    question: "open the session in the claude cli instead",
    answers: [
      "session-states#continue-a-session-in-the-harnesss-own-terminal",
      "browser-simulator-terminal#open-an-agent-session-in-its-harnesss-own-interface",
    ],
  },
  {
    question: "the agent needs an api key from me",
    answers: ["approvals#give-an-agent-a-secret", "agent-tools#give-the-agent-a-secret"],
  },
  {
    question: "can one agent kick off other agents",
    answers: [
      "approvals#let-agents-start-and-steer-other-agent-sessions",
      "agent-tools#ask-an-agent-to-start-another-agent-session",
    ],
  },
  {
    question: "send a message while the agent is still working",
    answers: ["composer#steer-a-running-turn-or-queue-the-next-message"],
  },
  { question: "reference a file in my prompt", answers: ["composer#mention-a-file-with"] },
  { question: "paste a screenshot into the chat", answers: ["composer#attach-files-and-images"] },
  {
    question: "how full is the context window",
    answers: ["composer#see-what-fills-the-context-window"],
  },
  {
    question: "switch from claude to codex halfway through",
    answers: ["composer#fork-an-agent-session-to-change-harness-or-retry"],
  },
  {
    question: "where does finished work from a constellation get merged",
    answers: ["constellations#where-accepted-work-merges"],
  },
  {
    question: "how much did my constellation cost",
    answers: ["constellations#see-what-a-constellation-cost"],
  },
  {
    question: "what is a gate in a constellation",
    answers: ["constellations#constellation-terms"],
  },
  {
    question: "a worker task keeps failing",
    answers: ["constellations#when-a-task-does-not-finish-attempt-states"],
  },
  {
    question: "can the agent look up what we did last week",
    answers: ["agent-tools#search-earlier-agent-sessions"],
  },
  {
    question: "why was this code written this way",
    answers: ["agent-tools#find-out-why-code-was-written"],
  },
  {
    question: "agent draws charts in the chat",
    answers: ["visualizations#", "visualizations#when-an-agent-draws-a-visualization"],
  },
  {
    question: "can a chart the agent made load stuff from the internet",
    answers: ["visualizations#what-a-visualization-can-and-cannot-reach"],
  },
  {
    question: "pair program with a teammate in one session",
    answers: [
      "shared-sessions#share-an-agent-session",
      "shared-sessions#work-together-in-a-shared-session",
    ],
  },
  {
    question: "difference between contributor and commenter",
    answers: ["shared-sessions#roles-contributor-and-commenter"],
  },
  // Hosts
  {
    question: "run agents on my linux server over ssh",
    answers: ["remote-hosts#add-a-remote-host", "remote-hosts#"],
  },
  {
    question: "what gets installed on the server",
    answers: ["remote-hosts#what-the-install-does-on-the-host"],
  },
  {
    question: "ssh warns the host key changed",
    answers: ["remote-hosts#when-the-host-key-changes"],
  },
  {
    question: "cap how many agents run on one machine",
    answers: ["remote-hosts#limit-how-much-work-a-host-takes"],
  },
  {
    question: "my host keeps saying reconnecting",
    answers: ["connection-states#reconnecting-is-not-a-failure"],
  },
  {
    question: "host shows offline",
    answers: ["connection-states#offline-the-host-was-unreachable-for-10-minutes"],
  },
  {
    question: "wifi icon with a line through it",
    answers: ["connection-states#the-crossed-out-wi-fi-icon-in-the-title-bar"],
  },
  { question: "get beta builds", answers: ["updates#choose-an-update-channel"] },
  { question: "protocol version mismatch error", answers: ["updates#fix-a-protocol-mismatch"] },
  {
    question: "stop the daemon updating itself",
    answers: ["updates#turn-automatic-daemon-upgrades-on-or-off"],
  },
  // Mobile App
  {
    question: "my phone stopped buzzing",
    answers: [
      "mobile-attention#how-a-notification-reaches-your-phone",
      "mobile-attention#choose-what-reaches-the-phone",
      "mobile-attention#quiet-phone-while-you-are-at-your-mac",
    ],
  },
  {
    question: "why don't I get phone alerts when I'm at my desk",
    answers: ["mobile-attention#quiet-phone-while-you-are-at-your-mac"],
  },
  {
    question: "connect my iphone to polaris",
    answers: ["mobile-link#link-the-phone-with-the-qr-code", "mobile-link#"],
  },
  {
    question: "the qr code won't scan",
    answers: ["mobile-link#link-the-phone-without-the-camera", "mobile-link#if-linking-fails"],
  },
  {
    question: "can the relay read my code",
    answers: ["mobile-link#what-the-polaris-relay-can-and-cannot-see"],
  },
  { question: "remove my phone", answers: ["mobile-link#unlink-the-phone"] },
  {
    question: "talk to the agent instead of typing on my phone",
    answers: ["mobile-sessions#dictate-a-message"],
  },
  { question: "home screen widget", answers: ["mobile-attention#widgets"] },
  { question: "lock screen live activity", answers: ["mobile-attention#the-live-activity"] },
  {
    question: "approve a turn from my phone",
    answers: [
      "mobile-review#accept-or-send-back-a-turn",
      "mobile-attention#answer-from-a-notification",
    ],
  },
  { question: "which iphones are supported", answers: ["mobile#supported-devices"] },
  // Extensions
  {
    question: "search my sessions from raycast",
    answers: ["raycast#search-agent-sessions", "raycast#"],
  },
  { question: "revoke an extension's access", answers: ["extensions#see-and-revoke-pairings"] },
  {
    question: "reply to the agent from my smart glasses with my voice",
    answers: ["even-g2#reply-by-voice"],
  },
  {
    question: "add polaris as a connector in claude.ai",
    answers: ["remote-agents#connect-claude"],
  },
  {
    question: "write my own plugin in typescript",
    answers: ["sdk#", "extensions#build-your-own", "sdk#1-install-the-sdk"],
  },
  {
    question: "approve a request from code with the sdk",
    answers: ["sdk#8-answer-approvals", "sdk-reference#respondtoapproval"],
  },
  {
    question: "use the sdk in a web page",
    answers: ["sdk#run-in-a-browser-or-a-web-view", "sdk-reference#transports"],
  },
  { question: "what errors can the sdk throw", answers: ["sdk-reference#errors"] },
  // Reference
  { question: "what flag picks the harness on the cli", answers: ["cli#polaris-session-start"] },
  {
    question: "list sessions from the terminal as json",
    answers: ["cli#polaris-session-list", "cli#flags-output-and-exit-codes"],
  },
  { question: "uninstall polaris from a server", answers: ["cli#polaris-uninstall"] },
  {
    question: "check the daemon is healthy from the command line",
    answers: ["cli#polaris-selftest"],
  },
  {
    question: "what's the difference between approve and accept",
    answers: ["words#approve-vs-accept-on-a-claim"],
  },
  {
    question: "how do I avoid a tool call running twice on retry",
    answers: ["mcp-reference#retries-and-requestid"],
  },
  {
    question: "what tools does a constellation worker get",
    answers: ["mcp-reference#constellation-worker-tools"],
  },
  {
    question: "ask gemini for a second opinion from claude code",
    answers: ["subagents#", "subagents#how-polaris-subagents-start"],
  },
  {
    question: "where do approvals from a subagent appear",
    answers: ["subagents#approvals-and-permissions"],
  },
  {
    question: "what inputs does the subagent mcp tool take",
    answers: ["mcp-reference#subagent"],
  },
  {
    question: "how do I turn off telemetry with an environment variable",
    answers: [
      "product-telemetry#per-host-environment-overrides-and-builds-that-never-send",
      "product-telemetry#turn-product-telemetry-off",
    ],
  },
  {
    question: "does polaris send my prompts or code in telemetry",
    answers: ["product-telemetry#what-is-never-sent", "product-telemetry#"],
  },
  {
    question: "how long does polaris keep telemetry and crash data",
    answers: ["product-telemetry#retention"],
  },
  {
    question: "can I reset my anonymous telemetry id",
    answers: ["product-telemetry#installation-ids-and-resetting-them"],
  },
  {
    question: "how do I send feedback or a bug report from Polaris",
    answers: ["sending-feedback#open-the-feedback-dialog", "sending-feedback#"],
  },
  {
    question: "how long does polaris keep my feedback and diagnostics bundle",
    answers: ["sending-feedback#what-is-sent"],
  },
];
