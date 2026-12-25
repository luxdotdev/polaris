/**
 * The open session's composer: sends a Turn, steers the one in flight, stops
 * it (esc), attaches files, and switches Model between Turns (or forks when
 * the Harness can't switch).
 */
import type { Command, RequestId, SessionId } from "@polaris/protocol";
import { useState } from "react";
import { turnNumber } from "../model/turnGroups.ts";
import { type Harness, sessionCelestial } from "@polaris/ui";
import { Commands } from "../../../commands.ts";
import type { SessionData } from "../../../store/plain.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { useUploads } from "../../attachments/index.ts";
import { useLeadConstellation, useWorkerAttempt } from "../../constellation/hooks.ts";
import { fanOut } from "../../constellation/model/fanout.ts";
import { send, showFailure } from "../dispatch.ts";
import { HarnessChip, useHarnessModels } from "../../harness/index.ts";
import { hasCapability, useElapsed, useHost } from "../hooks.ts";
import { formatElapsed, tildePath } from "../model/format.ts";
import { runningCommands, runningPhrase } from "../model/running.ts";
import { subagentRoster } from "../model/subagents.ts";
import { openSubagent } from "../output/actions.ts";
import {
  canQueue,
  type ComposerMode,
  composerMode,
  openQuestion,
  placeholderFor,
  submitCommand,
} from "../model/intent.ts";
import {
  patchSessionUi,
  questionProgress,
  readSessionUi,
  setQuestionProgress,
  useSessionUi,
} from "../state.ts";
import { reopened, typedStep } from "../model/question.ts";
import type { OutboxActions } from "../outbox.ts";
import { askFromComposer, showAside, useAsideView } from "../aside/index.ts";
import { sendRoute } from "../model/sendRoute.ts";
import {
  asideQuestion,
  offeredReply,
  promptFor,
  planDraft,
  sentMessages,
  shellDraft,
  useMentionSearch,
  withConstellationEntry,
} from "../../composer/index.ts";
import { useWorkingVerbs } from "../verbs/index.ts";
import { type ComposerCommands, DraftComposer } from "./DraftComposer.tsx";
import { useComposerCommands } from "./useComposerCommands.ts";
import { useModelChange } from "./useModelChange.ts";
import { ComposerStatus, draftCaption } from "./ComposerStatus.tsx";
import { useSharedQueue } from "./useSharedQueue.tsx";
import { useRecall } from "./useRecall.ts";
import { useSubagentPicker } from "./SubagentPicker.tsx";
import { useCompact } from "./ContextCard.tsx";
import { NoticeStrip } from "./NoticeStrip.tsx";
import { useStop, workingStrip } from "./useStop.tsx";
import { notices } from "../model/notices.ts";
import { useUsageLow } from "./useUsageLow.ts";
import { todoList } from "../model/todoList.ts";
import { type ShellMode, useShellMode } from "./useShellMode.ts";
import { polarisAuthored, type SessionChrome, useSessionChrome } from "../chrome.ts";
import { ComposerEscape, escapeOf } from "./composerKeys.ts";
import { deleteSchedule } from "../../schedule/data/api.ts";
import { useSchedules } from "../../schedule/data/feed.ts";
import { scheduledNotice } from "../model/scheduledTurns.ts";
import { useAway } from "./subagentLive.ts";
import { workspaceCopyTarget } from "../../attachments/copyTarget.ts";

export interface SessionComposerProps {
  readonly hostKey: string;
  readonly uiKey: string;
  readonly harness: Harness;
  readonly session: SessionData;
  readonly model: SessionModel;
  readonly branch: string | undefined;
  readonly onOpenSession?: ((sessionId: SessionId) => void) | undefined;
  /** Steers and follow-ups go through the session's outbox, which shows them until they land. */
  readonly outbox: OutboxActions;
}

/** ↑/↓'s messages: Turns and steers with a Polaris card (a digest, a brief) weren't typed here. */
const sentHistory = (turns: SessionModel["turns"], chrome: SessionChrome) =>
  sentMessages(
    turns.map(({ turn, items }) => ({
      id: turn.id,
      // A shell command comes back in shell mode.
      prompt: turn.shellCommand == null ? turn.prompt : shellDraft(turn.shellCommand),
      notTyped:
        (turn.trigger ?? null) !== null ||
        (turn.feedback ?? null) !== null ||
        turn.idleCompaction === true,
      items,
    })),
    (turnId, itemId) => polarisAuthored(chrome, turnId, itemId)
  );

const SEND_FAILURES: Readonly<Record<ComposerMode["kind"], string>> = {
  send: "Couldn't send",
  steer: "Couldn't steer",
  queue: "Couldn't queue",
  answer: "Couldn't answer",
  blocked: "Couldn't send",
};

/** Whether ↵ does something: a command to send, a follow-up to queue, a shell command to run. */
const canSubmit = (input: {
  readonly chrome: SessionChrome;
  readonly shell: ShellMode;
  readonly command: Command | null;
  readonly mode: ComposerMode;
  readonly draft: string;
}) => {
  if (input.chrome.composer !== undefined) return input.draft.trim() !== "";

  if (input.shell.active) return input.shell.ready;

  return input.command !== null || (input.mode.kind === "queue" && input.draft.trim() !== "");
};

/** The share of the context window in use; null until the Harness says how large it is. */
const contextShare = (session: SessionData): number | null => {
  const usage = session.contextUsage;

  return usage === null || usage.windowTokens === null || usage.windowTokens <= 0
    ? null
    : usage.usedTokens / usage.windowTokens;
};

/** The latest Turn and how many Subagents it started, for the fan-out suggestion. */
const latestFanOut = (turns: SessionModel["turns"]) => {
  const latest = turns.at(-1);

  return latest === undefined ? null : { id: latest.turn.id, subagents: latest.subagents.length };
};

export const SessionComposer = (props: SessionComposerProps) => {
  const { hostKey, uiKey, harness, session, model } = props;
  const host = useHost(hostKey);
  const asideComposer = useAsideView(hostKey, session.id).view.composer;
  const ui = useSessionUi(uiKey);
  const lead = useLeadConstellation(hostKey, session.id) !== null;
  const worker = useWorkerAttempt(hostKey, session.id) !== null;
  const [planFocus, setPlanFocus] = useState(0);
  const lastTurn = model.turns.at(-1)?.turn ?? null;
  const escape = escapeOf({ lastTurn: lastTurn?.status ?? null, state: session.state });
  // The working strip, its clock and its verbs all follow `escapeOf`: no strip, no ticking.
  const stoppable = ComposerEscape.$is("Stop")(escape);
  const elapsed = useElapsed(lastTurn?.startedAt ?? null, stoppable);
  const stopper = useStop(hostKey, session.id, model.turns.at(-1));

  const verbs = useWorkingVerbs({
    hostKey,
    harness,
    cwd: session.cwd,
    turnId: stoppable ? (lastTurn?.id ?? null) : null,
  });

  const mode = composerMode({
    state: session.state,
    lastTurn: lastTurn?.status ?? null,
    pendingApprovals: model.pendingApprovals.length,
    question: openQuestion(model.pendingApprovals, session.id),
    canSteer: hasCapability(host, "session.steer"),
  });

  const steersAttachments =
    useHarnessModels(hostKey, session.harness).steersAttachments &&
    hasCapability(host, "session.steer-attachments");

  const [pickerOpen, setPickerOpen] = useState(false);
  const [contextDismissedAt, setContextDismissedAt] = useState<number | null>(null);
  const usage = useUsageLow(hostKey, session);
  const schedules = useSchedules(hostKey);
  const compact = useCompact(hostKey, session);
  const chrome = useSessionChrome();

  const change = useModelChange(props);
  const shared = useSharedQueue(hostKey, session.id, model);

  const recall = useRecall(
    {
      hostKey,
      uiKey,
      sessionId: session.id,
      model,
      viewer: shared.viewer,
      steers: hasCapability(host, "session.recall-steer"),
    },
    ui.recall,
    ui.outbox
  );

  // Scans every Turn, so it runs on ↑/↓ against the latest render's Turns, not on each frame.
  // While ↑ holds a message, ↑/↓ only move the caret.
  const history = () => (ui.recall === null ? sentHistory(model.turns, chrome) : []);
  const fastAvailable = session.harness === "codex" && hasCapability(host, "session.service-tier");

  const listed: ComposerCommands = useComposerCommands({
    hostKey,
    workspaceId: session.workspaceId,
    harness: session.harness,
    cwd: session.cwd,
    openModels: () => setPickerOpen(true),
    toggleFast: change.fast(fastAvailable),
    asides: hasCapability(host, "session.asides"),
  });

  // Trust never gates a Constellation: the Host running them is enough (ENG-1138).
  const constellations = hasCapability(host, "constellation") && !worker;

  const commands: ComposerCommands = {
    ...listed,
    options: withConstellationEntry(listed.options, constellations),
  };

  const shownCwd = tildePath(session.cwd, host?.status.host?.homeDir ?? null);
  const mentions = useMentionSearch(hostKey, session.cwd, hasCapability(host, "files.search"));

  const shell = useShellMode({
    hostKey,
    uiKey,
    sessionId: session.id,
    harness: session.harness,
    mode,
    draft: ui.draft,
    where: shownCwd,
    outbox: props.outbox,
    elsewhere: chrome.composer !== undefined,
  });

  // What the Turn sends: a Codex custom prompt goes expanded (`promptFor`).
  const text = promptFor(ui.draft, commands.options);
  const draft = { text, attachments: ui.attachments.map((a) => a.id) };
  const command = submitCommand(mode, session.id, draft);
  // `/btw <question>` asks in the Aside: the Turn and the queue are left alone.
  const aside = asideQuestion(ui.draft);

  const { upload, uploads } = useUploads(
    {
      hostKey,
      workspaceId: session.workspaceId,
      sessionId: session.id,
      copyTo: workspaceCopyTarget(session.cwd, shownCwd),
    },
    (staged) => patchSessionUi(uiKey, (u) => ({ attachments: [...u.attachments, staged] }))
  );

  /** `/btw`, shell mode or another owner first; true when the draft went there. */
  const routed = (key: "enter" | "queue"): boolean => {
    const route = sendRoute(
      { elsewhere: chrome.composer !== undefined, shell: shell.active, aside },
      key
    );

    if (route.kind === "elsewhere" && chrome.composer !== undefined)
      submitElsewhere(chrome.composer.onSubmit);

    if (route.kind === "shell") shell.submit();

    if (route.kind === "aside") ask(route.question);

    if (route.kind === "aside-elsewhere")
      showFailure(
        "Couldn't ask",
        "/btw asks in a session's own composer, not when steering a task"
      );

    return route.kind !== "turn";
  };

  const queue = () => {
    if (recall.submit(text)) return;

    if (routed("queue")) return;

    if (!canQueue(mode) || (ui.draft.trim() === "" && ui.attachments.length === 0)) return;

    // In a shared session the follow-up waits in the Host's queue, in order with everyone's.
    if (shared.queue === null) props.outbox.queue(text, ui.attachments);
    else shared.queue(text, ui.attachments);
    patchSessionUi(uiKey, () => ({ draft: "", attachments: [] }));
  };

  const submit = () => {
    if (chrome.composer === undefined && recall.submit(text)) return;

    if (routed("enter")) return;

    if (mode.kind === "queue") return queue();

    if (command === null) return;

    // Where a steer can't carry attachments, a draft with them waits for the next Turn instead.
    if (mode.kind === "steer" && ui.attachments.length > 0 && !steersAttachments) return queue();

    if (mode.kind === "steer") {
      props.outbox.steer(text, ui.attachments);
      patchSessionUi(uiKey, () => ({ draft: "", attachments: [] }));

      return;
    }

    if (mode.kind === "answer") return answerQuestion(mode.requestId, command);

    sendDraft(command);
  };

  /** Sends `command` from the draft; a refusal puts the draft back and runs `refused`. */
  const sendDraft = (command: Command, refused?: () => void) => {
    const kept = ui;

    patchSessionUi(uiKey, () => ({ draft: "", attachments: [] }));
    void send(hostKey, command, SEND_FAILURES[mode.kind]).then((ok) => {
      if (ok) return;
      patchSessionUi(uiKey, () => ({ draft: kept.draft, attachments: kept.attachments }));
      refused?.();
    });
  };

  /** The draft stays until the Host takes the question; a refusal shows in the Aside tab. */
  const ask = (question: string) => {
    const kept = ui.draft;

    if (question === "") return showAside(hostKey, session.id);
    void askFromComposer(
      { hostKey, sessionId: session.id, hostLabel: host?.label ?? "this host" },
      question,
      asideComposer
    ).then((ok) => {
      if (ok) patchSessionUi(uiKey, ({ draft }) => ({ draft: draft === kept ? "" : draft }));
    });
  };

  /**
   * A typed answer fills the question card's current question and moves on, or sends, marking
   * the card sent; once sent, nothing more goes until a refusal opens both again.
   */
  const answerQuestion = (requestId: RequestId, plain: Command) => {
    const request = model.pendingApprovals.find(
      (r) => r.sessionId === session.id && r.id === requestId
    );

    if (request === undefined) return sendDraft(plain);
    const step = typedStep(request, questionProgress(ui, request), text.trim());

    if (step.kind === "held") return;
    setQuestionProgress(uiKey, request, step.progress);

    if (step.kind === "next") return patchSessionUi(uiKey, () => ({ draft: "", attachments: [] }));

    sendDraft(
      Commands.RespondToApproval({ sessionId: session.id, requestId, decision: step.decision }),
      () => {
        const open = reopened(questionProgress(readSessionUi(uiKey), request));

        if (open !== null) setQuestionProgress(uiKey, request, open);
      }
    );
  };

  const submitElsewhere = (onSubmit: (text: string) => Promise<boolean>) => {
    const kept = ui.draft;

    if (kept.trim() === "") return;
    patchSessionUi(uiKey, () => ({ draft: "" }));
    void onSubmit(kept).then((ok) => {
      if (!ok) patchSessionUi(uiKey, () => ({ draft: kept }));
    });
  };

  const working = stoppable
    ? workingStrip({
        stop: stopper,
        harness,
        verbs,
        elapsed: formatElapsed(elapsed),
        running: runningPhrase(runningCommands(model.turns.at(-1), session.backgroundTasks)),
      })
    : undefined;

  const scheduled = scheduledNotice(schedules, session.id, new Date(usage.now));
  const roster = subagentRoster(model.turns);
  const picker = useSubagentPicker(uiKey, roster, harness, useAway(hostKey));

  const fanned = fanOut({
    turn: latestFanOut(model.turns),
    inConstellation: lead || worker,
    available: constellations,
    dismissedTurn: ui.fanOutDismissed,
    planning: ui.draft.trimStart().startsWith("/constellation"),
  });

  const planConstellation = () => {
    patchSessionUi(uiKey, (u) => ({ draft: planDraft(u.draft) }));
    setPlanFocus((n) => n + 1);
  };

  const strip = (
    <>
      <NoticeStrip
        harness={harness}
        notices={notices({
          approvals: model.pendingApprovals,
          working: working !== undefined,
          stopping: working?.status !== undefined,
          todo: todoList(model.turns.at(-1)),
          outbox: ui.outbox,
          scheduled,
          contextShare: contextShare(session),
          contextDismissedAt,
          usage: usage.low,
          limited: session.state === "limited",
          resetsAt: session.limitResetsAt ?? null,
          subagents: roster.rows,
          fanOut: fanned?.subagents ?? null,
        })}
        working={working}
        onUnqueue={props.outbox.edit}
        onCancelSchedule={(id) => void deleteSchedule(hostKey, id)}
        onCompact={compact.can ? compact.compact : null}
        onDismissContext={setContextDismissedAt}
        onDismissUsage={usage.dismiss}
        now={usage.now}
        onSwitchModel={() => setPickerOpen(true)}
        onPlanConstellation={planConstellation}
        onDismissFanOut={() =>
          patchSessionUi(uiKey, () => ({ fanOutDismissed: fanned?.turnId ?? null }))
        }
      />
      {shared.view}
    </>
  );

  return (
    <DraftComposer
      hostKey={hostKey}
      className="px-panel pb-panel"
      harness={harness}
      typeToFocus
      focusKey={planFocus === 0 ? picker.focusKey : (picker.focusKey ?? 0) + planFocus}
      notice={picker.view}
      picker={
        <>
          <HarnessChip
            hostKey={hostKey}
            harness={harness}
            model={session.model}
            effort={session.effort}
            serviceTier={session.serviceTier}
            daybreak={session.daybreak}
            fastAvailable={fastAvailable}
            working={stoppable}
            celestial={sessionCelestial(session.celestial, lead)}
            modelNote={change.note}
            modelBlocked={change.blocked}
            onModel={change.onModel}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            {...(change.harnesses === undefined ? {} : { harnesses: change.harnesses })}
          />
          {change.dialog}
        </>
      }
      value={ui.draft}
      onChange={(text) => {
        patchSessionUi(uiKey, () => ({ draft: text }));
        recall.onDraft(text);
      }}
      onSubmit={submit}
      onQueue={canQueue(mode) ? queue : undefined}
      canSubmit={
        ui.recall !== null ||
        aside !== null ||
        canSubmit({ chrome, shell, command, mode, draft: ui.draft })
      }
      placeholder={chrome.composer?.placeholder ?? placeholderFor(mode)}
      suggestion={offeredReply(session.state, session.suggestedReply, lastTurn?.id ?? null)}
      working={working}
      strip={strip}
      status={
        <ComposerStatus
          hostKey={hostKey}
          harness={harness}
          session={session}
          roster={roster}
          onOpenSubagent={(id) =>
            openSubagent({ hostKey, workspaceId: session.workspaceId }, session.id, id)
          }
          onListSubagents={picker.open}
          turnNumber={lastTurn === null ? null : turnNumber(model.turns, lastTurn.id)}
          draft={recall.caption ?? draftCaption(ui.draft, ui.draftStatus)}
        />
      }
      onEscape={ComposerEscape.$match(escape, {
        Stop: () => stopper.stop,
        LeaveShell: () => shell.escape,
      })}
      shell={shell.cue}
      attachments={ui.attachments}
      uploads={uploads}
      copyTo={workspaceCopyTarget(session.cwd, shownCwd)?.shown ?? null}
      onFiles={hasCapability(host, "attachments.stage") ? upload : undefined}
      onRemoveAttachment={(a) =>
        patchSessionUi(uiKey, (u) => ({ attachments: u.attachments.filter((x) => x !== a) }))
      }
      commands={commands}
      mentions={mentions}
      history={history}
      pending={chrome.composer === undefined ? recall.take : undefined}
      down={chrome.composer === undefined ? picker.open : undefined}
    />
  );
};
