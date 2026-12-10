/**
 * The Command Completion popup (ADR 0143): a menu surface (DESIGN.md, Menus) hung from
 * the typed word's cell. The terminal keeps focus; a click asks the shell to insert, hover only
 * highlights.
 */
import type { Suggestion, SuggestionKind } from "@polaris/command-completion";
import { cn } from "@polaris/ui";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { completionOf, geometryOf, useCompletionView, type PopupView } from "./index.ts";

/** Rows shown before the list scrolls. */
const VISIBLE_ROWS = 8;

/** Space kept between the popup and the surface's edges. */
const EDGE = 4;

export const KIND_LABEL: Readonly<Record<SuggestionKind, string>> = {
  subcommand: "command",
  option: "option",
  arg: "argument",
  file: "file",
  folder: "folder",
  special: "value",
  shortcut: "shortcut",
};

const KEYS_HINT: Readonly<Record<PopupView["keys"], string>> = {
  tabOrEnter: "Tab or Enter inserts it, Escape closes.",
  tab: "Tab inserts it, Enter runs the command, Escape closes.",
  none: "Tab and Enter go to the shell, a click does nothing, Escape closes.",
};

/**
 * What a screen reader hears while focus stays in the terminal: the selected
 * suggestion, its kind and place, and the keys that insert it.
 */
export const announcement = (view: PopupView) => {
  const item = view.items[view.selected];

  if (!view.open || item === undefined) return "";

  return `${item.displayName}, ${KIND_LABEL[item.kind]}, ${view.selected + 1} of ${view.items.length}. ${KEYS_HINT[view.keys]}`;
};

const Row = ({
  item,
  selected,
  onPick,
  onHover,
}: {
  readonly item: Suggestion;
  readonly selected: boolean;
  readonly onPick: () => void;
  readonly onHover: () => void;
}) => (
  <div
    role="option"
    tabIndex={-1}
    aria-selected={selected}
    data-selected={selected ? "" : undefined}
    onMouseDown={(event) => {
      // The terminal keeps focus, so typing goes on reaching the shell.
      event.preventDefault();
      onPick();
    }}
    onMouseMove={onHover}
    className={cn(
      "min-h-tree-row rounded-control px-row-x flex cursor-default items-center gap-3",
      selected ? "bg-fill-selected text-text-strong" : "text-text-default"
    )}
  >
    <span
      className={cn(
        "shrink-0 truncate font-mono text-[12px] leading-4",
        item.deprecated === true && "line-through opacity-(--opacity-dimmed)"
      )}
    >
      {item.displayName}
    </span>
    <span className="text-caption text-text-subtle min-w-0 flex-1 truncate">
      {item.description ?? ""}
    </span>
    <span className="text-micro text-text-faint shrink-0">{KIND_LABEL[item.kind]}</span>
  </div>
);

interface Placement {
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly maxHeight: number;
}

const px = (value: number | undefined) => (value === undefined ? "" : `${value}px`);

/** Below the word when it fits, else above; never outside the surface. */
const placement = (
  box: DOMRect,
  geometry: NonNullable<ReturnType<typeof geometryOf>>,
  anchor: { readonly col: number; readonly row: number },
  height: number
): Placement => {
  const left = geometry.left + anchor.col * geometry.cellWidth;
  const top = geometry.top + (anchor.row + 1) * geometry.cellHeight;
  const above = geometry.top + anchor.row * geometry.cellHeight;
  const roomBelow = box.height - top - EDGE;
  const roomAbove = above - EDGE;
  const below = height <= roomBelow || roomBelow >= roomAbove;

  return {
    left: Math.max(EDGE, Math.min(left, box.width - EDGE - 240)),
    ...(below
      ? { top, maxHeight: roomBelow }
      : { bottom: box.height - above, maxHeight: roomAbove }),
  };
};

export const CompletionPopup = ({
  hostKey,
  terminalId,
  surface,
}: {
  readonly hostKey: string;
  readonly terminalId: string;
  readonly surface: RefObject<HTMLDivElement | null>;
}) => {
  const view = useCompletionView(hostKey, terminalId);
  const list = useRef<HTMLDivElement>(null);

  // Placed after layout, straight on the element: it needs the cells' measured size.
  useLayoutEffect(() => {
    const element = list.current;
    const box = surface.current;
    const geometry = geometryOf(hostKey, terminalId, box);

    if (element === null || box === null || geometry === null || view.anchor === null) return;
    const rowHeight = element.firstElementChild?.getBoundingClientRect().height ?? 28;
    const height = Math.min(view.items.length, VISIBLE_ROWS) * rowHeight + 10;
    const style = placement(box.getBoundingClientRect(), geometry, view.anchor, height);

    element.style.left = px(style.left);
    element.style.top = px(style.top);
    element.style.bottom = px(style.bottom);
    element.style.maxHeight = px(style.maxHeight);
    element.style.visibility = "visible";
  }, [view, hostKey, terminalId, surface]);

  useLayoutEffect(() => {
    list.current
      ?.querySelector("[data-selected]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [view.selected, view.items]);

  const live = (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {announcement(view)}
    </div>
  );

  if (!view.open) return live;

  return (
    <>
      {live}
      <div
        role="listbox"
        aria-label="Command completion"
        data-surface="raised"
        data-testid="command-completion"
        ref={list}
        style={{ visibility: "hidden" }}
        className="rounded-card border-hairline bg-raised shadow-float absolute z-20 w-max max-w-[min(420px,calc(100%-8px))] min-w-60 overflow-x-hidden overflow-y-auto border p-1"
      >
        {view.items.map((item, index) => (
          <Row
            key={`${item.kind}:${item.insertValue}`}
            item={item}
            selected={index === view.selected}
            onPick={() => completionOf(hostKey, terminalId)?.accept(index, view)}
            onHover={() => completionOf(hostKey, terminalId)?.select(index)}
          />
        ))}
      </div>
    </>
  );
};
