/**
 * The Lead preview (MC4-C1): progress strip and counts, IN PLAY (at most four), GROUPS (at most
 * three) and the pending question with Answer / Open lead / Tasks. It never draws the whole tree.
 */
import { shortcutLabel } from "../../../../../shared/chord.ts";
import { Celestial, harnessHue, sessionCelestial } from "@polaris/ui";
import { useMemo } from "react";
import { age, plural } from "../../../../shell/copy.ts";
import { useApp, useShellActions } from "../../../../shell/hooks.ts";
import { useNow } from "../../../../shell/useNow.ts";
import type { SessionTarget } from "../../../../routes/navigation.ts";
import { unfocusTask, useAllConstellations } from "../../../constellation/hooks.ts";
import { showLeadTab } from "../../../constellation/leadTab.ts";
import type { ConstellationView } from "../../../constellation/model/index.ts";
import { TaskGlyph } from "../../../constellation/ui/glyphs.tsx";
import { SeverityCount } from "../../../constellation/ui/loop.tsx";
import { StripBar } from "../../../constellation/ui/strip.tsx";
import { NO_SESSIONS } from "../../constellation/rail.ts";
import type { LeadItem } from "../../model/types.ts";
import { usePreviewPrimary } from "./keys.ts";
import { type GroupView, type InPlayView, type LeadPreview, leadPreview } from "./model.ts";
import { Action, Actions, Counts, Kicker, Meta, Well } from "./parts.tsx";

export const useLeadView = (hostKey: string, constellationId: string): ConstellationView | null =>
  useAllConstellations()[hostKey]?.find((v) => v.constellation.id === constellationId) ?? null;

export const useHostSessions = (hostKey: string) =>
  useApp((s) => s.hostModels[hostKey]?.sessions ?? NO_SESSIONS);

const Label = ({ children }: { readonly children: string }) => (
  <p className="text-text-subtle font-mono text-[11px] leading-[14px] tracking-[0.06em] uppercase">
    {children}
  </p>
);

const InPlayLine = ({ line }: { readonly line: InPlayView }) => (
  <li className="gap-gap flex h-5 items-center" data-testid="lead-preview-in-play">
    <TaskGlyph glyph={line.glyph} harness={line.harness} size={14} />
    <span
      title={line.taskId}
      className={
        line.needsYou
          ? "text-needs-you-text w-12 shrink-0 truncate font-mono text-[12px]"
          : "text-text-subtle w-12 shrink-0 truncate font-mono text-[12px]"
      }
    >
      {line.taskId}
    </span>
    <span className="text-body text-text-default min-w-0 flex-1 truncate">{line.title}</span>
    <span
      className={
        line.needsYou
          ? "text-needs-you-text shrink-0 font-mono text-[11px]"
          : "text-text-subtle shrink-0 font-mono text-[11px]"
      }
    >
      {line.word}
    </span>
  </li>
);

const GroupLineView = ({ line }: { readonly line: GroupView }) => (
  <li className="gap-gap flex h-5 items-center" data-testid="lead-preview-group">
    {line.kind === "group" ? (
      <>
        <StripBar parts={line.bar} width={56} />
        <span className="text-body text-text-default min-w-0 flex-1 truncate">
          {line.name} <span className="text-text-subtle">{line.total}</span>
        </span>
        <Counts counts={line.tally} />
      </>
    ) : (
      <>
        <span className="w-14 shrink-0" />
        <span className="text-body text-text-default min-w-0 flex-1 truncate">{line.text}</span>
        {line.severity === null ? null : (
          <SeverityCount severity={line.severity} count={line.openCount} />
        )}
      </>
    )}
  </li>
);

const Rest = ({ text }: { readonly text: string | null }) =>
  text === null ? null : (
    <p className="text-text-subtle pl-6 font-mono text-[11px] leading-[14px]">{text}</p>
  );

const Summary = ({ preview }: { readonly preview: LeadPreview }) => (
  <Well testId="lead-preview-summary">
    <div className="gap-gap flex items-center">
      <StripBar parts={preview.strip} width={100} />
      <Counts counts={preview.counts} />
    </div>
    {preview.inPlay.length === 0 ? null : (
      <div className="flex flex-col gap-1">
        <Label>In play</Label>
        <ul className="flex flex-col">
          {preview.inPlay.map((line) => (
            <InPlayLine key={line.taskId} line={line} />
          ))}
        </ul>
        <Rest text={preview.inPlayRest} />
      </div>
    )}
    {preview.groups.length === 0 ? null : (
      <div className="flex flex-col gap-1">
        <Label>Groups</Label>
        <ul className="flex flex-col">
          {preview.groups.map((line) => (
            <GroupLineView key={`${line.kind}:${line.id}`} line={line} />
          ))}
        </ul>
        <Rest text={preview.groupsRest} />
      </div>
    )}
  </Well>
);

export interface LeadPreviewProps {
  readonly item: LeadItem;
  readonly onClose: () => void;
  /** Tab's drill-in into this Lead, when the list offers it (P); else the Lead's Tasks tab. */
  readonly onDrillIn?: () => void;
}

/**
 * Answer opens the Lead's own chat, where its questions are pinned above the composer: never a
 * worker's transcript, whose composer steers rather than answers (DESIGN.md, Constellation).
 */
export const openLeadQuestions = (
  lead: SessionTarget,
  selectSession: (target: SessionTarget) => void
) => {
  unfocusTask({ hostKey: lead.hostKey, leadSessionId: lead.sessionId });
  selectSession(lead);
};

const useLeadActions = ({ item, onClose, onDrillIn }: LeadPreviewProps) => {
  const { selectSession } = useShellActions();

  return {
    answer: () => {
      onClose();
      openLeadQuestions({ hostKey: item.hostKey, sessionId: item.sessionId }, selectSession);
    },
    open: () => {
      onClose();
      selectSession({ hostKey: item.hostKey, sessionId: item.sessionId });
    },
    tasks: () => {
      if (onDrillIn !== undefined) {
        onDrillIn();

        return;
      }

      onClose();
      selectSession({ hostKey: item.hostKey, sessionId: item.sessionId });
      showLeadTab(item.hostKey, item.sessionId, "constellation");
    },
  };
};

const Head = ({ item, view }: { readonly item: LeadItem; readonly view: ConstellationView }) => {
  const lead = useApp((s) => s.hostModels[item.hostKey]?.sessions.get(item.sessionId)?.session);

  const workspace = useApp(
    (s) => s.hostModels[item.hostKey]?.workspaces.get(view.constellation.workspaceId)?.name
  );

  const now = useNow();

  const meta = [
    lead === undefined ? null : harnessHue(lead.harness).name,
    workspace ?? null,
    plural(item.total, "task"),
    plural(item.workers, "worker"),
    age(view.constellation.createdAt, now),
  ].filter((p): p is string => p !== null);

  return (
    <div className="flex flex-col gap-1">
      <Kicker>Constellation · lead</Kicker>
      <div className="gap-gap flex items-center">
        {lead === undefined ? null : (
          <Celestial
            body={sessionCelestial(lead.celestial, true)}
            harness={lead.harness}
            size={16}
          />
        )}
        <h3 className="text-label text-text-strong min-w-0 truncate">{item.title}</h3>
      </div>
      <Meta>{meta.join(" · ")}</Meta>
    </div>
  );
};

export const LeadPreviewPane = (props: LeadPreviewProps) => {
  const { item } = props;
  const view = useLeadView(item.hostKey, item.constellationId);
  const sessions = useHostSessions(item.hostKey);

  const preview = useMemo(
    () => (view === null ? null : leadPreview(view, sessions)),
    [view, sessions]
  );

  const actions = useLeadActions(props);
  const question = preview?.question ?? null;

  usePreviewPrimary(question === null ? null : actions.answer);

  if (view === null || preview === null) return null;

  return (
    <div className="p-panel gap-panel flex flex-col" data-testid="lead-preview">
      <div className="gap-gap flex flex-col">
        <Head item={item} view={view} />
        <Summary preview={preview} />
      </div>
      <div className="gap-gap flex flex-col">
        {question === null ? null : (
          <div className="flex flex-col gap-1.5" data-testid="lead-preview-question">
            <Kicker needsYou>{`${question.taskId} asks you`}</Kicker>
            <p className="text-body text-text-default [overflow-wrap:anywhere]">{question.text}</p>
          </div>
        )}
        <Actions>
          {question === null ? null : (
            <Action
              primary
              label={`Answer ${question.taskId}`}
              keys={shortcutLabel("CmdOrCtrl+Enter")}
              onClick={actions.answer}
              testId="lead-preview-answer"
            />
          )}
          <Action primary={question === null} label="Open lead" keys="↵" onClick={actions.open} />
          <Action label="Tasks" keys="tab" onClick={actions.tasks} />
        </Actions>
      </div>
    </div>
  );
};
