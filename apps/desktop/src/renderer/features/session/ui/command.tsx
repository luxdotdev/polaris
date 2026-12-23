/**
 * A command in the conversation: its line with how it ended, and its output
 * tail in a well. Once it succeeds the output folds to that line after a
 * moment (`model/collapse.ts`); a click on the line opens or folds it, and
 * open, the line wraps to the whole command. Folded, a line that hides part of it opens the
 * whole command in a hover card (`commandCard.tsx`).
 */
import { CheckIcon, cn, DisclosureChevron, PixelFailedIcon } from "@polaris/ui";
import { type ReactElement, type RefObject, useMemo, useRef, useState } from "react";
import { Predicate } from "effect";
import { chooseCollapse, collapseChoice } from "../model/collapse.ts";
import { plural } from "../model/format.ts";
import { gitClauses, gitResultsOf, joinClauses } from "../model/gitClauses.ts";
import { type ItemView, lineCount, outputTail } from "../model/items.ts";
import { shellRuns } from "../model/shellSyntax.ts";
import { BackgroundAction } from "./backgroundAction.tsx";
import { CommandCard } from "./commandCard.tsx";
import { useSettled } from "./commandFold.ts";
import { CommandLine, commandLabel, commandLineOf, commandOpenOf } from "./commandLine.ts";
import { type Hue, LiveMark, WELL } from "./items.tsx";
import { SyntaxRuns } from "./LineCode.tsx";
import { OutputText } from "./OutputText.tsx";
import { SummaryLine } from "./runSummary.tsx";

type CommandView = Extract<ItemView, { kind: "command" }>;

const TAIL_LINES = 8;

/** The user's own command: the prompt bubble's fill. */
const OWN = "rounded-card bg-fill-selected";

const Output = ({
  output,
  cwd,
  newlines,
}: {
  readonly output: string;
  readonly cwd: string | undefined;
  readonly newlines: number | undefined;
}) => {
  const [all, setAll] = useState(false);
  const tail = outputTail(output, TAIL_LINES, newlines);

  return (
    <div className="border-hairline border-t" data-testid="command-output">
      {tail.hidden > 0 ? (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="text-caption text-text-subtle hover:text-text-default w-full cursor-default px-3 pt-1.5 text-left"
        >
          {all ? "Show the last lines" : `Show ${tail.hidden} earlier lines`}
        </button>
      ) : null}
      <pre className="text-code-inline text-text-subtle max-h-[480px] overflow-auto px-3 py-2 font-mono leading-[18px] break-all whitespace-pre-wrap">
        <OutputText text={all ? output : tail.text} cwd={cwd} />
      </pre>
    </div>
  );
};

const StatusMark = ({ line, hue }: { line: CommandLine; hue: Hue }) =>
  CommandLine.$match(line, {
    Running: () => <LiveMark hue={hue} />,
    InBackground: () => <CheckIcon size={14} className="text-text-subtle" />,
    Succeeded: () => <CheckIcon size={14} className="text-text-subtle" />,
    Failed: () => <PixelFailedIcon size={14} className="text-failed" />,
    Declined: () => <PixelFailedIcon size={14} className="text-text-faint" />,
  });

/** Whether the command is open, and its toggle: `model/collapse.ts`, with the user's choice. */
const useFold = (item: CommandView) => {
  const line = commandLineOf(item);
  const running = Predicate.isTagged(line, "Running");
  const failed = Predicate.isTagged(line, "Failed");
  const hasOutput = item.output !== "";
  const { settled, hover } = useSettled(item.id, !running);
  const [choice, setChoice] = useState(() => collapseChoice(item.id));
  const open = commandOpenOf({ line, hasOutput, settled, choice });

  const toggle = () => {
    chooseCollapse(item.id, !open);
    setChoice(!open);
  };

  return { line, running, failed, hasOutput, open, toggle, hover };
};

const Line = ({
  item,
  line,
  hue,
  open,
  canFold,
  sigil,
  textRef,
  card,
}: {
  readonly item: CommandView;
  readonly line: CommandLine;
  readonly hue: Hue;
  readonly open: boolean;
  readonly canFold: boolean;
  readonly sigil: string;
  readonly textRef: RefObject<HTMLSpanElement | null>;
  /** Wraps the text as the hover card's trigger while the row itself isn't one. */
  readonly card: ((text: ReactElement) => ReactElement) | null;
}) => {
  const runs = useMemo(() => shellRuns(item.command), [item.command]);

  const text = (
    <span
      ref={textRef}
      tabIndex={card === null ? undefined : 0}
      className={cn(
        "text-code-inline text-text-default focus-visible:outline-starlight min-w-0 flex-1 font-mono focus-visible:outline-2",
        open ? "py-1.5 break-all whitespace-pre-wrap" : "truncate"
      )}
      data-testid="command-text"
    >
      {item.command === "" ? (
        "Running a command"
      ) : (
        <>
          {`${sigil} `}
          <SyntaxRuns runs={runs} />
        </>
      )}
    </span>
  );

  return (
    <>
      <StatusMark line={line} hue={hue} />
      {card === null ? text : card(text)}
      {item.output !== "" && canFold && !open ? (
        <span className="text-caption text-text-subtle tabular">
          {plural(lineCount(item.output, item.outputNewlines), "line")}
        </span>
      ) : null}
      <span className="text-caption text-text-subtle tabular">{commandLabel(line)}</span>
      {canFold ? <Chevron open={open} /> : null}
    </>
  );
};

const Chevron = ({ open }: { readonly open: boolean }) => (
  <DisclosureChevron open={open} className="text-text-faint" />
);

/** A failed command's git steps that succeeded ("Committed 9f8e7d6"), in a run's words. */
const GitSucceeded = ({ item }: { readonly item: CommandView }) => {
  const summary = useMemo(() => joinClauses(gitClauses(gitResultsOf(item))), [item]);

  if (summary.length === 0) return null;

  return (
    <div
      className="text-caption text-text-subtle flex h-6 min-w-0 items-center gap-2"
      data-testid="git-succeeded"
    >
      <CheckIcon size={12} className="text-text-faint shrink-0" />
      <SummaryLine summary={summary} />
    </div>
  );
};

/** `own`: the user's shell command (`!`), in their lane on the prompt's fill, not an agent's well. */
export const Command = ({
  item,
  hue,
  own = false,
}: {
  readonly item: CommandView;
  readonly hue: Hue;
  readonly own?: boolean;
}) => {
  const { line: shown, running, failed, hasOutput, open, toggle, hover } = useFold(item);
  // Always, so a long command can be read whole even with no output.
  const canFold = !running;
  const textRef = useRef<HTMLSpanElement>(null);

  const withCard = (trigger: ReactElement) => (
    <CommandCard command={item.command} status={commandLabel(shown)} line={textRef} disabled={open}>
      {trigger}
    </CommandCard>
  );

  const line = (
    <Line
      item={item}
      line={shown}
      hue={hue}
      open={open}
      canFold={canFold}
      sigil={own ? "!" : "$"}
      textRef={textRef}
      card={canFold || item.command.trim() === "" ? null : withCard}
    />
  );

  const well = (
    <div
      className={cn(own ? OWN : WELL, "group/command flex flex-col overflow-clip")}
      data-testid="command"
      data-menu-command={item.id}
      data-folded={canFold && !open ? "" : undefined}
      {...hover}
    >
      {canFold ? (
        withCard(
          <button
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className="min-h-row gap-row-x hover:bg-fill-hover flex cursor-default items-center px-3 text-left"
          >
            {line}
          </button>
        )
      ) : (
        <div className="min-h-row gap-row-x flex items-center px-3">
          {line}
          <BackgroundAction itemId={item.id} />
        </div>
      )}
      {hasOutput && open ? (
        <Output output={item.output} cwd={item.cwd} newlines={item.outputNewlines} />
      ) : null}
      {!hasOutput && open ? (
        <p className="text-caption text-text-subtle border-hairline border-t px-3 py-1.5">
          No output
        </p>
      ) : null}
    </div>
  );

  // Done and successful, a git command reads in its run's summary instead (`model/runs.ts`).
  return failed ? (
    <div className="flex flex-col gap-1">
      <GitSucceeded item={item} />
      {well}
    </div>
  ) : (
    well
  );
};
