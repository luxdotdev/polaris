/**
 * The diff: one Pierre `CodeView` over every file of the Review, in imperative mode (items
 * appended batch by batch as they parse, updated in place, replaced only when files move),
 * highlighted in the worker pool with our theme, flagged lines marked by `marksCss`.
 */
import type {
  CodeViewItem,
  File,
  FileDiff,
  FileDiffContentsLoader,
  PostRenderPhase,
  SelectedLineRange,
} from "@pierre/diffs";
import { CodeView, type CodeViewHandle } from "@pierre/diffs/react";
import { Button, EmptyState, PixelForkIcon, reducedMotion } from "@polaris/ui";
import { memo, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { ReviewAnnotation } from "../surface.ts";
import { reveals, useReveal } from "../model/reveal.ts";
import type { FindingInfo } from "../model/findings.ts";
import { hunkLabel } from "../model/marks.ts";
import {
  DIFF_CLASS,
  DIFF_HIGHLIGHTER,
  MAX_LINE_LENGTH,
  THEMES,
  useOverflow,
} from "../../diffs/index.ts";
import { draws } from "./drawCheck.ts";
import { FileHeader } from "./FileHeader.tsx";
import { FindingRow } from "./FindingRow.tsx";

/** What an annotation row under a line holds. */
export type RowMeta =
  | { readonly kind: "finding"; readonly finding: FindingInfo }
  | { readonly kind: "slot"; readonly annotation: ReviewAnnotation };

export type DiffItem = CodeViewItem<RowMeta>;

/** An item and what its rendering depends on (a change bumps its version). */
export interface PaneItem {
  readonly item: DiffItem;
  readonly signature: string;
  /** Its file's path, for revealing a line. */
  readonly path: string;
}

/** Hunks per file whose band carries its header; later ones show only the line count. */
const LABELLED_HUNKS = 64;

/** Pierre draws a band's text from its gutter-side separator; the code-side one has no width. */
const HUNK_CSS = Array.from(
  { length: LABELLED_HUNKS },
  (_, i) =>
    `[data-separator][data-expand-index="${i}"]:not([data-separator-last]) [data-separator-content]::before { content: var(--review-hunk-${i}, none); margin-right: 12px; }`
).join("\n");

/** The page shows between files; each file's code sits in a card under its header (Paper R1). */
const BASE_CSS = `[data-diffs-header][data-sticky] { background-color: var(--color-bg); }
[data-diff] { border: 1px solid var(--color-hairline); border-top: 0; border-radius: 0 0 10px 10px; overflow: clip; }
[data-gutter] { padding-left: 14px; }
[data-separator-content] { font-family: var(--font-mono); font-size: 11px; color: var(--color-text-subtle); }
${HUNK_CSS}`;

export interface DiffPaneProps {
  readonly items: ReadonlyArray<PaneItem>;
  readonly marksCss: string;
  readonly themeType: "light" | "dark";
  readonly loadDiffFiles: FileDiffContentsLoader;
  readonly onSelect: (id: string, range: SelectedLineRange | null) => void;
  /** Item keys by item id, set on each file's host element for `marksCss`. */
  readonly itemKeys: ReadonlyMap<string, string>;
  /** The Review's key, for a finding's menu. */
  readonly subjectKey: string;
  /** On screen: false while a Schema Diff or Route timings stands in for it. */
  readonly active: boolean;
}

type Handle = CodeViewHandle<RowMeta, undefined>;

/** The item a CodeView callback is about (its last argument). */
interface ItemContext {
  readonly item: {
    readonly id: string;
    readonly fileDiff?: { readonly hunks: ReadonlyArray<{ readonly hunkSpecs?: string }> };
  };
}

/**
 * Labels each hunk's band with its header (`@@ -36,7 +36,8 @@ fn`, Paper R1). Pierre's
 * expandable separators know their hunk (`data-expand-index`) but rebuild their nodes, so
 * the labels live on the host as `--review-hunk-N`, which `HUNK_CSS` reads.
 */
const labelHunks = (element: HTMLElement, context: ItemContext) => {
  const hunks = context.item.fileDiff?.hunks ?? [];

  for (const [index, hunk] of hunks.slice(0, LABELLED_HUNKS).entries()) {
    const label = hunkLabel(hunk.hunkSpecs);
    const value = label === null ? "" : JSON.stringify(label);

    if (element.style.getPropertyValue(`--review-hunk-${index}`) !== value)
      element.style.setProperty(`--review-hunk-${index}`, value);
  }
};

interface Synced {
  order: Array<string>;
  signatures: Map<string, string>;
  versions: Map<string, number>;
}

const withVersion = (synced: Synced, pane: PaneItem): DiffItem => {
  const version = (synced.versions.get(pane.item.id) ?? 0) + 1;

  synced.versions.set(pane.item.id, version);
  synced.signatures.set(pane.item.id, pane.signature);

  return { ...pane.item, version };
};

/** Replaces Pierre's items with `items`; without an instance it holds nothing, and neither does `synced`. */
const replace = (handle: Handle, synced: Synced, items: ReadonlyArray<PaneItem>) => {
  const instance = handle.getInstance();

  if (instance === undefined) return;
  synced.order = items.map((p) => p.item.id);
  instance.setItems(items.map((p) => withVersion(synced, p)));
};

/** How long Pierre gets to draw synced files before the pane checks it did. */
export const DRAW_CHECK_MS = 1500;

/** Brings Pierre's items to `items`: appends when they only grew, else replaces them. */
const sync = (handle: Handle, synced: Synced, items: ReadonlyArray<PaneItem>) => {
  const grew = synced.order.every((id, i) => items[i]?.item.id === id);

  if (!grew) return replace(handle, synced, items);

  for (const pane of items.slice(0, synced.order.length)) {
    if (synced.signatures.get(pane.item.id) !== pane.signature) {
      handle.updateItem(withVersion(synced, pane));
    }
  }

  const added = items.slice(synced.order.length);

  if (added.length > 0) {
    synced.order = items.map((p) => p.item.id);
    handle.addItems(added.map((p) => withVersion(synced, p)));
  }
};

/** Memoised on its metadata, which only changes when the file's annotations do. */
const Annotation = memo(
  ({ meta, subjectKey }: { readonly meta: RowMeta; readonly subjectKey: string }) =>
    meta.kind === "finding" ? (
      <FindingRow finding={meta.finding} subjectKey={subjectKey} />
    ) : (
      meta.annotation.render()
    )
);

export const DiffPane = ({
  items,
  marksCss,
  themeType,
  loadDiffFiles,
  onSelect,
  itemKeys,
  subjectKey,
  active,
}: DiffPaneProps) => {
  const handle = useRef<Handle>(null);
  const synced = useRef<Synced>({ order: [], signatures: new Map(), versions: new Map() });
  const keys = useRef(itemKeys);
  const revealing = useReveal(subjectKey);
  const reveal = revealing.matches("idle") ? null : revealing.context.request;
  const overflow = useOverflow();

  useEffect(() => {
    keys.current = itemKeys;
  }, [itemKeys]);

  const draw = useSyncExternalStore(draws.subscribe, () => draws.get(subjectKey));
  const { attempt, round } = draw.context;
  const checking = draw.matches("checking");
  const latest = useRef(items);

  useEffect(() => {
    latest.current = items;

    if (handle.current !== null) sync(handle.current, synced.current, items);
  }, [items, attempt]);

  useEffect(() => {
    draws.send(subjectKey, { type: "sync", count: items.length, active });
  }, [subjectKey, items.length, active]);

  useEffect(() => () => draws.forget(subjectKey), [subjectKey]);

  // One timer per check, never restarted by a new batch: a draw reported before it settles it.
  useEffect(() => {
    if (!checking) return undefined;

    const timer = setTimeout(() => {
      const instance = handle.current?.getInstance();
      const drawn = (instance?.getRenderedItems().length ?? 0) > 0;
      const deadline = { round, attempt, drawn, instance: instance !== undefined };
      const { emitted } = draws.step(subjectKey, { type: "deadline", ...deadline });

      if (emitted.length === 0 || handle.current === null) return;
      console.warn("polaris: the diff drew none of its files; sending them again", {
        files: latest.current.length,
      });
      replace(handle.current, synced.current, latest.current);
    }, DRAW_CHECK_MS);

    return () => clearTimeout(timer);
  }, [checking, round, attempt, subjectKey]);

  useEffect(() => {
    if (reveal === null || handle.current === null) return;

    // The model opens the file first; scroll once it's there (and expanded, for a line).
    const target = items.find(
      (p) => p.path === reveal.path && (reveal.line === 0 || p.item.collapsed !== true)
    );

    if (target === undefined) return;

    reveals.send(subjectKey, { type: "scrolled", nonce: reveal.nonce });
    const behavior = reducedMotion() ? "instant" : "smooth-auto";

    handle.current.scrollTo(
      reveal.line === 0
        ? { type: "item", id: target.item.id, behavior }
        : {
            type: "line",
            id: target.item.id,
            lineNumber: reveal.line,
            side: reveal.side === "old" ? "deletions" : "additions",
            align: "center",
            behavior,
          }
    );
  }, [reveal, items, subjectKey]);

  const options = useMemo(
    () => ({
      theme: THEMES,
      themeType,
      preferredHighlighter: DIFF_HIGHLIGHTER,
      diffStyle: "unified" as const,
      diffIndicators: "classic" as const,
      lineDiffType: "word-alt" as const,
      maxLineDiffLength: MAX_LINE_LENGTH,
      tokenizeMaxLineLength: MAX_LINE_LENGTH,
      overflow,
      stickyHeaders: true,
      hunkSeparators: "line-info" as const,
      enableLineSelection: true,
      enableGutterUtility: true,
      lineHoverHighlight: "both" as const,
      unsafeCSS: `${BASE_CSS}\n${marksCss}`,
      loadDiffFiles,
      itemMetrics: { diffHeaderHeight: 40 },
      layout: { paddingTop: 16, paddingBottom: 24, gap: 12 },
      onPostRender: (
        element: HTMLElement,
        _instance: FileDiff<RowMeta, undefined> | File<RowMeta, undefined>,
        _phase: PostRenderPhase,
        context: ItemContext
      ) => {
        labelHunks(element, context);
        draws.send(subjectKey, { type: "rendered" });

        const key = keys.current.get(context.item.id);

        if (key !== undefined && element.dataset.reviewItem !== key)
          element.dataset.reviewItem = key;
      },
      onLineSelectionEnd: (range: SelectedLineRange | null, context: ItemContext) =>
        onSelect(context.item.id, range),
      onGutterUtilityClick: (range: SelectedLineRange, context: ItemContext) =>
        onSelect(context.item.id, range),
    }),
    [themeType, overflow, marksCss, loadDiffFiles, onSelect, subjectKey]
  );

  // The message lies over the CodeView, which stays mounted: a late draw still clears it.
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <CodeView<RowMeta, undefined>
        key={attempt}
        ref={handle}
        initialItems={[]}
        options={options}
        className={`${DIFF_CLASS} px-panel min-h-0 flex-1 overflow-auto`}
        renderCustomHeader={(item) => <FileHeader id={item.id} />}
        renderAnnotation={(...[annotation]) => (
          <Annotation meta={annotation.metadata} subjectKey={subjectKey} />
        )}
      />
      {draw.matches("undrawn") && (
        <div
          className="bg-panel absolute inset-0 flex items-center justify-center"
          data-testid="review-undrawn"
        >
          <EmptyState
            icon={<PixelForkIcon size={24} />}
            title="The diff didn’t draw"
            fact={`${items.length} ${items.length === 1 ? "file" : "files"} ready, but none showed`}
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  // A fresh CodeView mounts: every file is sent to it again.
                  synced.current = { order: [], signatures: new Map(), versions: new Map() };
                  draws.send(subjectKey, { type: "retry" });
                }}
              >
                Try again
              </Button>
            }
          />
        </div>
      )}
    </div>
  );
};
