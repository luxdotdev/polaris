/**
 * Mission Control (DESIGN.md, Mission Control; MC4 Split deck): the ⌘K card. The header with the
 * rocket, the prompt, the list on the left and the preview on the right when the card is wide
 * enough, and the key-hint footer. Fills the shell's Mission Control slot.
 */
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@polaris/ui";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useStore } from "zustand";
import type { MissionControlProps } from "../../../app/slots.tsx";
import { useApp, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { visibleViews } from "../../../../shared/views.ts";
import { useAllConstellations } from "../../constellation/hooks.ts";
import { schedulesStore, useScheduleWatch } from "../../schedule/index.ts";
import { useSettings } from "../../settings/index.ts";
import { frecencyScores } from "../model/frecency.ts";
import { INITIAL_FOCUS, nextFocus } from "../model/focus.ts";
import { workerSessionIds } from "../model/lead.ts";
import { rankQuery } from "../model/ranking.ts";
import { buildSections } from "../model/sections.ts";
import type { MissionItem, Section } from "../model/types.ts";
import { Footer, Header } from "./chrome.tsx";
import { MISSION_CONTROL_COPY } from "./copy.ts";
import { missionItems } from "./items.ts";
import { List } from "./list.tsx";
import { openItem } from "./open.ts";
import { Preview, runPreviewPrimary, usePreviewShown } from "./preview.tsx";
import {
  DrillFooter,
  DrillGone,
  DrillList,
  escapeGoesBack,
  drillDomId,
  INITIAL_PROMPT,
  KeysList,
  nextPrompt,
  numberOf,
  Prompt,
  scopedResults,
  scopeEmpty,
  useControl,
  useModHeld,
} from "./prompt/index.ts";
import {
  mergeShownResults,
  mergeShownSections,
  resultRows,
  type Row,
  sectionRows,
} from "./rows.ts";
import { statusParts } from "./status.ts";
import {
  noteRecent,
  useDocumentHidden,
  useVisits,
  useVisitTracker,
  viewedSession,
} from "./visits.ts";

const useItems = () => {
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);
  const constellations = useAllConstellations();
  const views = useSettings((s) => s.views);
  const { hostKey } = useSelection();
  const schedules = useStore(schedulesStore, (s) => s.byHost);

  useScheduleWatch(useMemo(() => hosts.map((h) => h.key), [hosts]));

  return useMemo(() => {
    const workers = workerSessionIds(Object.values(constellations).flat());

    const items = missionItems({
      hosts,
      models,
      constellations,
      visibleViews: visibleViews(views),
      hostKey,
      schedules,
    });

    return { items, workers };
  }, [hosts, models, constellations, views, hostKey, schedules]);
};

/** What is shown keeps its place as late results arrive (DESIGN.md, Stable rows). */
const useStable = <A,>(next: A, merge: (shown: A, next: A) => A, query: string): A => {
  const [shown, setShown] = useState({ value: next, query, source: next });

  if (shown.source === next && shown.query === query) return shown.value;
  const value = shown.query === query ? merge(shown.value, next) : next;

  setShown({ value, query, source: next });

  return value;
};

const useHostLabel = () => {
  const hosts = useApp((s) => s.hosts);
  const { hostKey } = useSelection();

  return (hosts.find((h) => h.key === hostKey) ?? hosts[0])?.label ?? "polaris";
};

/** Esc goes back out of a chip or a drill-in before it closes the card; true when it did. */
type OnEscape = (composing: boolean) => boolean;

interface CardProps {
  readonly onClose: () => void;
  readonly onEscape: (handler: OnEscape) => void;
}

const Card = ({ onClose, onEscape }: CardProps) => {
  const [prompt, dispatchPrompt] = useReducer(nextPrompt, INITIAL_PROMPT);
  const [focus, dispatchFocus] = useReducer(nextFocus, INITIAL_FOCUS);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const actions = useShellActions();
  const hosts = useApp((s) => s.hosts);
  const { items, workers } = useItems();
  const visits = useVisits();
  const hostLabel = useHostLabel();
  const hidden = useDocumentHidden();
  const numbered = useModHeld();
  const [now] = useState(() => Date.now());
  const { scope } = prompt;
  const text = prompt.text.trim();
  const typing = scope !== null || text !== "";

  const nextSections = useMemo<ReadonlyArray<Section>>(
    () =>
      buildSections({
        items,
        recent: visits.recent,
        frecency: frecencyScores(visits.log, now),
        now,
        workers,
      }),
    [items, visits, now, workers]
  );

  const nextResults = useMemo(() => {
    if (scope !== null) return scopedResults(items, scope, text);

    return text === "" ? [] : rankQuery(items, text, workers);
  }, [items, scope, text, workers]);

  const key = `${scope ?? ""}\u0001${text}`;

  const sections = useStable(
    nextSections,
    (shown, next) => mergeShownSections(shown, next, focus.focusedId),
    key
  );

  const results = useStable<ReadonlyArray<MissionItem>>(
    nextResults,
    (shown, next) => mergeShownResults(shown, next, focus.focusedId),
    key
  );

  const rows = typing ? resultRows(results) : sectionRows(sections);
  const focused = rows.find((row) => row.id === focus.focusedId) ?? null;

  const open = (row: Row, review: boolean) => {
    onClose();
    noteRecent(row.item.id, Date.now());

    if (row.worker !== undefined && row.item.kind === "lead") {
      actions.selectSession({ hostKey: row.item.hostKey, sessionId: row.worker.sessionId });

      return;
    }

    openItem(row.item, review, { actions, hosts });
  };

  const control = useControl({
    prompt,
    dispatchPrompt,
    rows,
    focusedId: focus.focusedId,
    dispatchFocus,
    open,
    close: onClose,
    primary: runPreviewPrimary,
  });

  const { drill } = control;

  usePreviewShown(previewRef);

  useEffect(() => {
    onEscape((composing) => {
      if (composing) return true;

      if (!escapeGoesBack(prompt, composing)) return false;
      control.onBack();

      return true;
    });
  });

  const activeDomId =
    drill === null
      ? (focused?.domId ?? null)
      : focus.focusedId === null
        ? null
        : drillDomId(focus.focusedId);

  useEffect(() => {
    if (activeDomId === null) return;
    document.getElementById(activeDomId)?.scrollIntoView({ block: "nearest" });
  }, [activeDomId]);

  const listProps = {
    focusedId: focus.focusedId,
    onHover: (id: string) => dispatchFocus({ type: "hover", id }),
    onPointerMove: () => dispatchFocus({ type: "pointer-move" }),
    onScroll: () => dispatchFocus({ type: "scroll" }),
  };

  const list = () => {
    if (control.gone) return <DrillGone />;

    if (drill !== null)
      return (
        <DrillList
          drill={drill}
          numbered={numbered}
          handlers={control.handlers}
          onPick={control.pick}
          {...listProps}
        />
      );

    if (scope === "keys") return <KeysList />;

    return (
      <List
        sections={typing ? null : sections}
        rows={rows}
        query={text}
        now={now}
        numberOf={numbered ? (id) => numberOf(control.focusIds, id) : () => null}
        onOpen={open}
        empty={
          scope === "host" || scope === "workspace"
            ? scopeEmpty(scope, text)
            : MISSION_CONTROL_COPY.empty
        }
        {...listProps}
      />
    );
  };

  return (
    <div
      className="@container flex min-h-0 flex-1 flex-col"
      data-mission-control
      data-paused={hidden ? "" : undefined}
    >
      <Header
        status={statusParts(items, hosts.filter((h) => h.status.state === "connected").length, now)}
      />
      <div className="border-hairline bg-surface-sunken flex min-h-0 flex-col border-y">
        <Prompt
          host={hostLabel}
          state={prompt}
          onInput={(value) => dispatchPrompt({ type: "input", value })}
          onKeyDown={control.onKeyDown}
          inputRef={inputRef}
          activeId={activeDomId}
        />
        <div className="flex h-[428px] min-h-[120px] shrink">
          <div className="@[840px]:border-hairline flex min-w-0 flex-1 flex-col @[840px]:w-[440px] @[840px]:flex-none @[840px]:border-r">
            {list()}
          </div>
          <div
            ref={previewRef}
            className="hidden min-w-0 flex-1 flex-col overflow-y-auto @[840px]:flex"
            data-testid="mission-control-preview"
          >
            <Preview
              item={focused?.item ?? null}
              worker={focused?.worker ?? null}
              task={control.focusedTask}
              onDrillIn={() => {
                if (focused !== null) control.drillInto(focused);
              }}
              onClose={onClose}
            />
          </div>
        </div>
      </div>
      {drill === null ? <Footer /> : <DrillFooter />}
    </div>
  );
};

/** The session on screen, for the dwell timer: none in Edit, Review, Settings or New session. */
const useViewed = () => viewedSession(useSelection());

/**
 * Rendered only while open: a closing dialog must not linger through its fade-out as Radix's
 * topmost layer, taking the next overlay's Escape (routes/keyboard.ts).
 */
export const MissionControl = ({ open, onOpenChange }: MissionControlProps) => {
  const hidden = useDocumentHidden();
  const escape = useRef<OnEscape | null>(null);

  const onEscape = useCallback((handler: OnEscape) => {
    escape.current = handler;
  }, []);

  useVisitTracker(useViewed(), open || hidden);

  if (!open) return null;

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        placement="top"
        data-testid="mission-control"
        // The card never runs past the window: the list body gives up height first.
        className="top-[84px] max-h-[calc(100dvh-108px)] w-[1040px] max-w-[calc(100%-48px)] rounded-[14px]"
        onEscapeKeyDown={(event) => {
          if (escape.current?.(event.isComposing) === true) event.preventDefault();
        }}
      >
        <DialogTitle className="sr-only">{MISSION_CONTROL_COPY.title}</DialogTitle>
        <DialogDescription className="sr-only">
          {MISSION_CONTROL_COPY.description}
        </DialogDescription>
        <Card onClose={() => onOpenChange(false)} onEscape={onEscape} />
      </DialogContent>
    </Dialog>
  );
};
