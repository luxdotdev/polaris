/**
 * The shell's session slots, Constellation-aware: a Lead's Intent swaps to a focused worker
 * or handover and shows digest cards; its Output gains the Constellation and Logbook tabs; a worker's
 * Intent shows its brief and Claim. A Navigator's Output has the same tabs, read-only (ADR 0124).
 */
import type { SessionId } from "@polaris/protocol";
import { Button, Kbd } from "@polaris/ui";
import { useEffect, useMemo } from "react";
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
import {
  useFacts,
  useViewedConstellation,
  useWorkerAttempt,
  type WorkerAttempt,
} from "../hooks.ts";
import {
  allowedFor,
  type ConstellationRecord,
  type Digest,
  digestFold,
  digestShows,
  steeredDigest,
  type ViewerRole,
} from "../model/index.ts";
import { showLeadTab } from "../leadTab.ts";
import {
  draftKey,
  type LeadTab,
  leadKey,
  newDraft,
  patchLeadUi,
  useLeadUi,
  useViewConstellation,
} from "../state.ts";
import { DigestCard } from "./cards.tsx";
import { ConstellationTab } from "./ConstellationTab.tsx";
import { FocusOn, useLeadFocusView, useWorkerChrome } from "./focus.tsx";
import { FocusView, focusedTaskId } from "../model/focusView.ts";
import { LeadQuestions } from "./questions.tsx";
import { LogbookTab } from "./logbook/LogbookTab.tsx";
import { MessageLeadDialog } from "./MessageLead.tsx";
import { ViewerContext } from "./viewer.ts";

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
  const focus = useLeadFocusView(hostKey, record, ui.focus);

  // Only a digest Polaris started a Turn for takes that Turn's prompt; a steered one doesn't.
  const digests = new Map<string, Digest>(
    record.digests.flatMap((d) =>
      d.steered === true || !digestShows(record, d) ? [] : [[d.turnId, d]]
    )
  );

  const turns = useApp((s) => s.sessions[sessionKey(hostKey, sessionId)]?.turns) ?? NO_TURNS;

  // A Lead's Output holds its Constellation: open it unless the user chose otherwise.
  useEffect(() => {
    offerOutput(hostKey, sessionId);
  }, [hostKey, sessionId]);

  if (!FocusView.$is("Lead")(focus))
    return <FocusOn view={focus} leadHostKey={hostKey} record={record} leadTitle={leadTitle} />;

  const chrome: SessionChrome = {
    openTask: (taskId) =>
      patchLeadUi(leadKey(hostKey, sessionId), () => ({
        focus: { kind: "task", taskId, constellationId: record.constellation.id },
      })),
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

      return digest === null || !digestShows(record, digest) ? null : (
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

/** A Navigator's Intent is its own chat; its Output opens on the Constellation it navigates. */
const NavigatorIntent = ({ hostKey, sessionId }: SessionSlot) => {
  useEffect(() => {
    offerOutput(hostKey, sessionId);
  }, [hostKey, sessionId]);

  return <SessionIntent hostKey={hostKey} sessionId={sessionId} />;
};

/**
 * The viewer's "Message the lead" dialog (02-2), mounted with its Intent so a draft opens
 * whichever Output tab shows, or none; each viewer has its own draft.
 */
export const ConstellationMessage = ({ hostKey, sessionId }: SessionSlot) => {
  const viewed = useViewedConstellation(hostKey, sessionId);
  const key = draftKey(hostKey, sessionId);
  const { draft } = useLeadUi(key);

  if (viewed === null) return null;
  const { record, role } = viewed;

  return (
    <MessageLeadDialog
      hostKey={hostKey}
      constellationId={record.constellation.id}
      draft={draft}
      onClose={() => patchLeadUi(key, () => ({ draft: null }))}
      allowed={allowedFor(role, record.constellation.state).message}
    />
  );
};

/** The `SessionIntent` slot. */
export const ConstellationIntent = ({ hostKey, sessionId }: SessionSlot) => {
  const viewed = useViewedConstellation(hostKey, sessionId);
  const worker = useWorkerAttempt(hostKey, sessionId);

  const message = <ConstellationMessage hostKey={hostKey} sessionId={sessionId} />;

  if (viewed?.role === "lead")
    return (
      <>
        <LeadIntent hostKey={hostKey} sessionId={sessionId} record={viewed.record} />
        {message}
      </>
    );

  if (worker !== null)
    return <WorkerIntent hostKey={hostKey} sessionId={sessionId} worker={worker} />;

  if (viewed?.role === "navigator")
    return (
      <>
        <NavigatorIntent hostKey={hostKey} sessionId={sessionId} />
        {message}
      </>
    );

  return <SessionIntent hostKey={hostKey} sessionId={sessionId} />;
};

/** The Output's trailing action: the Lead's back to its composer, a Navigator's to the Lead. */
const MessageLeadAction = ({
  hostKey,
  sessionId,
  record,
  role,
}: {
  readonly hostKey: string;
  readonly sessionId: string;
  readonly record: ConstellationRecord;
  readonly role: ViewerRole;
}) => {
  const key = leadKey(hostKey, record.constellation.leadSessionId);
  const ui = useLeadUi(key);
  const commands = useCommands();

  if (role === "navigator")
    return allowedFor(role, record.constellation.state).message ? (
      <Button
        variant="secondary"
        onClick={() =>
          patchLeadUi(draftKey(hostKey, sessionId), () => ({
            draft: newDraft("Message the lead", "conversation"),
          }))
        }
        data-testid="navigator-message-lead"
      >
        Message lead
      </Button>
    ) : null;

  return focusedTaskId(ui.focus, record.constellation.id) !== null ? (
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
  ) : null;
};

/**
 * The `SessionOutput` slot: a Lead's Output has the Constellation and Logbook tabs first, and so
 * does its Navigator's, without the Lead's actions. A session that is both is the Lead.
 */
export const ConstellationOutput = ({ hostKey, sessionId }: SessionSlot) => {
  const viewed = useViewedConstellation(hostKey, sessionId);
  const record = viewed?.record ?? null;
  // Selection and focus live with the Lead's view, which a Navigator's shares.
  const ui = useLeadUi(leadKey(hostKey, record?.constellation.leadSessionId ?? sessionId));

  const viewer = useMemo(
    () => (viewed === null ? null : { role: viewed.role, sessionId }),
    [viewed, sessionId]
  );

  if (record === null || viewed === null)
    return <SessionOutput hostKey={hostKey} sessionId={sessionId} />;

  const logbookTask = ui.selected?.startsWith("task:") === true ? ui.selected.slice(5) : null;

  const pick = (tab: LeadTab) => showLeadTab(hostKey, sessionId, tab);

  const lead: OutputLead = {
    tabs: (on) => (
      <>
        <OutputTab
          id="constellation"
          on={on === "constellation"}
          onClick={() => pick("constellation")}
        >
          Constellation
        </OutputTab>
        <OutputTab id="logbook" on={on === "logbook"} onClick={() => pick("logbook")}>
          Logbook
          {logbookTask === null ? null : (
            <span className="text-micro text-text-faint font-mono">{logbookTask}</span>
          )}
        </OutputTab>
      </>
    ),
    pane: (tab) =>
      tab === "logbook" ? (
        <LogbookTab hostKey={hostKey} record={record} />
      ) : (
        <ConstellationTab hostKey={hostKey} record={record} />
      ),
    actions: (
      <MessageLeadAction
        hostKey={hostKey}
        sessionId={sessionId}
        record={record}
        role={viewed.role}
      />
    ),
  };

  return (
    <ViewerContext.Provider value={viewer}>
      <SessionOutput hostKey={hostKey} sessionId={sessionId} lead={lead} />
    </ViewerContext.Provider>
  );
};
