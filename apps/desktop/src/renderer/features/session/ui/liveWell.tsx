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
import {
  Fragment,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { chooseCollapse, initialOpen } from "../model/collapse.ts";
import { summaryText } from "../model/gitClauses.ts";
import { type ItemView, outputTail, type PlanStep } from "../model/items.ts";
import {
  callFailed,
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
import { StillContext } from "./marks.tsx";
import { OutputText } from "./OutputText.tsx";
import { SummaryLine } from "./runSummary.tsx";

/** Lines of a running command's output, and changed lines of a live edit, the raised call shows. */
const TAIL_LINES = 3;

export interface LiveWellContext {
  readonly hue: Hue;
  readonly onOpenDiff: () => void;
  readonly onOpenFile?: ((path: string) => void) | undefined;
  /** Drawn inside a card's own well: no border or fill of its own. */
  readonly bare?: boolean;
}

const SLOT = "flex w-4 shrink-0 justify-center";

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
    <DoneMark failed={callFailed(item)} />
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
      <OutputText text={tail} cwd={item.cwd} />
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

const Meta = ({ text }: { readonly text: string }) => (
  <span title={text} className="text-caption text-text-subtle max-w-[40%] shrink-0 truncate">
    {text}
  </span>
);

/** A call running now, one line as in X-D: what it does, then the step's detail and its counts. */
const CurrentCall = ({
  item,
  hue,
  meta,
}: {
  readonly item: ItemView;
  readonly hue: Hue;
  readonly meta: string | null;
}) => (
  <div className="flex flex-col" data-testid="well-current-call">
    <div className="h-row gap-row-x flex shrink-0 items-center px-2.5">
      <span className={SLOT}>
        <LiveMark hue={hue} />
      </span>
      <LineText item={item} strong />
      {meta === null ? null : <Meta text={meta} />}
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
}) => {
  const still = useContext(StillContext);

  return (
    <div
      className={cn(
        "rounded-control relative isolate flex flex-col overflow-clip",
        hue === null && "bg-fill-hover"
      )}
      style={hue === null ? undefined : { backgroundColor: faintFill(hue) }}
      data-testid="well-current"
    >
      {hue === null ? null : <LiveDither harness={hue} active={!still} className="-z-10" />}
      {step === null || calls.length > 0 ? null : (
        <div className="h-row gap-row-x flex shrink-0 items-center px-2.5">
          <span className={SLOT}>
            <LiveMark hue={hue} />
          </span>
          <span className="text-body text-text-strong min-w-0 flex-1 truncate font-medium">
            {stepLabel(step)}
          </span>
        </div>
      )}
      {calls.map((item, n) => (
        <CurrentCall
          key={item.id}
          item={item}
          hue={hue}
          meta={n === 0 && step !== null ? (step.detail ?? step.text) : null}
        />
      ))}
    </div>
  );
};

const PlanStepRow = memo(function PlanStepRow({
  step,
  meta,
}: {
  readonly step: PlanStep;
  readonly meta: string | null;
}) {
  return (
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
      {meta === null ? null : <Meta text={meta} />}
    </div>
  );
});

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
          {n === doing ? null : <PlanStepRow step={step} meta={plan.meta[n] ?? null} />}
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

  // The toggle lies under the line, so a PR link in the summary stays its own control.
  return (
    <div
      className={cn(
        "h-row text-text-subtle relative flex shrink-0 items-center gap-2.5 px-2.5",
        canOpen && "hover:text-text-default"
      )}
      data-testid="well-head"
    >
      <button
        type="button"
        disabled={!canOpen}
        aria-expanded={canOpen ? open : undefined}
        aria-label={well.summary === null ? undefined : summaryText(well.summary)}
        onClick={onToggle}
        className="focus-visible:outline-starlight absolute inset-0 cursor-default focus-visible:outline-2"
        data-testid="well-toggle"
      />
      <SummaryLine summary={well.summary ?? []} className="text-caption flex-1" />
      {well.plan === null ? null : (
        <Kicker className="pointer-events-none shrink-0">{stepKicker(well.plan)}</Kicker>
      )}
      {canOpen ? (
        <span className="pointer-events-none flex shrink-0">
          <DisclosureChevron open={open} className="text-text-faint" />
        </span>
      ) : null}
    </div>
  );
};

/** The finished calls: all of them under the open summary, else the plan-less stack. */
const SettledCalls = memo(function SettledCalls({
  finished,
  open,
  stack,
  hue,
  onOpenDiff,
  onOpenFile,
}: {
  readonly finished: ReadonlyArray<ItemView>;
  readonly open: boolean;
  /** No plan: the last few calls stack while the summary is closed. */
  readonly stack: boolean;
  readonly hue: Hue;
  readonly onOpenDiff: () => void;
  readonly onOpenFile: ((path: string) => void) | undefined;
}) {
  if (open)
    return (
      <div className="border-hairline mx-2.5 my-1 flex flex-col gap-1.5 border-l pl-3.5">
        {finished.map((item) => (
          <Item
            key={item.id}
            item={item}
            hue={hue}
            onOpenDiff={onOpenDiff}
            onOpenFile={onOpenFile}
          />
        ))}
      </div>
    );

  return stack
    ? stackedCalls(finished).map((item) => <FinishedCall key={item.id} item={item} />)
    : null;
});

/**
 * Callbacks that keep their identity while the row hands in new ones each render, so the
 * settled part skips the deltas that only stream the running call.
 */
const useStableContext = (ctx: LiveWellContext) => {
  const latest = useRef(ctx);

  useLayoutEffect(() => {
    latest.current = ctx;
  });
  const onOpenDiff = useCallback(() => latest.current.onOpenDiff(), []);
  const openFile = useCallback((path: string) => latest.current.onOpenFile?.(path), []);

  return { onOpenDiff, onOpenFile: ctx.onOpenFile === undefined ? undefined : openFile };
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
  const { onOpenDiff, onOpenFile } = useStableContext(ctx);
  const showHead = well.finished.length > 0 || well.plan !== null;

  const toggle = () => {
    chooseCollapse(key, !open);
    setOpen(!open);
  };

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col p-1.5",
        ctx.bare !== true && "rounded-row border-hairline bg-well border"
      )}
      data-testid="live-well"
    >
      {showHead ? <Head well={well} open={open} onToggle={toggle} /> : null}
      <SettledCalls
        finished={well.finished}
        open={open}
        stack={well.plan === null}
        hue={ctx.hue}
        onOpenDiff={onOpenDiff}
        onOpenFile={onOpenFile}
      />
      {well.plan === null ? (
        well.current.length === 0 ? null : (
          <Raised step={null} calls={well.current} hue={ctx.hue} />
        )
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
