/**
 * The focus swap (DESIGN.md): the Lead's Intent column shows a worker's live session (C2, C3)
 * or the handover summary (C9); a breadcrumb leads back. The graph stays put.
 */
import { isKnownHarness, MessageTarget } from "@polaris/protocol";
import { ChevronLeftIcon, ChevronRightIcon, HarnessMark } from "@polaris/ui";
import type { ReactNode } from "react";
import { openSessionReview } from "../../../routes/review.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import { type SessionChrome, SessionChromeContext, SessionIntent } from "../../session/index.ts";
import { constellationCommands } from "../client.ts";
import { useFacts } from "../hooks.ts";
import { hostKeyOf } from "../../../store/store.ts";
import {
  type AttemptData,
  type ConstellationRecord,
  currentSetup,
  type Handover,
  idRanges,
  latestAttempts,
  type SetupFact,
  span,
  type TaskData,
} from "../model/index.ts";
import { FocusView, focusViewOf, missingLine } from "../model/focusView.ts";
import { type Focus, leadKey, patchLeadUi, type ReviewMode, useLeadUi } from "../state.ts";
import { BriefCard } from "./cards.tsx";
import { ClaimCard } from "./claim.tsx";
import { HandoverBody } from "./handover.tsx";

const Crumbs = ({
  items,
  onBack,
}: {
  readonly items: ReadonlyArray<string>;
  readonly onBack: () => void;
}) => (
  <nav
    aria-label="Breadcrumb"
    className="text-body text-text-subtle flex min-w-0 items-center gap-1.5"
  >
    <button
      type="button"
      onClick={onBack}
      className="hover:text-text-default flex min-w-0 cursor-default items-center gap-1.5"
    >
      <ChevronLeftIcon size={12} />
      <span className="truncate">{items[0]}</span>
    </button>
    {items.slice(1).map((item, n) => (
      <span key={`${item}${n}`} className="flex min-w-0 items-center gap-1.5">
        <ChevronRightIcon size={10} className="text-text-faint shrink-0" />
        <span className={n === items.length - 2 ? "text-text-default truncate" : "truncate"}>
          {item}
        </span>
      </span>
    ))}
  </nav>
);

export const FocusHeader = ({
  crumbs,
  onBack,
  title,
  harness,
  status,
  aside,
}: {
  readonly crumbs: ReadonlyArray<string>;
  readonly onBack: () => void;
  readonly title: string;
  readonly harness: string | null;
  readonly status: ReactNode;
  readonly aside: ReactNode;
}) => (
  <header
    className="border-hairline pt-panel flex shrink-0 flex-col gap-2 border-b px-5 pb-3.5"
    data-testid="focus-header"
  >
    <Crumbs items={crumbs} onBack={onBack} />
    <h1 className="text-title text-text-strong truncate">{title}</h1>
    <div className="flex min-w-0 items-center gap-3 whitespace-nowrap">
      {harness !== null && isKnownHarness(harness) ? (
        <HarnessMark harness={harness} named className="shrink-0" />
      ) : null}
      <span className="text-caption text-text-subtle tabular min-w-0 truncate">{status}</span>
      <span className="flex-1" />
      <span className="text-caption text-text-subtle shrink-0">{aside}</span>
    </div>
  </header>
);

const STATUS: Readonly<Record<AttemptData["state"], string>> = {
  working: "Working",
  blocked: "Blocked",
  review: "In review",
  accepted: "Accepted",
  rejected: "Sent back",
  lost: "Lost",
  failed: "Failed",
};

/** The worker session's first Turn on or after this Attempt began: its brief. */
const useBriefTurn = (hostKey: string | null, attempt: AttemptData) =>
  useApp((s) => {
    if (hostKey === null) return null;
    const model = s.sessions[`${hostKey}\u0000${attempt.sessionId}`];

    return model?.turns.find((t) => t.turn.startedAt >= attempt.startedAt)?.turn.id ?? null;
  });

export interface WorkerChromeInput {
  readonly leadHostKey: string;
  readonly record: ConstellationRecord;
  readonly task: TaskData;
  readonly attempt: AttemptData;
  readonly leadTitle: string;
}

/** Brief and Claim cards for a worker session, focused or opened from the sidebar. */
export const useWorkerChrome = (input: WorkerChromeInput): SessionChrome => {
  const { leadHostKey, record, task, attempt, leadTitle } = input;
  const c = record.constellation;
  const hosts = useApp((s) => s.hosts);
  const workerHost = hostKeyOf(hosts, attempt.hostId);
  const briefTurn = useBriefTurn(workerHost, attempt);
  const facts = useFacts(record);
  const key = leadKey(leadHostKey, c.leadSessionId);
  const ui = useLeadUi(key);
  const shell = useShellActions();
  const latest = latestAttempts(c);
  const accepted = task.deps.filter((d) => latest.get(d)?.state === "accepted");
  const handed = attempt.handedUpAt != null;
  const review = ui.review?.attemptId === attempt.id ? ui.review.mode : null;

  const openInReview = () => {
    if (workerHost !== null) openSessionReview(shell, workerHost, attempt.sessionId);
  };

  return {
    promptCard: ({ turnId, folded, onToggle }) =>
      turnId === briefTurn ? (
        <BriefCard
          leadTitle={leadTitle}
          task={task}
          attempt={attempt}
          accepted={accepted}
          folded={folded || attempt.claim != null}
          onToggle={onToggle}
        />
      ) : null,
    trailer:
      attempt.claim == null ? undefined : (
        <ClaimCard
          hostKey={leadHostKey}
          record={record}
          task={task}
          attempt={attempt}
          facts={facts}
          paused={c.state === "paused"}
          handed={handed}
          review={review}
          onReview={(mode: ReviewMode | null) =>
            patchLeadUi(key, () => ({
              review: mode === null ? null : { attemptId: attempt.id, mode },
            }))
          }
          onOpenInReview={openInReview}
          menu={null}
          leadMark={
            facts.lead.harness === null || !isKnownHarness(facts.lead.harness) ? null : (
              <HarnessMark harness={facts.lead.harness} size={18} />
            )
          }
        />
      ),
  };
};

/** The Lead's focus resolved against the Constellation shown, its Hosts and its setups. */
export const useLeadFocusView = (
  leadHostKey: string,
  record: ConstellationRecord,
  focus: Focus | null
): FocusView => {
  const c = record.constellation;
  const facts = useFacts(record);
  const hosts = useApp((s) => s.hosts);
  const taskId = focus?.kind === "task" ? focus.taskId : null;

  const attempt =
    taskId === null ? null : (c.attempts.findLast((a) => a.taskId === taskId) ?? null);

  return focusViewOf({
    focus,
    shownId: c.id,
    task: taskId === null ? null : (c.tasks.find((t) => t.id === taskId) ?? null),
    attempt,
    setup: taskId === null ? null : currentSetup(facts.setup(taskId), attempt),
    workerHost: attempt === null ? null : hostKeyOf(hosts, attempt.hostId),
    handover:
      focus?.kind === "handover"
        ? (record.handovers.find((h) => h.revision === focus.revision) ?? null)
        : null,
  });
};

/** The Intent for a focus other than the Lead's own conversation; null for that one. */
export const FocusOn = ({
  view,
  leadHostKey,
  record,
  leadTitle,
}: {
  readonly view: FocusView;
  readonly leadHostKey: string;
  readonly record: ConstellationRecord;
  readonly leadTitle: string;
}) => {
  const back = () =>
    patchLeadUi(leadKey(leadHostKey, record.constellation.leadSessionId), () => ({
      focus: null,
      review: null,
    }));

  const line = missingLine(view);

  if (line !== null) return <FocusMissing line={line} onBack={back} />;

  return FocusView.$match(view, {
    Setup: ({ task, setup }) => (
      <SetupFocus
        leadHostKey={leadHostKey}
        record={record}
        task={task}
        setup={setup}
        leadTitle={leadTitle}
      />
    ),
    Worker: ({ task, attempt, workerHost }) => (
      <WorkerFocusOn
        leadHostKey={leadHostKey}
        record={record}
        task={task}
        attempt={attempt}
        leadTitle={leadTitle}
        workerHost={workerHost}
      />
    ),
    Handover: ({ handover }) => (
      <HandoverFocus
        leadHostKey={leadHostKey}
        record={record}
        handover={handover}
        leadTitle={leadTitle}
      />
    ),
    Lead: () => null,
    NotInGraph: () => null,
    NotStarted: () => null,
    HostUnknown: () => null,
    HandoverMissing: () => null,
  });
};

/** The Intent for a Task focus, as the Lead's Intent shows it. */
export const WorkerFocus = ({
  leadHostKey,
  record,
  taskId,
  leadTitle,
}: {
  readonly leadHostKey: string;
  readonly record: ConstellationRecord;
  readonly taskId: string;
  readonly leadTitle: string;
}) => {
  const view = useLeadFocusView(leadHostKey, record, {
    kind: "task",
    taskId,
    constellationId: record.constellation.id,
  });

  return <FocusOn view={view} leadHostKey={leadHostKey} record={record} leadTitle={leadTitle} />;
};

const FocusMissing = ({ line, onBack }: { readonly line: string; readonly onBack: () => void }) => (
  <section
    className="text-body text-text-subtle grid flex-1 place-items-center"
    data-testid="focus-missing"
  >
    <button type="button" onClick={onBack} className="cursor-default">
      {line} · back to the lead
    </button>
  </section>
);

const WorkerFocusOn = ({
  leadHostKey,
  record,
  task,
  attempt,
  leadTitle,
  workerHost,
}: WorkerChromeInput & { readonly workerHost: string }) => {
  const c = record.constellation;
  const key = leadKey(leadHostKey, c.leadSessionId);
  const facts = useFacts(record);
  const worker = facts.worker(attempt);
  const number = c.attempts.filter((a) => a.taskId === task.id).length;
  const cards = useWorkerChrome({ leadHostKey, record, task, attempt, leadTitle });
  const back = () => patchLeadUi(key, () => ({ focus: null, review: null }));

  const chrome: SessionChrome = {
    ...cards,
    header: (
      <FocusHeader
        crumbs={[leadTitle, task.group ?? c.name, task.id]}
        onBack={back}
        title={`${task.id} · ${task.title}`}
        harness={worker.harness}
        status={`${STATUS[attempt.state]} · attempt ${number} · ${span(attempt.startedAt, facts.now)}`}
        aside={task.deps.length === 0 ? null : `after ${idRanges(task.deps)}`}
      />
    ),
    composer: {
      placeholder: `Steer ${task.id} directly · the lead sees it`,
      onSubmit: (text) =>
        constellationCommands.message(
          leadHostKey,
          {
            constellationId: c.id,
            target: MessageTarget.cases.Worker.make({ attemptId: attempt.id }),
            text,
            authority: "conversation",
          },
          `Couldn't steer ${task.id}`
        ),
    },
  };

  return (
    <SessionChromeContext.Provider value={chrome}>
      <SessionIntent hostKey={workerHost} sessionId={attempt.sessionId} />
    </SessionChromeContext.Provider>
  );
};

const setupStatus = (setup: SetupFact, now: number) => {
  if (!setup.failed) return `Setting up · ${span(setup.run.startedAt, now)}`;

  return setup.run.exitCode === null ? "Setup failed" : `Setup failed · exit ${setup.run.exitCode}`;
};

/**
 * A Task whose worktree setup runs or failed has no Attempt yet: the focus shows the worker
 * Session's transcript (its setup card), and the composer talks to the Lead.
 */
const SetupFocus = ({
  leadHostKey,
  record,
  task,
  setup,
  leadTitle,
}: Omit<WorkerChromeInput, "attempt"> & { readonly setup: SetupFact }) => {
  const c = record.constellation;
  const facts = useFacts(record);

  const harness = useApp(
    (s) => s.hostModels[setup.hostKey]?.sessions.get(setup.sessionId)?.session.harness ?? null
  );

  const back = () =>
    patchLeadUi(leadKey(leadHostKey, c.leadSessionId), () => ({ focus: null, review: null }));

  const chrome: SessionChrome = {
    header: (
      <FocusHeader
        crumbs={[leadTitle, task.group ?? c.name, task.id]}
        onBack={back}
        title={`${task.id} · ${task.title}`}
        harness={harness}
        status={setupStatus(setup, facts.now)}
        aside={setup.remoteHost === null ? null : `on ${setup.remoteHost}`}
      />
    ),
    composer: {
      placeholder: `Message the lead about ${task.id}`,
      onSubmit: (text) =>
        constellationCommands.message(
          leadHostKey,
          {
            constellationId: c.id,
            target: MessageTarget.cases.Lead.make({}),
            text: `About ${task.id} (${task.title}): ${text}`,
            authority: "conversation",
          },
          "Couldn't message the lead"
        ),
    },
  };

  return (
    <SessionChromeContext.Provider value={chrome}>
      <SessionIntent hostKey={setup.hostKey} sessionId={setup.sessionId} />
    </SessionChromeContext.Provider>
  );
};

const HandoverFocus = ({
  leadHostKey,
  record,
  handover,
  leadTitle,
}: {
  readonly leadHostKey: string;
  readonly record: ConstellationRecord;
  readonly handover: Handover;
  readonly leadTitle: string;
}) => {
  const c = record.constellation;
  const key = leadKey(leadHostKey, c.leadSessionId);
  const facts = useFacts(record);
  const back = () => patchLeadUi(key, () => ({ focus: null }));

  const chrome: SessionChrome = {
    header: (
      <FocusHeader
        crumbs={[leadTitle, c.name, "Handover"]}
        onBack={back}
        title={`Handed to a new lead at ${new Date(handover.at).toTimeString().slice(0, 5)}`}
        harness={facts.lead.harness}
        status="previous lead → this session"
        aside={null}
      />
    ),
    body: (
      <HandoverBody leadHostKey={leadHostKey} record={record} handover={handover} facts={facts} />
    ),
  };

  return (
    <SessionChromeContext.Provider value={chrome}>
      <SessionIntent hostKey={leadHostKey} sessionId={c.leadSessionId} />
    </SessionChromeContext.Provider>
  );
};
