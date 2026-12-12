/**
 * An agent row's content (`model/runs.ts`): one item, a folded tool run that
 * opens to its calls, or a Subagent where the Turn spawned it. A Subagent is
 * one row showing what it is doing while it works; it opens to its task, its
 * own transcript, grouped the same way, and its final report.
 */
import { CheckIcon, cn, DisclosureChevron, PixelFailedIcon } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { chooseCollapse, initialOpen } from "../model/collapse.ts";
import { formatElapsed } from "../model/format.ts";
import { summaryText } from "../model/gitClauses.ts";
import type { ItemView } from "../model/items.ts";
import type { Entry } from "../model/runs.ts";
import { feedStill, type SubagentCard } from "../model/subagents.ts";
import { useElapsed, useHostAway } from "../hooks.ts";
import { type Hue, Item, LiveMark, WELL } from "./items.tsx";
import { StillContext } from "./marks.tsx";
import { DesktopRunRow } from "./computerUse/DesktopRunRow.tsx";
import { LiveWell } from "./liveWell.tsx";
import { Markdown } from "./markdown/index.tsx";
import { useSessionTarget } from "./polarisTool/target.ts";
import { SummaryLine } from "./runSummary.tsx";
import { SourcesPill } from "./sources.tsx";
import { StopSubagent } from "./subagentStop.tsx";
import { SubagentByline } from "./subagentByline.tsx";
import { WithPolarisCard } from "./polarisCard.tsx";
import { polarisSource, subagentHarness, subagentName } from "../model/polarisSubagent.ts";

/** Open or closed, remembered per row across the virtualized list's unmounts. */
const useOpen = (key: string) => {
  const [open, setOpen] = useState(() => initialOpen(key));

  const toggle = () => {
    chooseCollapse(key, !open);
    setOpen(!open);
  };

  return [open, toggle] as const;
};

const Chevron = ({ open }: { readonly open: boolean }) => (
  <DisclosureChevron open={open} className="text-text-faint" />
);

export interface EntryContext {
  readonly hue: Hue;
  readonly onOpenDiff: () => void;
  /** Opens a file in the Changes panel; absent where Changes isn't beside it. */
  readonly onOpenFile?: ((path: string) => void) | undefined;
  /** Opens a Subagent in Output's Subagent tab, or at its report; absent where it shows there. */
  readonly onOpenSubagent?: (subagentId: string, at?: "report") => void;
  /** Draws a message the user sent; absent where the conversation's own rows draw them. */
  readonly renderUser?: ((item: UserItem) => ReactNode) | undefined;
}

export type UserItem = Extract<ItemView, { readonly kind: "user" }>;

type Context = EntryContext;

const Run = ({ entry, ctx }: { entry: Extract<Entry, { kind: "run" }>; ctx: Context }) => {
  const [open, toggle] = useOpen(`run:${entry.id}`);

  return (
    <div className="flex flex-col" data-testid="tool-run">
      {/* The toggle lies under the line, so the PR link inside it stays its own control. */}
      <div className="text-caption text-text-subtle hover:text-text-default relative flex h-6 max-w-full min-w-0 items-center gap-2 self-start">
        <button
          type="button"
          aria-expanded={open}
          aria-label={summaryText(entry.summary)}
          title={entry.memory === true ? summaryText(entry.summary) : undefined}
          onClick={toggle}
          className="focus-visible:outline-starlight absolute inset-0 cursor-default rounded-[4px] focus-visible:outline-2"
        />
        <CheckIcon size={12} className="text-text-faint pointer-events-none shrink-0" />
        <SummaryLine summary={entry.summary} />
        <span className="pointer-events-none flex shrink-0">
          <Chevron open={open} />
        </span>
      </div>
      {open ? (
        <div className="border-hairline mt-1 ml-1.5 flex flex-col gap-1.5 border-l pl-3.5">
          {entry.items.map((item) => (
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
    </div>
  );
};

const STATUS_LABEL = {
  working: "working",
  completed: "done",
  failed: "failed",
  interrupted: "stopped",
} as const;

const StatusMark = ({ card, hue }: { card: SubagentCard; hue: Hue }) => {
  switch (card.subagent.status) {
    case "working":
      return <LiveMark hue={hue} still={feedStill(card.feed)} />;
    case "completed":
      return <CheckIcon size={14} className="text-text-subtle shrink-0" />;
    case "failed":
    case "interrupted":
      return <PixelFailedIcon size={14} className="text-failed shrink-0" />;
  }
};

const Elapsed = ({ card }: { card: SubagentCard }) => {
  const { startedAt, endedAt, status } = card.subagent;
  const running = useElapsed(startedAt, status === "working" && !feedStill(card.feed));
  const ms = endedAt === null ? running : Date.parse(endedAt) - Date.parse(startedAt);

  return (
    <span className="text-caption text-text-subtle tabular shrink-0">{formatElapsed(ms)}</span>
  );
};

/** A Subagent's task, then its own entries; the inline card's body and Output's Subagent tab. */
export const SubagentTranscript = ({
  card,
  ctx,
  taskClamp = true,
  note,
}: {
  readonly card: SubagentCard;
  readonly ctx: Context;
  /** The inline card clamps a long task to four lines; the tab shows it whole. */
  readonly taskClamp?: boolean;
  /** What an empty transcript says, from Output's Subagent view (`subagentLive.ts`). */
  readonly note?: string;
}) => (
  <>
    {card.task === null ? null : (
      <p
        className={cn(
          "text-caption text-text-subtle border-hairline border-l-2 pl-3 whitespace-pre-wrap",
          taskClamp && "line-clamp-4"
        )}
      >
        {card.task}
      </p>
    )}
    {card.entries.map((entry) => (
      <EntryView key={entryId(entry)} entry={entry} ctx={ctx} />
    ))}
    {card.entries.length === 0 && card.report === null ? (
      <FeedNote card={card} note={note} />
    ) : null}
  </>
);

/** Why a transcript shows nothing: its feed still loading, its Host away, or nothing done yet. */
const FeedNote = ({
  card,
  note,
}: {
  readonly card: SubagentCard;
  readonly note?: string | undefined;
}) => {
  const target = useSessionTarget();
  const { away } = useHostAway(target?.hostKey ?? "");

  const own = { loading: "Loading its transcript", away, empty: null, live: null, stale: null }[
    card.feed ?? "live"
  ];

  return (
    <p className="text-caption text-text-subtle" data-testid="subagent-feed-note">
      {note ?? own ?? "Nothing yet"}
    </p>
  );
};

/** Its final report, once it has one. */
export const SubagentReport = ({
  card,
  className,
}: {
  readonly card: SubagentCard;
  readonly className?: string;
}) =>
  card.report === null ? null : (
    <div className={cn("text-body", className)} data-testid="subagent-report">
      <Markdown text={card.report} live={false} />
    </div>
  );

/** Open in Output while it works; Report once it has one, opening the tab at the report. */
const OpenAction = ({
  card,
  onOpen,
}: {
  card: SubagentCard;
  onOpen: Context["onOpenSubagent"];
}) => {
  if (onOpen === undefined) return null;
  const agent = subagentName(card.subagent);
  const report = card.subagent.status !== "working" && card.report !== null;

  return (
    <button
      type="button"
      onClick={() => (report ? onOpen(card.id, "report") : onOpen(card.id))}
      aria-label={report ? `Open ${agent}'s report in output` : `Open ${agent} in output`}
      data-testid="subagent-open"
      className="text-caption text-text-subtle hover:text-text-strong relative z-10 shrink-0 cursor-default rounded-full px-1.5 py-0.5"
    >
      {report ? "Report" : "Open"}
    </button>
  );
};

const Subagent = ({ card, ctx }: { card: SubagentCard; ctx: Context }) => {
  const [open, toggle] = useOpen(`subagent:${card.id}`);
  const { subagent } = card;
  const onOpen = ctx.onOpenSubagent;
  const target = useSessionTarget();
  const stoppable = target !== null && subagent.status === "working";
  const name = subagentName(subagent);
  const own = { ...ctx, hue: subagentHarness(subagent, ctx.hue) };

  return (
    <div
      className={cn(
        WELL,
        "flex flex-col overflow-clip",
        feedStill(card.feed) && "opacity-(--opacity-dimmed)"
      )}
      data-testid="subagent"
      data-status={subagent.status}
      data-feed={card.feed ?? "live"}
    >
      {/* The hover fill spans the header and its activity line; the button's ::after covers both. */}
      <div className="hover:bg-fill-hover relative flex flex-col" data-testid="subagent-head">
        <div className="flex min-w-0 items-center">
          <button
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className={cn(
              "h-row gap-row-x flex min-w-0 flex-1 cursor-default items-center pl-3 text-left after:absolute after:inset-0",
              onOpen === undefined && !stoppable && "pr-3"
            )}
          >
            <StatusMark card={card} hue={own.hue} />
            <span className="text-caption text-text-default shrink-0 font-medium">{name}</span>
            <span className="text-body text-text-subtle min-w-0 flex-1 truncate">
              {subagent.title}
            </span>
            <SubagentByline subagent={subagent} className="max-w-[35%]" />
            <Elapsed card={card} />
            {subagent.status === "working" ? null : (
              <span className="text-caption text-text-subtle shrink-0">
                {STATUS_LABEL[subagent.status]}
              </span>
            )}
            <Chevron open={open} />
          </button>
          {stoppable || onOpen !== undefined ? (
            <div className="mx-1.5 flex shrink-0 items-center">
              {stoppable ? (
                <StopSubagent
                  target={target}
                  subagentId={subagent.id}
                  label={name}
                  session={polarisSource(subagent)?.sessionId ?? null}
                />
              ) : null}
              <OpenAction card={card} onOpen={onOpen} />
            </div>
          ) : null}
        </div>
        {card.activity === null ? null : (
          <p
            className="text-caption text-text-subtle -mt-1.5 truncate px-3 pb-2 pl-[38px] font-mono"
            data-testid="subagent-activity"
          >
            {card.activity}
          </p>
        )}
      </div>
      {open ? (
        <div
          className="border-hairline flex flex-col gap-1.5 border-t px-3 py-2"
          data-testid="subagent-transcript"
        >
          <StillContext.Provider value={feedStill(card.feed)}>
            <SubagentTranscript card={card} ctx={own} />
          </StillContext.Provider>
          <SubagentReport card={card} className="border-hairline mt-1.5 border-t pt-2" />
        </div>
      ) : null}
    </div>
  );
};

/** A Polaris Subagent reads its own session for its transcript; a Harness's is already here. */
const SubagentEntry = ({ card, ctx }: { card: SubagentCard; ctx: Context }) => {
  const target = useSessionTarget();
  const session = polarisSource(card.subagent)?.sessionId;

  if (target === null || session === undefined) return <Subagent card={card} ctx={ctx} />;

  return (
    <WithPolarisCard hostKey={target.hostKey} session={session} card={card}>
      {(own) => <Subagent card={own} ctx={ctx} />}
    </WithPolarisCard>
  );
};

const entryId = (entry: Entry) => {
  switch (entry.kind) {
    case "item":
      return entry.item.id;
    case "run":
      return `run:${entry.id}`;
    case "desktop":
      return `desktop:${entry.id}`;
    case "subagent":
      return `subagent:${entry.card.id}`;
    case "sources":
      return `sources:${entry.id}`;
    case "well":
      return `well:${entry.well.id}`;
  }
};

export const EntryView = ({ entry, ctx }: { readonly entry: Entry; readonly ctx: Context }) => {
  switch (entry.kind) {
    case "item":
      if (entry.item.kind === "user" && ctx.renderUser !== undefined)
        return ctx.renderUser(entry.item);

      return (
        <Item
          item={entry.item}
          hue={ctx.hue}
          onOpenDiff={ctx.onOpenDiff}
          onOpenFile={ctx.onOpenFile}
        />
      );
    case "run":
      return <Run entry={entry} ctx={ctx} />;
    case "desktop":
      return (
        <DesktopRunRow
          id={entry.id}
          run={entry.run}
          items={entry.items}
          renderItem={(item) => (
            <Item
              item={item}
              hue={ctx.hue}
              onOpenDiff={ctx.onOpenDiff}
              onOpenFile={ctx.onOpenFile}
            />
          )}
        />
      );
    case "subagent":
      return <SubagentEntry card={entry.card} ctx={ctx} />;
    case "sources":
      return <SourcesPill sources={entry.sources} />;
    case "well":
      return <LiveWell well={entry.well} ctx={ctx} />;
  }
};
