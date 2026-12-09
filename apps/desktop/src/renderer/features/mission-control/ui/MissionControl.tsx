/**
 * Mission Control (DESIGN.md, Mission Control; MC4 Split deck): the ⌘K card. The header with the
 * rocket, the prompt, the list on the left and the preview on the right when the card is wide
 * enough, and the key-hint footer. Fills the shell's Mission Control slot.
 */
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@polaris/ui";
import { type KeyboardEvent, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { MissionControlProps } from "../../../app/slots.tsx";
import { useApp, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { modKey } from "../../../../shared/chord.ts";
import { visibleViews } from "../../../../shared/views.ts";
import { useAllConstellations } from "../../constellation/hooks.ts";
import { useSettings } from "../../settings/index.ts";
import { frecencyScores } from "../model/frecency.ts";
import { INITIAL_FOCUS, nextFocus } from "../model/focus.ts";
import { workerSessionIds } from "../model/lead.ts";
import { rankQuery } from "../model/ranking.ts";
import { buildSections, stableMerge, stableMergeSections } from "../model/sections.ts";
import type { MissionItem, Section } from "../model/types.ts";
import { Footer, Header } from "./chrome.tsx";
import { MISSION_CONTROL_COPY } from "./copy.ts";
import { missionItems } from "./items.ts";
import { List } from "./list.tsx";
import { openItem } from "./open.ts";
import { Preview, runPreviewPrimary } from "./preview.tsx";
import { parsePrompt, Prompt, promptKeyDown } from "./prompt.tsx";
import { resultRows, type Row, sectionRows, stepFocus } from "./rows.ts";
import { statusParts } from "./status.ts";
import { noteRecent, useDocumentHidden, useVisits, useVisitTracker } from "./visits.ts";

const useItems = () => {
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);
  const constellations = useAllConstellations();
  const views = useSettings((s) => s.views);
  const { hostKey } = useSelection();

  return useMemo(() => {
    const workers = workerSessionIds(Object.values(constellations).flat());

    const items = missionItems({
      hosts,
      models,
      constellations,
      visibleViews: visibleViews(views),
      hostKey,
    });

    return { items, workers };
  }, [hosts, models, constellations, views, hostKey]);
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

const Card = ({ onClose }: { readonly onClose: () => void }) => {
  const [query, setQuery] = useState("");
  const [focus, dispatchFocus] = useReducer(nextFocus, INITIAL_FOCUS);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const actions = useShellActions();
  const hosts = useApp((s) => s.hosts);
  const { items, workers } = useItems();
  const visits = useVisits();
  const hostLabel = useHostLabel();
  const hidden = useDocumentHidden();
  const [now] = useState(() => Date.now());
  const parsed = parsePrompt(query);
  const typing = parsed.text !== "";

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

  const nextResults = useMemo(
    () => (typing ? rankQuery(items, parsed.text, workers) : []),
    [items, typing, parsed.text, workers]
  );

  const sections = useStable(
    nextSections,
    (shown, next) => stableMergeSections(shown, next, focus.focusedId),
    parsed.text
  );

  const results = useStable<ReadonlyArray<MissionItem>>(
    nextResults,
    (shown, next) => stableMerge(shown, next, focus.focusedId),
    parsed.text
  );

  const rows = typing ? resultRows(results) : sectionRows(sections);
  const ids = rows.map((row) => row.id).join("\u0001");

  useEffect(() => {
    dispatchFocus({ type: "items-changed", ids: ids === "" ? [] : ids.split("\u0001") });
  }, [ids]);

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

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      promptKeyDown(event, { query, focused: focused?.item ?? null, rows: rows.map((r) => r.item) })
    ) {
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const id = stepFocus(rows, focus.focusedId, event.key === "ArrowDown" ? 1 : -1);

      if (id !== null) dispatchFocus({ type: "key", id });
    } else if (event.key === "Enter" && focused !== null) {
      event.preventDefault();

      // ⌘↵ runs the preview's Answer or Approve when it shows one.
      if (modKey(event) && runPreviewPrimary()) return;
      open(focused, modKey(event));
    }
  };

  useEffect(() => {
    if (focused === null) return;
    document.getElementById(focused.domId)?.scrollIntoView({ block: "nearest" });
  }, [focused]);

  return (
    <div
      className="@container flex min-h-0 flex-col"
      data-mission-control
      data-paused={hidden ? "" : undefined}
    >
      <Header
        status={statusParts(items, hosts.filter((h) => h.status.state === "connected").length, now)}
      />
      <div className="border-hairline bg-surface-sunken flex min-h-0 flex-col border-y">
        <Prompt
          host={hostLabel}
          query={query}
          onQuery={setQuery}
          onKeyDown={onKeyDown}
          inputRef={inputRef}
          activeId={focused?.domId ?? null}
        />
        <div className="flex h-[428px] min-h-0">
          <div className="@[840px]:border-hairline flex min-w-0 flex-1 flex-col @[840px]:w-[440px] @[840px]:flex-none @[840px]:border-r">
            <List
              sections={typing ? null : sections}
              rows={rows}
              focusedId={focus.focusedId}
              query={parsed.text}
              now={now}
              onHover={(id) => dispatchFocus({ type: "hover", id })}
              onOpen={(row) => open(row, false)}
              onPointerMove={() => dispatchFocus({ type: "pointer-move" })}
              onScroll={() => dispatchFocus({ type: "scroll" })}
              empty={MISSION_CONTROL_COPY.empty}
            />
          </div>
          <div
            className="hidden min-w-0 flex-1 flex-col overflow-y-auto @[840px]:flex"
            data-testid="mission-control-preview"
          >
            <Preview
              item={focused?.item ?? null}
              worker={focused?.worker ?? null}
              onClose={onClose}
            />
          </div>
        </div>
      </div>
      <Footer />
    </div>
  );
};

/** The session in view, for the dwell timer: nothing while Mission Control is open. */
const useViewed = () => {
  const { hostKey, sessionId } = useSelection();

  return hostKey === null || sessionId === null ? null : { hostKey, sessionId };
};

/**
 * Rendered only while open: a closing dialog must not linger through its fade-out as Radix's
 * topmost layer, taking the next overlay's Escape (routes/keyboard.ts).
 */
export const MissionControl = ({ open, onOpenChange }: MissionControlProps) => {
  const hidden = useDocumentHidden();

  useVisitTracker(useViewed(), open || hidden);

  if (!open) return null;

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        placement="top"
        data-testid="mission-control"
        className="top-[84px] w-[1040px] max-w-[calc(100%-48px)] rounded-[14px]"
      >
        <DialogTitle className="sr-only">{MISSION_CONTROL_COPY.title}</DialogTitle>
        <DialogDescription className="sr-only">
          {MISSION_CONTROL_COPY.description}
        </DialogDescription>
        <Card onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
};
