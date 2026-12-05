/**
 * The live Turn well (`model/liveWell.ts`; Paper X-D "Tool run"): a summary with the plan's
 * "STEP 3 · OF 4", the steps done, the call running now raised on the Harness's corner bloom
 * with its mini diff or command tail, and the steps to come. Without a plan the last few calls
 * stack above the current one. The summary opens every finished call, each as its usual row.
 */
import {
  CheckIcon,
  cn,
  DisclosureChevron,
  hueVar,
  Kicker,
  LiveDither,
  PixelFailedIcon,
} from "@polaris/ui";
import { Fragment, useMemo, useState } from "react";
import { chooseCollapse, initialOpen } from "../model/collapse.ts";
import { type ItemView, outputTail, type PlanStep } from "../model/items.ts";
import {
  callLine,
  feedWell,
  isRunning,
  type LiveWellView,
  stackedCalls,
  stepKicker,
  type WellFeed,
  type WellPlan,
} from "../model/liveWell.ts";
import { stepLabel } from "../model/meta.ts";
import { BackgroundAction } from "./backgroundAction.tsx";
import { isLine, type PatchRow, patchRows } from "./fileEdits/patchRows.ts";
import { type Hue, Item, LiveMark } from "./items.tsx";

/** Lines of a running command's output, and changed lines of a live edit, the raised call shows. */
const TAIL_LINES = 3;

export interface LiveWellContext {
  readonly hue: Hue;
  readonly onOpenDiff: () => void;
  readonly onOpenFile?: ((path: string) => void) | undefined;
}

const SLOT = "flex w-4 shrink-0 justify-center";

const failedCall = (item: ItemView) =>
  (item.kind === "command" &&
    (item.status === "failed" ||
      item.status === "declined" ||
      (item.exitCode !== null && item.exitCode !== 0))) ||
  ((item.kind === "tool" || item.kind === "files") &&
    (item.status === "failed" || item.status === "declined"));

const LineText = ({ item, strong }: { readonly item: ItemView; readonly strong: boolean }) => {
  const { verb, subject, mono } = callLine(item);

  return (
    <span
      title={subject}
      className={cn(
        "text-body min-w-0 flex-1 truncate",
        strong ? "text-text-strong font-medium" : "text-text-subtle"
      )}
    >
      {verb}
      {verb !== null && subject !== "" ? " " : null}
      <span className={cn(mono && "text-code-inline font-mono")}>{subject}</span>
    </span>
  );
};

const DoneMark = ({ failed }: { readonly failed: boolean }) => (
  <span className={SLOT}>
    {failed ? (
      <PixelFailedIcon size={12} className="text-failed" />
    ) : (
      <CheckIcon size={12} className="text-text-faint" />
    )}
  </span>
);

const Counts = ({ item }: { readonly item: ItemView }) => {
  if (item.kind !== "files") return null;
  const patch = item.changes[0]?.patch;

  return patch === undefined ? null : (
    <span className="text-code-inline tabular flex shrink-0 gap-1.5 font-mono">
      <span className="text-diff-added-text">+{patch.added}</span>
      <span className="text-diff-removed-text">−{patch.removed}</span>
    </span>
  );
};

/** A finished call in a plan-less stack. */
const FinishedCall = ({ item }: { readonly item: ItemView }) => (
  <div className="h-row gap-row-x flex shrink-0 items-center px-2.5" data-testid="well-call">
    <DoneMark failed={failedCall(item)} />
    <LineText item={item} strong={false} />
    <Counts item={item} />
  </div>
);

const SIGN = { add: "+", remove: "−", context: " " } as const;

const FILL = { add: "bg-diff-added-bg", remove: "bg-diff-removed-bg", context: "" } as const;

const SIGN_COLOUR = {
  add: "text-diff-added-text",
  remove: "text-diff-removed-text",
  context: "",
} as const;

type Line = Extract<PatchRow, { text: string }>;

/** The last changed lines of the edit's first file with a patch. */
const MiniDiff = ({ item }: { readonly item: Extract<ItemView, { kind: "files" }> }) => {
  const diff = item.changes.find((c) => c.patch !== undefined && !c.patch.truncated)?.patch?.diff;

  const lines = useMemo(
    () =>
      diff === undefined
        ? []
        : patchRows(diff)
            .filter((row): row is Line => isLine(row) && row.kind !== "context")
            .slice(-TAIL_LINES),
    [diff]
  );

  return lines.length === 0 ? null : (
    <div className="text-code-inline flex flex-col pt-0.5 pb-2 font-mono" data-testid="well-diff">
      {lines.map((line, at) => (
        <div
          key={`${at}:${line.kind}`}
          className={cn("flex h-5 gap-2.5 pr-3 pl-[38px] leading-5", FILL[line.kind])}
        >
          <span className={cn("w-2 shrink-0", SIGN_COLOUR[line.kind])}>{SIGN[line.kind]}</span>
          <code className="text-text-default min-w-0 truncate whitespace-pre">{line.text}</code>
        </div>
      ))}
    </div>
  );
};

const CommandTail = ({ item }: { readonly item: Extract<ItemView, { kind: "command" }> }) => {
  const tail = useMemo(
    () => outputTail(item.output, TAIL_LINES, item.outputNewlines).text,
    [item.output, item.outputNewlines]
  );

  return tail === "" ? null : (
    <pre
      className="text-code-inline text-text-subtle overflow-hidden pr-3 pb-2 pl-[38px] font-mono leading-[18px] whitespace-pre"
      data-testid="well-tail"
    >
      {tail}
    </pre>
  );
};

const CallBody = ({ item }: { readonly item: ItemView }) => {
  switch (item.kind) {
    case "files":
      return <MiniDiff item={item} />;
    case "command":
      return <CommandTail item={item} />;
    default:
      return null;
  }
};

/** A call running now: its line in `text-strong` (or under the step), then its diff or tail. */
const CurrentCall = ({
  item,
  hue,
  underStep,
}: {
  readonly item: ItemView;
  readonly hue: Hue;
  readonly underStep: boolean;
}) => (
  <div className="flex flex-col" data-testid="well-current-call">
    <div className="h-row gap-row-x flex shrink-0 items-center px-2.5">
      <span className={SLOT}>{underStep ? null : <LiveMark hue={hue} />}</span>
      <LineText item={item} strong={!underStep} />
      <Counts item={item} />
      {item.kind === "command" && isRunning(item) ? <BackgroundAction itemId={item.id} /> : null}
    </div>
    <CallBody item={item} />
  </div>
);

/** The current step's faint Harness-hue fill (DESIGN.md, Turns in the conversation). */
const faintFill = (hue: NonNullable<Hue>) => `color-mix(in oklab, ${hueVar(hue)} 6%, transparent)`;

/** The raised block: the step in progress, if any, over each call running now. */
const Raised = ({
  step,
  calls,
  hue,
}: {
  readonly step: PlanStep | null;
  readonly calls: ReadonlyArray<ItemView>;
  readonly hue: Hue;
}) => (
  <div
    className={cn(
      "rounded-control relative isolate flex flex-col overflow-clip",
      hue === null && "bg-fill-hover"
    )}
    style={hue === null ? undefined : { backgroundColor: faintFill(hue) }}
    data-testid="well-current"
  >
    {hue === null ? null : <LiveDither harness={hue} active className="-z-10" />}
    {step === null ? null : (
      <div className="h-row gap-row-x flex shrink-0 items-center px-2.5">
        <span className={SLOT}>
          <LiveMark hue={hue} />
        </span>
        <span className="text-body text-text-strong min-w-0 flex-1 truncate font-medium">
          {stepLabel(step)}
        </span>
      </div>
    )}
    {calls.map((item) => (
      <CurrentCall key={item.id} item={item} hue={hue} underStep={step !== null} />
    ))}
  </div>
);

const PlanStepRow = ({ step }: { readonly step: PlanStep }) => (
  <div className="h-row gap-row-x flex shrink-0 items-center px-2.5" data-step={step.status}>
    {step.status === "completed" ? (
      <DoneMark failed={false} />
    ) : (
      <span className={SLOT}>
        <span className="border-text-faint size-[7px] rounded-full border" />
      </span>
    )}
    <span title={step.text} className="text-body text-text-subtle min-w-0 flex-1 truncate">
      {step.text}
    </span>
  </div>
);

/** With a plan: the steps done, the current one raised with the running calls, the rest. */
const Steps = ({
  plan,
  calls,
  hue,
}: {
  readonly plan: WellPlan;
  readonly calls: ReadonlyArray<ItemView>;
  readonly hue: Hue;
}) => {
  const doing = plan.steps.findIndex((s) => s.status === "in-progress");
  const next = plan.steps.findIndex((s) => s.status === "pending");
  // Calls with no step in progress rise just before the next step, else after the last.
  const at = doing === -1 ? (next === -1 ? plan.steps.length : next) : doing;
  const raised = doing !== -1 || calls.length > 0;

  const lift = (
    <Raised step={doing === -1 ? null : (plan.steps[doing] ?? null)} calls={calls} hue={hue} />
  );

  return (
    <>
      {plan.steps.map((step, n) => (
        <Fragment key={`${n}:${step.text}`}>
          {n === at && raised ? lift : null}
          {n === doing ? null : <PlanStepRow step={step} />}
        </Fragment>
      ))}
      {at === plan.steps.length && raised ? lift : null}
    </>
  );
};

const Head = ({
  well,
  open,
  onToggle,
}: {
  readonly well: LiveWellView;
  readonly open: boolean;
  readonly onToggle: () => void;
}) => {
  const canOpen = well.finished.length > 0;

  return (
    <button
      type="button"
      disabled={!canOpen}
      aria-expanded={canOpen ? open : undefined}
      onClick={onToggle}
      className="h-row enabled:hover:text-text-default text-text-subtle flex shrink-0 cursor-default items-center gap-2.5 px-2.5 text-left"
      data-testid="well-head"
    >
      <span className="text-caption min-w-0 flex-1 truncate">{well.summary}</span>
      {well.plan === null ? null : <Kicker className="shrink-0">{stepKicker(well.plan)}</Kicker>}
      {canOpen ? <DisclosureChevron open={open} className="text-text-faint" /> : null}
    </button>
  );
};

/** The well itself, from its view; the conversation's rows and Output's Subagent tab draw it. */
export const LiveWell = ({
  well,
  ctx,
}: {
  readonly well: LiveWellView;
  readonly ctx: LiveWellContext;
}) => {
  const key = `well:${well.id}`;
  const [open, setOpen] = useState(() => initialOpen(key));
  const showHead = well.summary !== null || well.plan !== null;

  const toggle = () => {
    chooseCollapse(key, !open);
    setOpen(!open);
  };

  return (
    <div
      className="rounded-row border-hairline bg-well flex min-w-0 flex-col border p-1.5"
      data-testid="live-well"
    >
      {showHead ? <Head well={well} open={open} onToggle={toggle} /> : null}
      {open ? (
        <div className="border-hairline mx-2.5 my-1 flex flex-col gap-1.5 border-l pl-3.5">
          {well.finished.map((item) => (
            <Item
              key={item.id}
              item={item}
              hue={ctx.hue}
              onOpenDiff={ctx.onOpenDiff}
              onOpenFile={ctx.onOpenFile}
            />
          ))}
        </div>
      ) : null}
      {well.plan === null ? (
        <>
          {open
            ? null
            : stackedCalls(well).map((item) => <FinishedCall key={item.id} item={item} />)}
          {well.current.length === 0 ? null : (
            <Raised step={null} calls={well.current} hue={ctx.hue} />
          )}
        </>
      ) : (
        <Steps plan={well.plan} calls={well.current} hue={ctx.hue} />
      )}
    </div>
  );
};

/**
 * A Turn's or Subagent's live well straight from its feed, for surfaces outside the
 * conversation (Output's Subagent preview); nothing once it stops working.
 */
export const TurnWell = ({
  feed,
  ...ctx
}: LiveWellContext & {
  readonly feed: WellFeed;
}) => {
  const well = useMemo(() => feedWell(feed), [feed]);

  return well === null ? null : <LiveWell well={well} ctx={ctx} />;
};
