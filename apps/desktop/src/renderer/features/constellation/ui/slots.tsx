/**
 * The shell's session slots, Constellation-aware: a Lead's Intent swaps to a focused worker
 * or handover and shows digest cards; its Output gains the Constellation and Logbook tabs; a worker's
 * Intent shows its brief and Claim.
 */
import type { SessionId } from "@polaris/protocol";
import { Button, Kbd } from "@polaris/ui";
import { useEffect } from "react";
import { useApp, useCommands } from "../../../shell/hooks.ts";
import type { TurnView } from "../../../store/sessionModel.ts";
import { sessionKey } from "../../../store/store.ts";
import {
  offerOutput,
  type OutputLead,
  OutputTab,
  type SessionChrome,
  SessionChromeContext,
  SessionIntent,
  SessionOutput,
} from "../../session/index.ts";
import { useFacts, useLeadConstellation, useWorkerAttempt, type WorkerAttempt } from "../hooks.ts";
import {
  type ConstellationRecord,
  type Digest,
  digestFold,
  steeredDigest,
} from "../model/index.ts";
import { showLeadTab } from "../leadTab.ts";
import { type LeadTab, leadKey, patchLeadUi, useLeadUi, useViewConstellation } from "../state.ts";
import { DigestCard } from "./cards.tsx";
import { ConstellationTab } from "./ConstellationTab.tsx";
import { HandoverFocus, useWorkerChrome, WorkerFocus } from "./focus.tsx";
import { LeadQuestions } from "./questions.tsx";
import { LogbookTab } from "./logbook/LogbookTab.tsx";

export interface SessionSlot {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}

const NO_TURNS: ReadonlyArray<TurnView> = [];

const useTitle = (hostKey: string, sessionId: string) =>
  useApp((s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session.title ?? "the lead");

const LeadIntent = ({
  hostKey,
  sessionId,
  record,
}: SessionSlot & { readonly record: ConstellationRecord }) => {
  const ui = useLeadUi(leadKey(hostKey, sessionId));
  const leadTitle = useTitle(hostKey, sessionId);

  useViewConstellation(leadKey(hostKey, sessionId), record.constellation.id);
  const facts = useFacts(record);

  // Only a digest Polaris started a Turn for takes that Turn's prompt; a steered one doesn't.
  const digests = new Map<string, Digest>(
    record.digests.flatMap((d) => (d.steered === true ? [] : [[d.turnId, d]]))
  );

  const turns = useApp((s) => s.sessions[sessionKey(hostKey, sessionId)]?.turns) ?? NO_TURNS;

  // A Lead's Output holds its Constellation: open it unless the user chose otherwise.
  useEffect(() => {
    offerOutput(hostKey, sessionId);
  }, [hostKey, sessionId]);

  if (ui.focus?.kind === "task")
    return (
      <WorkerFocus
        leadHostKey={hostKey}
        record={record}
        taskId={ui.focus.taskId}
        leadTitle={leadTitle}
      />
    );

  if (ui.focus?.kind === "handover")
    return (
      <HandoverFocus
        leadHostKey={hostKey}
        record={record}
        revision={ui.focus.revision}
        leadTitle={leadTitle}
      />
    );

  const chrome: SessionChrome = {
    openTask: (taskId) =>
      patchLeadUi(leadKey(hostKey, sessionId), () => ({ focus: { kind: "task", taskId } })),
    promptCard: ({ turnId, folded, canFold, onToggle }) => {
      const digest = digests.get(turnId);
      const view = turns.find((t) => t.turn.id === turnId);

      return digest === undefined ? null : (
        <DigestCard
          record={record}
          digest={digest}
          facts={facts}
          folded={folded}
          onToggle={canFold ? onToggle : null}
          fold={view === undefined ? null : digestFold(turns, view)}
        />
      );
    },
    // A steered digest is part of the Turn it landed in: that Turn folds it, the card doesn't.
    steerCard: ({ turnId, itemId }) => {
      const view = turns.find((t) => t.turn.id === turnId);
      const digest = view === undefined ? null : steeredDigest(record.digests, view, itemId);

      return digest === null ? null : (
        <DigestCard
          record={record}
          digest={digest}
          facts={facts}
          folded={false}
          onToggle={null}
          fold={null}
        />
      );
    },
    dock: <LeadQuestions hostKey={hostKey} record={record} />,
  };

  return (
    <SessionChromeContext.Provider value={chrome}>
      <SessionIntent hostKey={hostKey} sessionId={sessionId} />
    </SessionChromeContext.Provider>
  );
};

const WorkerIntent = ({
  hostKey,
  sessionId,
  worker,
}: SessionSlot & { readonly worker: WorkerAttempt }) => {
  const leadTitle = useTitle(worker.leadHostKey, worker.view.constellation.leadSessionId);

  const chrome = useWorkerChrome({
    leadHostKey: worker.leadHostKey,
    record: worker.view,
    task: worker.task,
    attempt: worker.attempt,
    leadTitle,
  });

  return (
    <SessionChromeContext.Provider value={chrome}>
      <SessionIntent hostKey={hostKey} sessionId={sessionId} />
    </SessionChromeContext.Provider>
  );
};

/** The `SessionIntent` slot. */
export const ConstellationIntent = ({ hostKey, sessionId }: SessionSlot) => {
  const lead = useLeadConstellation(hostKey, sessionId);
  const worker = useWorkerAttempt(hostKey, sessionId);

  if (lead !== null) return <LeadIntent hostKey={hostKey} sessionId={sessionId} record={lead} />;

  if (worker !== null)
    return <WorkerIntent hostKey={hostKey} sessionId={sessionId} worker={worker} />;

  return <SessionIntent hostKey={hostKey} sessionId={sessionId} />;
};

/** The `SessionOutput` slot: a Lead's Output has the Constellation and Logbook tabs first. */
export const ConstellationOutput = ({ hostKey, sessionId }: SessionSlot) => {
  const record = useLeadConstellation(hostKey, sessionId);
  const key = leadKey(hostKey, sessionId);
  const ui = useLeadUi(key);
  const commands = useCommands();

  if (record === null) return <SessionOutput hostKey={hostKey} sessionId={sessionId} />;

  const logbookTask = ui.selected?.startsWith("task:") === true ? ui.selected.slice(5) : null;

  const pick = (tab: LeadTab) => showLeadTab(hostKey, sessionId, tab);

  const lead: OutputLead = {
    tabs: (front) => (
      <>
        <OutputTab
          id="constellation"
          on={front && ui.tab === "constellation"}
          onClick={() => pick("constellation")}
        >
          Constellation
        </OutputTab>
        <OutputTab id="logbook" on={front && ui.tab === "logbook"} onClick={() => pick("logbook")}>
          Logbook
          {logbookTask === null ? null : (
            <span className="text-micro text-text-faint font-mono">{logbookTask}</span>
          )}
        </OutputTab>
      </>
    ),
    pane: leadPane(ui.tab, hostKey, record),
    actions:
      ui.focus?.kind === "task" ? (
        <Button
          variant="secondary"
          onClick={() => {
            patchLeadUi(key, () => ({ focus: null, review: null }));
            commands.run("session.focusComposer");
          }}
        >
          Message lead
          <Kbd variant="plain">M</Kbd>
        </Button>
      ) : null,
    onChanges: () => patchLeadUi(key, () => ({ tab: "changes" })),
  };

  return <SessionOutput hostKey={hostKey} sessionId={sessionId} lead={lead} />;
};

const leadPane = (tab: LeadTab, hostKey: string, record: ConstellationRecord) => {
  if (tab === "logbook") return <LogbookTab hostKey={hostKey} record={record} />;

  if (tab === "constellation") return <ConstellationTab hostKey={hostKey} record={record} />;

  return null;
};
