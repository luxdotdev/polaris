"use client";

/**
 * A Desktop App view in its window (Data, Traces, Requests share one shell): the mode switch, the
 * sidebar on the ground and one panel. Below 720px the sidebar stacks above the panel.
 */
import { BranchIcon, cn, Kbd, SegmentedControl } from "@polaris/ui";
import type { ReactNode } from "react";

const MODES = ["Orchestrate", "Review", "Edit", "Data", "Traces", "Requests"] as const;

export type ViewMode = "Data" | "Traces" | "Requests";

const SHORTCUT: Readonly<Record<ViewMode, string>> = { Data: "⌘4", Traces: "⌘5", Requests: "⌘6" };

/** The fixed checkout every figure on the page reads from. */
export const CHECKOUT = { workspace: "ledger", host: "devbox", branch: "overdue-totals" } as const;

function ModeBar({ mode }: { readonly mode: ViewMode }) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-3 px-3">
      <div className="pointer-events-none hidden @[880px]:flex" aria-hidden="true">
        <SegmentedControl
          aria-label="Mode"
          pill
          options={MODES.map((m) => ({ value: m, label: m }))}
          value={mode}
          onValueChange={() => undefined}
        />
      </div>
      <span className="text-label text-text-strong flex items-center gap-2 @[880px]:hidden">
        {mode}
        <Kbd>{SHORTCUT[mode]}</Kbd>
      </span>
    </div>
  );
}

/** The sidebar's header: the workspace, then its host and the checkout's branch. */
export function SidebarHeader() {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-heading text-text-strong truncate">{CHECKOUT.workspace}</span>
      <span className="text-caption text-text-subtle flex min-w-0 items-center gap-1">
        {CHECKOUT.host} ·
        <BranchIcon size={12} className="shrink-0" />
        <span className="truncate font-mono">{CHECKOUT.branch}</span>
      </span>
    </div>
  );
}

/** The panel's foot line, in caption type. */
export function StatusBar({ children }: { readonly children: ReactNode }) {
  return (
    <div className="border-hairline text-caption text-text-subtle flex h-7 shrink-0 items-center gap-3 overflow-hidden border-t px-3 whitespace-nowrap">
      {children}
    </div>
  );
}

export function ModeFrame({
  label,
  mode,
  sidebar,
  children,
  className,
}: {
  readonly label: string;
  readonly mode: ViewMode;
  readonly sidebar: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <figure aria-label={label} className={cn("not-prose @container my-8", className)}>
      <div className="bg-ground border-hairline flex flex-col overflow-hidden rounded-[12px] border shadow-[0_16px_48px_rgb(0_0_0/0.14)]">
        <ModeBar mode={mode} />
        <div className="flex min-h-0 flex-col gap-1.5 px-1.5 pb-1.5 @[720px]:flex-row">
          <aside
            aria-label={`${mode} sidebar`}
            className="flex min-w-0 flex-col gap-3 px-2 pt-1 pb-2 @[720px]:w-[250px] @[720px]:shrink-0"
          >
            {sidebar}
          </aside>
          <section className="border-hairline bg-panel shadow-panel flex min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border">
            {children}
          </section>
        </div>
      </div>
    </figure>
  );
}
