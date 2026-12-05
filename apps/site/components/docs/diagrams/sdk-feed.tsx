"use client";

import { cn, Kicker } from "@polaris/ui";
import { InstrumentFigure, StepButtons, TickMeter, useStepper, WellBody } from "./instrument";

type Out = { readonly text: string; readonly tone?: "dim" | "live" | "fail" };

type Step = {
  readonly name: string;
  readonly code: string;
  readonly out: readonly Out[];
  readonly text: string;
};

const STEPS: readonly Step[] = [
  {
    name: "connect",
    code: `const polaris = await createPolaris({
  pairings: [pairing],
  clientName: "Standup",
});

for (const host of polaris.hosts) {
  const info = await polaris.connect(host.hostId);
  console.log(host.hostName, info.daemonVersion);
}`,
    out: [{ text: "Mac Studio 0.12.3" }],
    text: "The pairing string names the host and how to reach it. connect() opens the connection and presents the pairing's token.",
  },
  {
    name: "list",
    code: `for await (const view of polaris.subscribeHost(hostId)) {
  for (const { session, pendingApprovals } of view.sessions)
    console.log(session.state, session.title, pendingApprovals.length);
  break; // the first view is enough
}`,
    out: [
      { text: "needs-you Fix the flaky login test 1" },
      { text: "working Migrate the billing tables 0" },
      { text: "idle Draft the release notes 0" },
    ],
    text: "A host feed sends the whole view first, then a new view on every change. Breaking out of the loop closes the feed.",
  },
  {
    name: "follow",
    code: `const printed = new Set<string>();
for await (const view of polaris.subscribeSession(hostId, sessionId)) {
  for (const { items } of view.turns)
    for (const item of items)
      if (!printed.has(item.id)) {
        printed.add(item.id);
        console.log(item._tag);
      }
}`,
    out: [
      { text: "UserMessage", tone: "dim" },
      { text: "CommandExecution" },
      { text: "FileChange" },
      { text: "AssistantMessage" },
      { text: "…waiting for the next change", tone: "live" },
    ],
    text: "A session feed holds the latest turns and their finished items. The loop waits for the next change, and resumes on its own after a dropped connection.",
  },
  {
    name: "send",
    code: `await polaris.sendTurn(hostId, sessionId, "Run the tests again");`,
    out: [
      { text: "UserMessage", tone: "dim" },
      { text: "CommandExecution" },
      { text: "…waiting for the next change", tone: "live" },
    ],
    text: "sendTurn resolves once the daemon accepts the turn. The agent's work then arrives through the feed you already follow.",
  },
  {
    name: "approve",
    code: `for await (const view of polaris.subscribeHost(hostId))
  for (const approval of view.approvals) {
    console.log(\`\${approval.kind}: \${approval.title}\`);
    await polaris.respondToApproval(hostId, approval.sessionId,
      approval.id, { kind: "allow" });
  }`,
    out: [
      { text: "command: Run the login tests" },
      { text: "allowed · back to working", tone: "dim" },
    ],
    text: "view.approvals lists every waiting approval, oldest first. Answer with allow, deny or, for a question, answer with text.",
  },
  {
    name: "refusal",
    code: `try {
  await polaris.startSession(hostId, { workspaceId, harness: "claude", prompt });
} catch (error) {
  if (error instanceof NotGranted) console.log(\`needs \${error.needed}\`);
  else throw error;
}`,
    out: [{ text: "needs start", tone: "fail" }],
    text: "The daemon checks the pairing's grant on every request. A refusal is a NotGranted error that names the missing grant.",
  },
];

const KEYWORDS = new Set([
  "const",
  "await",
  "for",
  "of",
  "if",
  "else",
  "try",
  "catch",
  "throw",
  "new",
  "break",
  "instanceof",
  "function",
  "yield",
  "type",
]);

const TOKEN = /(\/\/.*$|`(?:[^`\\]|\\.)*`|"[^"]*"|[A-Za-z_$][\w$]*|\s+|.)/gm;

function tone(token: string, next: string) {
  if (token.startsWith("//")) return "text-syntax-comment";

  if (token.startsWith('"') || token.startsWith("`")) return "text-syntax-string";

  if (KEYWORDS.has(token)) return "text-syntax-keyword";

  if (/^[A-Z]/.test(token)) return "text-syntax-type";

  return next === "(" ? "text-syntax-function" : "text-syntax-punctuation";
}

/** A light highlighter for the figure's few lines: keywords, strings, comments, calls, types. */
export function Code({ code }: { readonly code: string }) {
  const tokens = code.match(TOKEN) ?? [];

  return (
    <pre tabIndex={0} className="overflow-x-auto px-4 py-3.5 font-mono text-[12px] leading-[19px]">
      {tokens.map((token, i) => (
        <span
          key={i}
          className={/^\s+$/.test(token) ? undefined : tone(token, tokens[i + 1] ?? "")}
        >
          {token}
        </span>
      ))}
    </pre>
  );
}

function Terminal({ out }: { readonly out: readonly Out[] }) {
  return (
    <div className="bg-surface-sunken flex min-h-[5rem] flex-col gap-0.5 px-4 py-3.5 font-mono text-[12px] leading-[19px] @[620px]:min-h-[9rem]">
      <span className="text-text-subtle">$ bun standup.ts</span>
      {out.map((line) => (
        <span
          key={line.text}
          className={cn(
            line.tone === undefined && "text-text-strong",
            line.tone === "dim" && "text-text-subtle",
            line.tone === "live" && "text-text-subtle animate-pulse",
            line.tone === "fail" && "text-failed-text"
          )}
        >
          {line.text}
        </span>
      ))}
    </div>
  );
}

/** The quickstart, one call at a time: the code on the left, what it prints on the right. */
export function SdkFeed() {
  const { index, last, go, onKeyDown } = useStepper(STEPS.length);
  // SAFETY: useStepper clamps index to the steps' range.
  const step = STEPS[index] as Step;

  return (
    <section
      aria-roledescription="stepper"
      aria-label="The SDK quickstart, step by step. Use the left and right arrow keys to step."
      onKeyDown={onKeyDown}
    >
      <InstrumentFigure
        label="Code that uses the SDK, and what it prints"
        header={{ title: "standup.ts", state: `step ${index + 1} of ${STEPS.length}` }}
        wells={[
          <div key="panes" className="@container">
            <div className="divide-hairline grid divide-y @[620px]:grid-cols-[1.3fr_1fr] @[620px]:divide-x @[620px]:divide-y-0">
              <Code code={step.code} />
              <Terminal out={step.out} />
            </div>
          </div>,
          <WellBody key="text">
            <Kicker parts={[`step ${index + 1}`, step.name]} />
            <TickMeter
              count={STEPS.length}
              filled={index + 1}
              label="Steps"
              names={STEPS.map((s) => s.name)}
              onPick={go}
            />
            <p aria-live="polite" className="text-body text-text-default pt-1">
              {step.text}
            </p>
          </WellBody>,
        ]}
        footer={{
          status: "Promise API · Node 22 or Bun",
          action: <StepButtons index={index} last={last} go={go} />,
        }}
      />
    </section>
  );
}
