/**
 * `#todo-mock/states` (ENG-1373): the composer's to-do states for the owner to choose from, on
 * the real Composer, Working strip and checklist rows with synthetic content. A mock, not product.
 */
import { ChevronDownIcon, ChevronUpIcon, cn, Composer, Kicker, WorkingStrip } from "@polaris/ui";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { PlanStep } from "../model/items.ts";
import { WELL } from "../ui/marks.tsx";
import { Step } from "../ui/plan.tsx";

const HARNESS = "antigravity" as const;

const STEPS: ReadonlyArray<PlanStep> = [
  { text: "Read the upload client", status: "completed", detail: null },
  { text: "Add a retry with backoff", status: "in-progress", detail: null },
  { text: "Run the upload tests", status: "pending", detail: null },
];

const ELAPSED = "1m 13s";

const Checklist = ({ className }: { readonly className?: string }) => (
  <div className={cn(WELL, "flex flex-col py-1.5", className)}>
    {STEPS.map((step) => (
      <Step key={step.text} step={step} hue={HARNESS} />
    ))}
  </div>
);

const Frame = ({
  kicker,
  note,
  children,
  above,
}: {
  readonly kicker: string;
  readonly note: string;
  readonly children: ReactNode;
  readonly above?: ReactNode;
}) => (
  <div className="flex min-w-0 flex-col gap-2">
    <Kicker className="font-normal tracking-[0.06em]">{kicker}</Kicker>
    <span className="text-caption text-text-subtle">{note}</span>
    <div className="bg-bg rounded-panel flex h-[300px] flex-col justify-end p-3">
      {above}
      {children}
    </div>
  </div>
);

const Box = ({
  strip,
  working = true,
}: {
  readonly strip?: ReactNode;
  readonly working?: boolean;
}) => (
  <Composer
    harness={HARNESS}
    model="gemini-4-neon-medium"
    working={working ? { elapsed: ELAPSED, onStop: () => undefined } : undefined}
    strip={strip}
    placeholder={working ? "Steer this turn · ⌘↵ to queue a follow-up" : "Ask for a change"}
    onAttach={() => undefined}
  />
);

/** Variant A: the line is the toggle; "· 2 of 3" and a chevron ride in the line. */
const LineA = ({ open }: { readonly open: boolean }) => (
  <WorkingStrip
    harness={HARNESS}
    elapsed={ELAPSED}
    onStop={() => undefined}
    status="todo"
    trailing={
      <span className="text-text-subtle relative">
        {open ? <ChevronUpIcon size={10} /> : <ChevronDownIcon size={10} />}
      </span>
    }
  >
    <span>
      Add a retry with backoff{" "}
      <span className="text-caption text-text-subtle tabular font-normal">· 2 of 3</span>
    </span>
  </WorkingStrip>
);

/** Variant B: the step reads alone; "2 of 3 ⌄" is a pill before Stop that opens a popover. */
const Pill = ({ open }: { readonly open: boolean }) => (
  <span className="text-caption text-text-subtle tabular relative flex h-6 shrink-0 items-center gap-1 rounded-full bg-[light-dark(#0000000a,#ffffff0d)] px-2">
    2 of 3{open ? <ChevronUpIcon size={10} /> : <ChevronDownIcon size={10} />}
  </span>
);

const LineB = ({ open }: { readonly open: boolean }) => (
  <WorkingStrip
    harness={HARNESS}
    elapsed={ELAPSED}
    onStop={() => undefined}
    status="todo"
    trailing={<Pill open={open} />}
  >
    Add a retry with backoff
  </WorkingStrip>
);

/** Today: the generic line and, under it, a separate to-do row. */
const Today = () => (
  <div className="flex flex-col">
    <WorkingStrip harness={HARNESS} elapsed={ELAPSED} onStop={() => undefined}>
      Following the types…
    </WorkingStrip>
    <div className="gap-row-x pr-gap border-hairline flex h-[42px] items-center border-t border-b pl-[18px]">
      <span className="border-text-subtle size-3 rounded-full border-[1.5px]" />
      <span className="text-body text-text-strong font-medium">Add a retry with backoff</span>
      <span className="text-caption text-text-subtle">· 2 of 3</span>
      <span className="flex-1" />
      <ChevronDownIcon size={10} className="text-text-subtle" />
    </div>
  </div>
);

const Popover = () => (
  <div className="bg-surface-raised border-hairline rounded-row mx-4 mb-2 border p-1.5 shadow-[0_8px_24px_#00000033]">
    <Checklist className="border-0 bg-transparent" />
  </div>
);

const Gallery = () => (
  <div
    className="bg-bg text-text-default flex min-h-screen flex-col gap-6 p-8"
    data-testid="todo-mock"
  >
    <div className="flex flex-col gap-1">
      <span className="text-title text-text-strong font-medium">Composer to-do states · mock</span>
      <span className="text-caption text-text-subtle">
        Synthetic Antigravity session, 3 to-dos. A: the line itself toggles the list in place. B: a
        "2 of 3" pill opens the list as a popover above the composer.
      </span>
    </div>
    <div className="grid grid-cols-3 gap-6">
      <Frame kicker="0 · Today (for comparison)" note="Generic line plus a separate to-do row">
        <Box strip={<Today />} />
      </Frame>
      <Frame kicker="1 · Working, no to-do" note="Unchanged: the rotating verb">
        <Box
          strip={
            <WorkingStrip harness={HARNESS} elapsed={ELAPSED} onStop={() => undefined}>
              Following the types…
            </WorkingStrip>
          }
        />
      </Frame>
      <Frame
        kicker="4 · All done / Turn ended"
        note="All done while working: back to 1. Turn ended: no line"
      >
        <Box working={false} />
      </Frame>
      <Frame
        kicker="2A · Active to-do, line toggles"
        note="Click anywhere on the line; chevron on the right"
      >
        <Box strip={<LineA open={false} />} />
      </Frame>
      <Frame
        kicker="3A · Expanded in place"
        note="The list unfolds under the line, inside the composer"
      >
        <Box
          strip={
            <div className="flex flex-col">
              <LineA open />
              <div className="border-hairline border-b px-2.5 pb-2.5">
                <Checklist />
              </div>
            </div>
          }
        />
      </Frame>
      <div />
      <Frame kicker="2B · Active to-do, count pill" note="The step alone; '2 of 3 ⌄' beside Stop">
        <Box strip={<LineB open={false} />} />
      </Frame>
      <Frame
        kicker="3B · Expanded as a popover"
        note="Floats over the transcript; the composer doesn't grow"
        above={<Popover />}
      >
        <Box strip={<LineB open />} />
      </Frame>
      <div />
    </div>
  </div>
);

export const mountTodoMock = (root: HTMLElement) => {
  createRoot(root).render(<Gallery />);

  return () => undefined;
};
