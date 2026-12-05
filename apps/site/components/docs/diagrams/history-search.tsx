"use client";

/**
 * A search of earlier agent sessions (apps/daemon/src/mcp/sessions/history.ts): the scope, the
 * matching turns as one line each, and the turn the agent then reads in full.
 */
import { Celestial, cn, CodeWell, type Harness, Kicker, SegmentedControl } from "@polaris/ui";
import { type ComponentProps, type KeyboardEvent, useState } from "react";
import { Prompt } from "./app-transcript";
import { InstrumentFigure, WellBody } from "./instrument";

type Scope = "session" | "workspace" | "host";

type CelestialBody = ComponentProps<typeof Celestial>["body"];

const SCOPES: readonly Scope[] = ["session", "workspace", "host"];

type Session = {
  readonly id: string;
  readonly title: string;
  readonly harness: Harness;
  readonly body: CelestialBody;
  readonly workspace: string;
  /** The smallest scope that reaches this agent session. */
  readonly scope: Scope;
};

type Hit = {
  readonly session: Session;
  readonly turn: number;
  readonly at: string;
  readonly when: string;
  /** Where the words matched: prompt, reply, command, files, as the search names it. */
  readonly source: string;
  readonly snippet: string;
  /** The turn as the agent reads it in full. */
  readonly read: string;
};

const THIS: Session = {
  id: "session_4b1e9c27",
  title: "Add backoff to the job runner",
  harness: "claude",
  body: "ringed",
  workspace: "api",
  scope: "session",
};

const CAP: Session = {
  id: "session_b27f9c3e",
  title: "Cap the retry loop",
  harness: "codex",
  body: "banded",
  workspace: "api",
  scope: "workspace",
};

const WEBHOOKS: Session = {
  id: "session_8e41d07a",
  title: "Retry failed webhooks",
  harness: "claude",
  body: "ringed",
  workspace: "api",
  scope: "workspace",
};

const TOAST: Session = {
  id: "session_c90a3f15",
  title: "Retry toast for failed saves",
  harness: "codex",
  body: "banded",
  workspace: "web",
  scope: "host",
};

const HITS: readonly Hit[] = [
  {
    session: THIS,
    turn: 1,
    at: "2026-12-04T09:12:40Z",
    when: "today",
    source: "prompt",
    snippet: "Add backoff to the job runner's retry, like the webhooks one we did last week.",
    read: [
      "# Add backoff to the job runner · claude · working",
      "## Turn 1 · completed · started 2026-12-04T09:12:40Z",
      "Prompt: Add backoff to the job runner's retry, like the webhooks one we did last week.",
      "Assistant: I read src/jobs/runner.ts. Its retry loop has no delay yet.",
    ].join("\n"),
  },
  {
    session: CAP,
    turn: 3,
    at: "2026-12-04T07:02:11Z",
    when: "2 hours ago",
    source: "reply",
    snippet: "…MAX_TRIES now stops the retry loop after 5 tries. I left backoff(i) as it was…",
    read: [
      "# Cap the retry loop · codex · idle",
      "## Turn 3 · completed · started 2026-12-04T07:02:11Z",
      "Prompt: Stop the retry loop after five tries.",
      "$ bun test src/jobs (exit 0)",
      "    12 pass, 0 fail",
      "Changed modify src/jobs/retry.ts",
      "Assistant: MAX_TRIES now stops the retry loop after 5 tries. I left backoff(i) as it was.",
    ].join("\n"),
  },
  {
    session: WEBHOOKS,
    turn: 12,
    at: "2026-11-27T15:40:12Z",
    when: "Nov 27",
    source: "reply",
    snippet:
      "…We decided on exponential backoff for each retry: 1 s, then doubled, capped at 30 s, with full jitter…",
    read: [
      "# Retry failed webhooks · claude · idle",
      "## Turn 12 · completed · started 2026-11-27T15:40:12Z",
      "Prompt: Which backoff should the webhook retry use?",
      "Assistant: We decided on exponential backoff for each retry: 1 s, then doubled, capped at 30 s, with full jitter, so the retries of many webhooks do not arrive together.",
      "Changed modify src/webhooks/retry.ts, add src/webhooks/retry.test.ts",
    ].join("\n"),
  },
  {
    session: WEBHOOKS,
    turn: 9,
    at: "2026-11-27T14:05:47Z",
    when: "Nov 27",
    source: "command",
    snippet: "$ bun test src/webhooks/retry.test.ts … ✓ retry waits for the backoff (3 ms)",
    read: [
      "# Retry failed webhooks · claude · idle",
      "## Turn 9 · completed · started 2026-11-27T14:05:47Z",
      "Prompt: Run the webhook tests again.",
      "$ bun test src/webhooks/retry.test.ts (exit 0)",
      "    ✓ retry waits for the backoff (3 ms)",
      "    1 pass, 0 fail",
    ].join("\n"),
  },
  {
    session: TOAST,
    turn: 5,
    at: "2026-11-20T10:31:02Z",
    when: "Nov 20",
    source: "files",
    snippet: "add src/save/retryBackoff.ts modify src/save/toast.tsx",
    read: [
      "# Retry toast for failed saves · codex · idle",
      "## Turn 5 · completed · started 2026-11-20T10:31:02Z",
      "Prompt: Show a retry toast when a save fails, and wait before the next try.",
      "Changed add src/save/retryBackoff.ts, modify src/save/toast.tsx",
      "Assistant: The toast counts down the backoff before it saves again.",
    ].join("\n"),
  },
];

/** What each scope searched, as the search's first line counts it. */
const SEARCHED: Readonly<Record<Scope, { readonly turns: number; readonly sessions: number }>> = {
  session: { turns: 4, sessions: 1 },
  workspace: { turns: 61, sessions: 5 },
  host: { turns: 148, sessions: 9 },
};

const QUERY = "retry backoff";

const reaches = (scope: Scope, hit: Hit) =>
  SCOPES.indexOf(hit.session.scope) <= SCOPES.indexOf(scope);

const STEP = new Map([
  ["ArrowDown", 1],
  ["ArrowUp", -1],
]);

const keyOf = (hit: Hit) => `${hit.session.id}:${hit.turn}`;

/** One result line, as the agent receives it; other scopes name the agent session too. */
const hitLine = (hit: Hit, scope: Scope) => {
  const where = scope === "session" ? "" : `${hit.session.id} "${hit.session.title}" · `;

  return `- ${where}Turn ${hit.turn} · ${hit.at} · ${hit.source}: ${hit.snippet}`;
};

/** The snippet with the query's words in the strong text colour. */
function Snippet({ text }: { readonly text: string }) {
  return (
    <>
      {text.split(/(retry|backoff)/i).map((part, i) =>
        i % 2 === 1 ? (
          <strong key={i} className="text-text-strong font-medium">
            {part}
          </strong>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

function HitRow({
  hit,
  chosen,
  onPick,
}: {
  readonly hit: Hit;
  readonly chosen: boolean;
  readonly onPick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={chosen}
        onClick={onPick}
        className={cn(
          "flex w-full cursor-default gap-3 rounded-[10px] px-2 py-2 text-left",
          "focus-visible:outline-starlight outline-offset-[-2px] focus-visible:outline-2",
          chosen ? "bg-fill-hover" : "hover:bg-fill-hover/60"
        )}
      >
        <Celestial body={hit.session.body} harness={hit.session.harness} size={24} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-label text-text-strong">{hit.session.title}</span>
          <span className="text-caption text-text-subtle">
            {hit.session.workspace} · turn {hit.turn} · {hit.source} · {hit.when}
          </span>
          <span className="text-caption text-text-default break-words">
            <Snippet text={hit.snippet} />
          </span>
        </span>
      </button>
    </li>
  );
}

/** Your question and the scope the agent searches. */
function Ask({
  scope,
  onScope,
}: {
  readonly scope: Scope;
  readonly onScope: (scope: Scope) => void;
}) {
  return (
    <WellBody className="border-hairline gap-3 border-b">
      <Prompt text="What did we decide about the retry backoff last week?" meta="You · api" />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-caption text-text-subtle">Search in</span>
        <SegmentedControl<Scope>
          aria-label="Search in"
          variant="fill"
          pill
          value={scope}
          onValueChange={onScope}
          options={[
            { value: "session", label: "This session" },
            { value: "workspace", label: "Workspace" },
            { value: "host", label: "Host" },
          ]}
        />
      </div>
    </WellBody>
  );
}

function Hits({
  hits,
  chosen,
  onPick,
}: {
  readonly hits: readonly Hit[];
  readonly chosen: Hit;
  readonly onPick: (hit: Hit) => void;
}) {
  const at = hits.indexOf(chosen);

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const next = at + (STEP.get(event.key) ?? 0);
    const hit = hits[Math.max(0, Math.min(hits.length - 1, next))];

    if (hit !== undefined && next !== at) onPick(hit);
  };

  return (
    <WellBody className="px-2">
      <Kicker className="px-2">Matching turns, newest first</Kicker>
      <ul
        aria-label="Matching turns. Choose one to see what the agent reads."
        onKeyDown={onKeyDown}
        className="flex flex-col"
      >
        {hits.map((hit) => (
          <HitRow key={keyOf(hit)} hit={hit} chosen={hit === chosen} onPick={() => onPick(hit)} />
        ))}
      </ul>
    </WellBody>
  );
}

/** What the agent gets: the search's lines, then the chosen turn in full. */
function AgentView({
  hits,
  chosen,
  scope,
}: {
  readonly hits: readonly Hit[];
  readonly chosen: Hit;
  readonly scope: Scope;
}) {
  const searched = SEARCHED[scope];

  const result = [
    `${hits.length} matches for "${QUERY}" in ${searched.turns} Turns of ${searched.sessions} sessions, newest first.`,
    ...hits.map((hit) => hitLine(hit, scope)),
  ].join("\n");

  return (
    <WellBody>
      <Kicker>What the agent gets back</Kicker>
      <CodeWell size="sm" className="[overflow-wrap:anywhere]">
        {result}
      </CodeWell>
      <Kicker className="pt-1">Then it reads turn {chosen.turn} in full</Kicker>
      <div aria-live="polite">
        <CodeWell size="sm" className="[overflow-wrap:anywhere]">
          {chosen.read}
        </CodeWell>
      </div>
    </WellBody>
  );
}

/** A history search: switch the scope, choose a matching turn, see what the agent reads. */
export function HistorySearch() {
  const [scope, setScope] = useState<Scope>("workspace");
  const [picked, setPicked] = useState(`${WEBHOOKS.id}:12`);
  const hits = HITS.filter((hit) => reaches(scope, hit));
  const chosen = hits.find((hit) => keyOf(hit) === picked) ?? hits[0];

  if (chosen === undefined) return null;
  const searched = SEARCHED[scope];

  return (
    <InstrumentFigure
      label="An agent searches earlier agent sessions for words, then reads the matching turn"
      header={{ title: "Search earlier agent sessions", state: `${hits.length} matches` }}
      wells={[
        <div key="search">
          <Ask scope={scope} onScope={setScope} />
          <Hits hits={hits} chosen={chosen} onPick={(hit) => setPicked(keyOf(hit))} />
        </div>,
        <AgentView key="agent" hits={hits} chosen={chosen} scope={scope} />,
      ]}
      footer={{
        status: `${searched.turns} turns of ${searched.sessions} agent sessions searched`,
      }}
    />
  );
}
