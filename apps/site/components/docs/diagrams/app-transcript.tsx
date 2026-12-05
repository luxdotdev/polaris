"use client";

/**
 * The conversation's rows as the Desktop App draws them (features/session/ui/rows.tsx,
 * entries.tsx and visualization/index.tsx): your prompt, the agent's reply, a tool run, a visualization.
 */
import {
  Button,
  Celestial,
  CheckIcon,
  cn,
  DisclosureChevron,
  type Harness,
  Kbd,
} from "@polaris/ui";
import { type ReactNode, useEffect, useState } from "react";

/** Your prompt: a bubble on the right, then the model and the time. */
export function Prompt({ text, meta }: { readonly text: string; readonly meta: string }) {
  return (
    <div className="flex flex-col items-end gap-1.5">
      <p className="rounded-card bg-fill-selected text-body text-text-strong py-row-x max-w-[340px] px-3.5 break-words whitespace-pre-wrap">
        {text}
      </p>
      <span className="text-caption text-text-subtle">{meta}</span>
    </div>
  );
}

/** One agent row: the 24px avatar slot (the Celestial on a turn's first row), then its content. */
export function AgentRow({
  harness,
  lead = false,
  children,
}: {
  readonly harness: Harness;
  readonly lead?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex gap-3">
      <div className="w-6 shrink-0">
        {lead ? <Celestial body="ringed" harness={harness} size={24} /> : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}

/** The agent's prose, at the transcript's 13/19. */
export function ReplyText({ children }: { readonly children: ReactNode }) {
  return (
    <div className="text-body text-text-default flex flex-col gap-2.5 leading-[19px]">
      {children}
    </div>
  );
}

/** A folded tool run: a check, the summary and a chevron; it opens to its calls. */
export function ToolRun({
  summary,
  calls,
}: {
  readonly summary: string;
  readonly calls: readonly (readonly [verb: string, subject: string])[];
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="text-caption text-text-subtle hover:text-text-default flex h-6 min-w-0 cursor-default items-center gap-2 self-start"
      >
        <CheckIcon size={12} className="text-text-subtle shrink-0" />
        <span className="truncate">{summary}</span>
        <DisclosureChevron open={open} className="text-text-subtle" />
      </button>
      {open ? (
        <ul className="border-hairline mt-1 ml-1.5 flex flex-col gap-1.5 border-l pl-3.5">
          {calls.map(([verb, subject]) => (
            <li key={`${verb}${subject}`} className="text-caption flex min-w-0 gap-1.5">
              <span className="text-text-default shrink-0">{verb}</span>
              <span className="text-text-subtle truncate font-mono">{subject}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Three bars, rising: a visualization's title line (visualization/glyphs.tsx). */
export function BarsGlyph({ className }: { readonly className?: string }) {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={cn("shrink-0 [shape-rendering:crispEdges]", className)}
    >
      <rect x={2} y={9} width={3} height={5} />
      <rect x={6.5} y={5} width={3} height={9} />
      <rect x={11} y={2} width={3} height={12} />
    </svg>
  );
}

const ExpandGlyph = () => (
  <svg
    width={12}
    height={12}
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.25"
    aria-hidden="true"
    className="shrink-0"
  >
    <path d="M7 1.5h3.5V5M10.5 1.5 6.75 5.25M5 10.5H1.5V7M1.5 10.5l3.75-3.75" />
  </svg>
);

/** A visualization in the conversation: the 40px title line on `well` with Expand, over its body. */
export function VisualizationCard({
  title,
  onExpand,
  children,
}: {
  readonly title: string;
  readonly onExpand: () => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="bg-panel ring-hairline overflow-clip rounded-[12px] ring-1 ring-inset">
      <div className="bg-well border-hairline flex h-10 min-w-0 items-center gap-2.5 border-b pr-[7px] pl-3">
        <BarsGlyph className="text-text-subtle" />
        <span className="text-text-strong min-w-0 flex-1 truncate text-[14px] leading-[18px] font-medium">
          {title}
        </span>
        <button
          type="button"
          onClick={onExpand}
          className="text-caption text-text-default hover:bg-fill-hover flex h-[26px] shrink-0 cursor-default items-center gap-[7px] rounded-full border border-[color-mix(in_oklab,var(--color-text-strong)_10%,transparent)] pr-[11px] pl-[9px]"
        >
          <ExpandGlyph />
          Expand
        </button>
      </div>
      {children}
    </div>
  );
}

/** Expand: the same visualization over the whole window; Close or esc returns. */
export function ExpandedVisualization({
  title,
  where,
  onClose,
  children,
}: {
  readonly title: string;
  readonly where: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-label={title}
      className="bg-ground absolute inset-0 z-20 flex flex-col px-2 pb-2"
    >
      <div className="flex h-13 shrink-0 items-center gap-2.5 pr-2 pl-2">
        <TrafficLights />
        <BarsGlyph className="text-text-subtle ml-3" />
        <span className="text-text-strong min-w-0 truncate text-[14px] font-medium">{title}</span>
        <span className="text-caption text-text-subtle hidden min-w-0 truncate @[560px]:inline">
          {where}
        </span>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" onClick={onClose} className="gap-2" autoFocus>
          Close
          <Kbd>esc</Kbd>
        </Button>
      </div>
      <div className="bg-panel shadow-panel min-h-0 flex-1 overflow-y-auto rounded-[16px]">
        {children}
      </div>
    </div>
  );
}

/** macOS's window controls: the system's own colours, the same in both themes. */
export function TrafficLights() {
  return (
    <span aria-hidden="true" className="flex w-[52px] shrink-0 gap-2">
      <span className="size-3 rounded-full bg-[#ff5f57]" />
      <span className="size-3 rounded-full bg-[#febc2e]" />
      <span className="size-3 rounded-full bg-[#28c840]" />
    </span>
  );
}
