/** A check set written before the second round of search changes and never tuned on: it reports, it does not gate. */
import type { Question } from "./questions";

export const freshQuestions: readonly Question[] = [
  {
    question: "is there a linux version",
    answers: ["install#what-you-need", "remote-hosts#", "remote-hosts#when-to-add-a-remote-host"],
  },
  {
    question: "do I have to pay or make an account",
    answers: ["install#", "install#what-you-need", "tldr#"],
  },
  {
    question: "can my bots keep working on a cloud vm while my mac is off",
    answers: [
      "how-it-fits#what-keeps-running-when-you-close-the-app-or-the-laptop",
      "tour#1830-close-the-laptop-while-devbox-keeps-working",
      "remote-hosts#when-to-add-a-remote-host",
    ],
  },
  {
    question: "the agent ran out of tokens and stopped",
    answers: [
      "session-states#limited-is-a-wait-not-an-error",
      "session-states#states-that-stop-a-turn-failed-and-limited",
      "words#limited-vs-failed",
    ],
  },
  {
    question: "agent crashed with an error",
    answers: [
      "session-states#states-that-stop-a-turn-failed-and-limited",
      "words#limited-vs-failed",
    ],
  },
  {
    question: "change what the agent is doing mid-reply",
    answers: [
      "composer#steer-a-running-turn-or-queue-the-next-message",
      "first-session#watch-the-turn-and-steer-it",
      "mobile-sessions#steer-a-running-turn-or-queue-a-follow-up",
    ],
  },
  {
    question: "test the agent's branch without touching my own files",
    answers: ["review#run-the-change-before-you-accept-it"],
  },
  { question: "remove everything polaris put on a machine", answers: ["cli#polaris-uninstall"] },
  {
    question: "can the cloud thing in the middle see my prompts",
    answers: ["mobile-link#what-the-polaris-relay-can-and-cannot-see"],
  },
  {
    question: "upgrade the background service on my server",
    answers: [
      "updates#how-daemon-upgrades-work",
      "cli#polaris-upgrade",
      "remote-hosts#upgrades-after-the-first-install",
    ],
  },
  {
    question: "where did the green check mark merge button go",
    answers: ["review#accept-the-work-of-an-agent-session", "words#approve-vs-accept-on-a-claim"],
  },
  {
    question: "agent wants to run rm -rf should I allow it",
    answers: ["approvals#answer-a-tool-approval", "first-session#answer-the-first-approval"],
  },
  {
    question: "yolo mode where it never asks",
    answers: [
      "approvals#choose-how-often-an-agent-asks-permission-modes",
      "first-session#choose-how-often-the-agent-asks",
    ],
  },
  {
    question: "get a ping when an agent is waiting on me",
    answers: [
      "approvals#get-notified-when-an-agent-needs-you",
      "settings#when-polaris-sends-notifications",
    ],
  },
  {
    question: "break a big refactor into pieces for several agents",
    answers: [
      "constellations#",
      "tldr#use-a-constellation-for-large-changes",
      "constellations#start-a-constellation",
      "tour#1400-split-a-large-change-into-a-constellation",
    ],
  },
  {
    question: "what does the lead agent do vs the workers",
    answers: [
      "constellations#constellation-terms",
      "constellations#how-a-constellation-runs-step-by-step",
    ],
  },
  { question: "slash commands", answers: ["composer#run-slash-commands-and-skills"] },
  {
    question: "pick a different model",
    answers: [
      "composer#the-composer-footer-model-subagents-context-and-permissions",
      "mobile-sessions#change-the-workspace-the-harness-or-the-model",
    ],
  },
  {
    question: "let a colleague watch my session",
    answers: [
      "shared-sessions#share-an-agent-session",
      "shared-sessions#roles-contributor-and-commenter",
      "shared-sessions#",
    ],
  },
  {
    question: "the app can't reach my server and asks for a password",
    answers: ["connection-states#needs-attention-problems-that-only-you-can-fix"],
  },
  {
    question: "what does the dimmed host mean",
    answers: [
      "connection-states#reconnecting-is-not-a-failure",
      "connection-states#the-four-connection-states",
    ],
  },
  {
    question: "ssh config alias for my host",
    answers: ["remote-hosts#add-a-remote-host", "remote-hosts#what-you-need-before-you-add-a-host"],
  },
  {
    question: "where do I download the newest version",
    answers: ["updates#update-the-desktop-app", "install#install-the-desktop-app-on-a-mac"],
  },
  {
    question: "is there an android app",
    answers: ["mobile#supported-devices", "mobile#what-the-mobile-app-is"],
  },
  {
    question: "set up the phone app the first time",
    answers: [
      "mobile-link#link-the-phone-with-the-qr-code",
      "mobile-link#",
      "mobile-link#how-linking-works",
    ],
  },
  {
    question: "notifications on my phone even though I'm at the computer",
    answers: [
      "mobile-attention#quiet-phone-while-you-are-at-your-mac",
      "mobile-attention#choose-what-reaches-the-phone",
    ],
  },
  {
    question: "start a new agent from my phone",
    answers: ["mobile-sessions#start-an-agent-session", "mobile-sessions#"],
  },
  {
    question: "say yes to a request from the lock screen",
    answers: ["mobile-attention#answer-from-a-notification", "mobile-attention#outside-the-app"],
  },
  {
    question: "hotkey to open the command palette",
    answers: [
      "keyboard#shortcuts-for-views-and-windows",
      "words#command-palette-vs-jump-menu",
      "keyboard#",
    ],
  },
  { question: "dark mode", answers: ["settings#general-settings", "mobile#appearance-and-motion"] },
  {
    question: "the agent wants to look at my database",
    answers: [
      "data-traces-requests#what-agents-can-do-with-a-data-source",
      "agent-tools#data-traces-and-requests",
    ],
  },
  {
    question: "find which commit or session wrote this line",
    answers: ["agent-tools#find-out-why-code-was-written", "edit#inline-blame"],
  },
  {
    question: "make the agent find out why my function is slow",
    answers: ["agent-tools#profile-slow-code"],
  },
  {
    question: "agent opens localhost in a browser",
    answers: [
      "browser-simulator-terminal#browser-see-the-web-app-that-the-agent-builds",
      "browser-simulator-terminal#which-addresses-load-from-the-host",
    ],
  },
  {
    question: "raycast says it can't connect",
    answers: ["raycast#fix-connection-and-grant-problems"],
  },
  {
    question: "glasses don't show my host",
    answers: ["even-g2#fix-a-host-that-the-glasses-cannot-reach"],
  },
  {
    question: "stream a session's events from my own script",
    answers: ["sdk#6-follow-an-agent-session", "sdk-reference#feeds", "sdk-reference#sessionview"],
  },
  {
    question: "start an agent session from a shell script",
    answers: [
      "cli#polaris-session-start",
      "sdk#9-start-an-agent-session",
      "sdk-reference#startsession",
    ],
  },
  { question: "exit codes of the polaris command", answers: ["cli#flags-output-and-exit-codes"] },
  {
    question: "how does an agent give me a password prompt without it ending up in the transcript",
    answers: [
      "approvals#give-an-agent-a-secret",
      "agent-tools#give-the-agent-a-secret",
      "mcp-reference#request_secret",
    ],
  },
];
