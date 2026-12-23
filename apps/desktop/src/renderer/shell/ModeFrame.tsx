/**
 * What a lazy mode draws while its chunk loads (ENG-905): the Workspace bar, then the mode's
 * frames at their real sizes and surfaces, empty, so its content fills in without a shift.
 * Layout only: it lives in the main chunk, so it imports nothing of a mode's own.
 */
import { EmptyState, Horizon, Panel } from "@polaris/ui";
import type { ReactNode } from "react";
import { TopBar } from "./TopBar.tsx";

/** The Workspace bar over the mode's `main`, which says it is still loading. */
export const ModeShell = ({ mode, children }: { mode: string; children?: ReactNode }) => (
  <>
    <TopBar />
    <main className="flex min-h-0 flex-1 flex-col" aria-busy="true" data-mode-shell={mode}>
      {children}
    </main>
  </>
);

/** A mode's sidebar (270px, on the ground over the horizon) beside its panels. */
export const SidebarFrame = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex min-h-0 flex-1 gap-1.5 pr-1.5 pb-1.5">
    <div className="relative isolate flex min-h-0 shrink-0 flex-col">
      <aside aria-label={label} className="flex min-h-0 w-[270px] flex-1 flex-col" />
      <Horizon />
    </div>
    {children}
  </div>
);

/** Data's, Traces' and Requests' one panel: an empty body over the status bar. */
export const WorkbenchPanel = ({ label, status }: { label: string; status: string }) => (
  <section
    aria-label={label}
    className="border-hairline bg-panel shadow-panel flex min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border"
  >
    <div className="flex-1" />
    <div className={`border-hairline shrink-0 border-t ${status}`} />
  </section>
);

/**
 * Edit's editor card, as the terminal dock lays it out: the status row at its foot, or, with the
 * terminal open at `terminal` px, a terminal card and the status row as a strip under it.
 */
export const EditorPanel = ({ terminal }: { terminal: number | null }) => (
  <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5">
    <Panel asChild className="min-w-0 flex-1">
      <section aria-label="Editor">
        <div className="flex-1" />
        {terminal === null ? <div className="border-hairline h-7 shrink-0 border-t" /> : null}
      </section>
    </Panel>
    {terminal === null ? null : (
      <>
        <div className="shrink-0">
          <Panel asChild>
            <section aria-label="Terminal">
              <div className="shrink-0" style={{ height: terminal }} />
            </section>
          </Panel>
        </div>
        <div
          data-testid="shell-status-strip"
          className="border-hairline bg-panel shadow-panel h-7 shrink-0 rounded-[12px] border"
        />
      </>
    )}
  </div>
);

/** What a mode says, centred, in place of its frames; the same before and after its chunk loads. */
export const ModeNotice = ({
  testId,
  icon,
  title,
  fact,
}: {
  testId: string;
  icon: ReactNode;
  title: string;
  fact: string;
}) => (
  <div className="grid flex-1 place-items-center" data-testid={testId}>
    <EmptyState icon={icon} title={title} fact={fact} />
  </div>
);
