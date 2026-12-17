/**
 * The Risk Summary card in the risk panel (Paper X-G; DESIGN.md, Review): the Starlight
 * reviewer tile with what ran and Rerun, the readout well, the findings ranked by Severity
 * then confidence with Critical on top, the collapsed Dismissed and Resolved groups and
 * notes; comments without a line follow. While the Reviewer chats, its conversation stands
 * in for the findings. The composer, Walkthrough and status line are its foot (`RiskFooter`).
 */
import {
  Button,
  ChevronLeftIcon,
  Dither,
  EmptyState,
  KICKER,
  PixelPolarisIcon,
  Tile,
} from "@polaris/ui";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { useStore } from "zustand";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import { setChatting } from "../data/ui.ts";
import { Conversation, reviewerName } from "./AskReviewer.tsx";
import { Readout } from "./Readout.tsx";
import { isWindowsHost } from "../../../shell/hostPlatform.ts";
import { CommentsSection, CommentsSync, FeedbackCard } from "../../comments/index.ts";
import {
  emptySurface,
  type ReviewSlotProps,
  subjectKey as keyOf,
  surfaceStore,
} from "../../review/index.ts";
import { AlsoReviewed } from "../../review/overview/index.ts";
import { useRiskRequest } from "../data/request.ts";
import { runRiskSummary, useRiskSummary } from "../data/riskStore.ts";
import {
  captionOf,
  type Finding,
  groupFindings,
  notesOf,
  rerunLabel,
  type Summary,
} from "../model/summary.ts";
import { FindingItem } from "./FindingItem.tsx";
import { RiskPanel, waitCaption } from "./panelView.ts";
import { useRiskPanel } from "./useRiskPanel.ts";
import { hasClientCapability } from "../../bridge.ts";

/** A fresh "1m ago" every minute while a summary is open. */
const useNow = () => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);

    return () => clearInterval(timer);
  }, []);

  return now;
};

const Header = ({
  caption,
  running,
  rerun,
}: {
  readonly caption: string;
  readonly running: boolean;
  readonly rerun: { readonly label: string; readonly run: () => void } | null;
}) => (
  <div className="gap-row-x flex items-center">
    <Tile hue="starlight" size={32}>
      <PixelPolarisIcon size={16} />
    </Tile>
    <div className="flex min-w-0 flex-1 flex-col gap-px">
      <span className="text-heading-sm text-text-strong font-medium">Risk summary</span>
      <span
        className="text-caption text-text-subtle gap-gap flex items-center"
        data-testid="risk-caption"
      >
        {running && <Dither hue="starlight" size={12} moving />}
        <span className="line-clamp-2">{caption}</span>
      </span>
    </div>
    {rerun !== null && (
      <Button size="xs" variant="ghost" data-testid="risk-rerun" onClick={rerun.run}>
        {rerun.label}
      </Button>
    )}
  </div>
);

const Group = ({
  label,
  findings,
  render,
}: {
  readonly label: string;
  readonly findings: ReadonlyArray<Finding>;
  readonly render: (f: Finding) => React.ReactNode;
}) => {
  const [open, setOpen] = useState(false);

  if (findings.length === 0) return null;

  return (
    <div className="flex flex-col gap-0.5" data-testid="risk-group" data-group={label}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="text-caption text-text-subtle hover:text-text-default flex h-7 cursor-default items-center px-3"
      >
        {open ? "Hide" : "Show"} {label.toLowerCase()} · {findings.length}
      </button>
      {open && findings.map(render)}
    </div>
  );
};

const Findings = ({
  subjectKey,
  hostKey,
  summary,
  after,
}: {
  readonly subjectKey: string;
  readonly hostKey: string;
  readonly summary: Summary;
  /** Over the findings: a review bot's verdict ("Also reviewed by Suzuka"). */
  readonly after?: ReactNode;
}) => {
  const selected = useStore(surfaceStore, (s) => (s[subjectKey] ?? emptySurface).selectedFinding);
  const windowsHost = useApp((s) => isWindowsHost(s.hosts.find((h) => h.key === hostKey)));
  const groups = groupFindings(summary.findings);

  const item = (finding: Finding) => (
    <FindingItem
      key={finding.id}
      subjectKey={subjectKey}
      hostKey={hostKey}
      summary={summary}
      finding={finding}
      selected={selected === finding.id}
    />
  );

  return (
    <>
      {after !== undefined && <div className="px-panel">{after}</div>}
      <div className="px-gap flex flex-col gap-0.5 pt-3" data-testid="risk-findings">
        {groups.listed.length === 0 && summary.status !== "running" && (
          <EmptyState
            className="py-6"
            icon={<PixelPolarisIcon size={24} />}
            title="Nothing flagged"
            fact="That isn’t a sign-off: read the diff before you approve"
          />
        )}
        {groups.listed.map((finding, i) => (
          <Fragment key={finding.id}>
            {i > 0 && groups.listed[i - 1]?.severity !== finding.severity && (
              <div aria-hidden className="bg-hairline mx-3 my-1 h-px" />
            )}
            {item(finding)}
          </Fragment>
        ))}
        <Group label="Dismissed" findings={groups.dismissed} render={item} />
        <Group label="Resolved" findings={groups.resolved} render={item} />
      </div>
      <div className="px-panel flex flex-col gap-1 pt-2">
        {notesOf(summary, windowsHost).map((note) => (
          <p key={note} className="text-caption text-text-subtle" data-testid="risk-note">
            {note}
          </p>
        ))}
      </div>
    </>
  );
};

/** While chatting: back to the findings, the open criticals, and who is being asked. */
const ChatHeader = ({
  subjectKey,
  summary,
}: {
  readonly subjectKey: string;
  readonly summary: Summary;
}) => {
  const critical = groupFindings(summary.findings).listed.filter(
    (f) => f.severity === "critical" && f.status === "open"
  ).length;

  return (
    <div
      className="px-panel flex shrink-0 flex-col gap-2.5 pt-3 pb-3"
      data-testid="risk-chat-header"
    >
      <div className="flex items-center">
        <Button
          size="xs"
          variant="secondary"
          className="gap-1 rounded-full"
          data-testid="risk-back-to-findings"
          onClick={() => setChatting(subjectKey, false)}
        >
          <ChevronLeftIcon size={10} />
          Findings
        </Button>
        <span className="flex-1" />
        {critical > 0 && (
          <span className={KICKER} style={{ color: "var(--color-severity-critical-text)" }}>
            {critical} critical open
          </span>
        )}
      </div>
      <div className="gap-gap flex items-center">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{
            background:
              summary.reviewer === null
                ? "var(--color-starlight)"
                : `var(--color-harness-${summary.reviewer.harness})`,
          }}
        />
        <span className="text-heading-sm text-text-strong font-medium">
          Asking {reviewerName(summary)}
        </span>
        <span className="text-caption text-text-subtle">· Risk summary</span>
      </div>
    </div>
  );
};

const Outdated = ({ host }: { readonly host: string }) => {
  const { openSettings } = useShellActions();

  return (
    <p className="text-caption text-text-subtle px-panel pt-3" data-testid="risk-outdated">
      Risk summaries need a newer daemon on {host}
      {hasClientCapability("machines") ? (
        <>
          {" "}
          ·{" "}
          <button
            type="button"
            onClick={() => openSettings("hosts")}
            className="text-text-default cursor-default hover:underline"
          >
            Upgrade daemon
          </button>
        </>
      ) : null}
    </p>
  );
};

/** The card's header for every view but the conversation, with Rerun where one can run. */
const PanelHeader = ({
  view,
  rerun,
}: {
  readonly view: RiskPanel;
  readonly rerun: (() => void) | null;
}) => {
  const now = useNow();

  const head = RiskPanel.$match(view, {
    Outdated: () => ({ caption: "Needs a newer daemon", running: false, again: null }),
    Waiting: ({ cause }) => ({ caption: waitCaption(cause), running: false, again: null }),
    Starting: () => ({ caption: "Starting…", running: true, again: null }),
    Failed: ({ message }) => ({
      caption: `Couldn’t start: ${message}`,
      running: false,
      again: rerunLabel(null),
    }),
    Findings: ({ summary }) => ({
      caption: captionOf(summary, now),
      running: summary.status === "running",
      again: summary.status === "running" ? null : rerunLabel(summary),
    }),
    Chatting: () => ({ caption: "", running: false, again: null }),
  });

  return (
    <div className="px-panel shrink-0 pt-4 pb-3">
      <Header
        caption={head.caption}
        running={head.running}
        rerun={head.again === null || rerun === null ? null : { label: head.again, run: rerun }}
      />
    </div>
  );
};

const Body = ({
  view,
  host,
  props,
}: {
  readonly view: RiskPanel;
  readonly host: string;
  readonly props: ReviewSlotProps;
}) => {
  const key = keyOf(props.subject);

  return RiskPanel.$match(view, {
    Outdated: () => <Outdated host={host} />,
    Waiting: () => null,
    Starting: () => null,
    Failed: () => null,
    Findings: ({ hostKey, summary }) => (
      <Findings
        subjectKey={key}
        hostKey={hostKey}
        summary={summary}
        after={<AlsoReviewed subject={props.subject} />}
      />
    ),
    Chatting: ({ hostKey, summary }) => (
      <Conversation subjectKey={key} hostKey={hostKey} summary={summary} />
    ),
  });
};

export const RiskColumnSlot = (props: ReviewSlotProps) => {
  const request = useRiskRequest(props);
  const { key, view, host } = useRiskPanel(props);
  const chatting = RiskPanel.$is("Chatting")(view);

  useRiskSummary(key, request);

  const rerun = request === null ? null : () => void runRiskSummary(key, request, true);

  // The header and readout stay put; only the findings (or the conversation) scroll.
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="risk-summary"
      data-state={view._tag}
      data-chatting={chatting ? "" : undefined}
    >
      <CommentsSync {...props} />
      {RiskPanel.$is("Chatting")(view) ? (
        <ChatHeader subjectKey={key} summary={view.summary} />
      ) : (
        <PanelHeader view={view} rerun={rerun} />
      )}
      {RiskPanel.$is("Findings")(view) && (
        <Readout tally={groupFindings(view.summary.findings).tally} />
      )}
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto" data-testid="risk-scroll">
        <Body view={view} host={host} props={props} />
        {!chatting && props.subject.kind === "pull" && <CommentsSection subjectKey={key} />}
      </div>
      {props.subject.kind === "session" && (
        <div className="shrink-0">
          <FeedbackCard subjectKey={key} />
        </div>
      )}
    </div>
  );
};
