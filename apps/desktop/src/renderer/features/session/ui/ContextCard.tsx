/**
 * The Session context card (Paper X-F 02, DESIGN.md Session context card, redesigned): the
 * header's "Context 62%" opens an instrument card of what fills the window, what each category
 * holds, the prompt cache, the latest compaction and "Compact now".
 */
import {
  Button,
  type CssVars,
  HoverCard,
  HoverCardTrigger,
  harnessHue,
  hueVar,
  InstrumentHoverCardContent,
} from "@polaris/ui";
import { answered, answerFor, type Answered } from "@polaris/view-state";
import { Option } from "effect";
import {
  type FocusEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { SessionData } from "../../../store/plain.ts";
import { age } from "../../../shell/copy.ts";
import { useNow } from "../../../shell/useNow.ts";
import { polaris } from "../../bridge.ts";
import { useHarnessCommands } from "../../composer/index.ts";
import { modelLabel, useHarnessModels } from "../../harness/index.ts";
import { hasCapability, useHost, useSession } from "../hooks.ts";
import {
  compactionLine,
  type ContextCard as Card,
  contextCard,
  sessionSpend,
  type SessionSpend,
} from "../model/context.ts";
import { queuedOutgoing } from "../model/outbox.ts";
import { ContentsWell, UsageWell, useContextFocus } from "./contextWells.tsx";
import { useContextOpen } from "./contextOpen.ts";
import { turnNumber } from "../model/turnGroups.ts";
import { patchSessionUi, uiKey } from "../state.ts";

export interface ContextReadoutProps {
  readonly hostKey: string;
  readonly session: SessionData;
  /** The header's text: "Context 62%", "Context 84k". */
  readonly label: string;
  readonly detail: string;
  /** The Turn the count is as of (the latest). */
  readonly turnNumber: number | null;
  /** What the trigger shows instead of the label (the composer's ring chip). */
  readonly children?: ReactNode;
  readonly triggerClassName?: string;
}

/**
 * The session's Usage since it started, asked again each time `asked` moves (the card opens);
 * null before the first answer for this session, after a failed ask, or where the Host doesn't
 * report it.
 */
const useSessionSpend = (hostKey: string, session: SessionData, asked: number) => {
  const reports = hasCapability(useHost(hostKey), "usage");
  const input = { hostKey, sessionId: session.id };
  const [spend, setSpend] = useState<Answered<typeof input, SessionSpend | null> | null>(null);

  useEffect(() => {
    if (asked === 0 || !reports) return undefined;
    let live = true;
    const asking = { hostKey, sessionId: session.id };

    const fail = () => {
      if (live) setSpend(answered(asking, null));
    };

    void polaris()
      .request("usage.query", {
        hostKey,
        from: session.createdAt,
        to: new Date().toISOString(),
        harness: null,
        sessionId: session.id,
      })
      .then((result) => {
        if (!live) return;

        if (!result.ok) {
          fail();

          return;
        }

        const { report, estimates } = result.value;
        setSpend(
          answered(
            asking,
            sessionSpend(
              report.buckets.map((b, i) => ({
                tokens: b.tokens,
                reportedCost: b.reportedCost,
                estimate: estimates[i],
              }))
            )
          )
        );
      })
      .catch(fail);

    return () => {
      live = false;
    };
    // A new session's readout starts at `asked` 0: it waits for its own card to open.
  }, [asked, reports, hostKey, session.id, session.createdAt]);

  return Option.getOrNull(answerFor(spend, input));
};

/** The Harness's own `/compact`, when it lists one; queued so it never interrupts a Turn. */
export const useCompact = (hostKey: string, session: SessionData) => {
  const listed = hasCapability(useHost(hostKey), "harness.commands");
  const commands = useHarnessCommands(hostKey, session.harness, session.cwd, listed);

  const can =
    session.state !== "archived" &&
    commands.options.some((o) => o.sigil === "/" && o.name === "compact" && o.run !== "polaris");

  const compact = () =>
    patchSessionUi(uiKey(hostKey, session.id), (ui) => ({
      outbox: [...ui.outbox, queuedOutgoing("/compact", [])],
    }));

  return { can, compact, want: commands.want };
};

const Compacted = ({
  hostKey,
  session,
}: {
  readonly hostKey: string;
  readonly session: SessionData;
}) => {
  const now = useNow();
  const { turns } = useSession(hostKey, session.id);
  const compaction = session.lastCompaction;

  if (compaction === null) return null;
  const number = turnNumber(turns, compaction.turnId);
  const when = age(compaction.at, now);

  return (
    <div className="gap-gap flex shrink-0 items-center" data-testid="context-compaction">
      <CompactGlyph />
      <span className="text-caption text-text-default min-w-0 truncate">
        {compactionLine(compaction, number)}
      </span>
      <span className="flex-1" />
      <span className="text-caption text-text-subtle shrink-0">
        {when === "now" ? "just now" : `${when} ago`}
      </span>
    </div>
  );
};

const CompactGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden className="text-text-subtle shrink-0">
    <path
      d="M3 2.5h8M3 11.5h8M7 4v2.5M5.5 5L7 6.5L8.5 5M7 10V7.5M5.5 9L7 7.5L8.5 9"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const Notes = ({
  card,
  harness,
  compaction,
}: {
  readonly card: Card;
  readonly harness: string;
  readonly compaction: ReactNode;
}) => (
  <>
    {compaction}
    {card.window === null ? (
      <p className="text-caption text-text-subtle">Window size unknown.</p>
    ) : null}
    {card.totalsOnly && card.window !== null ? (
      <p className="text-caption text-text-subtle">Breakdown unavailable from {harness}.</p>
    ) : null}
    {card.nearlyFull ? (
      <p className="text-caption text-text-subtle">Summarizes earlier turns to free space.</p>
    ) : null}
  </>
);

const join = (parts: ReadonlyArray<string | null>) =>
  parts.filter((p): p is string => p !== null && p !== "").join(" · ");

export const ContextReadout = (props: ContextReadoutProps) => {
  const { hostKey, session, label, detail, turnNumber } = props;
  // Keyed by session: another session in this readout starts closed, with nothing asked.
  const openKey = `${useId()}/${hostKey}/${session.id}`;
  // Click or ↵ opens it at once and moves focus in; hover leaves focus where it was.
  const { open, focusIn, opens, hovered, clicked, closed } = useContextOpen(openKey);
  const content = useRef<HTMLDivElement | null>(null);
  const spend = useSessionSpend(hostKey, session, opens);
  const { can, compact, want } = useCompact(hostKey, session);
  const models = useHarnessModels(hostKey, session.harness, open);
  const usage = session.contextUsage;

  // On mount as well: the card's portal mounts after the open that asked for focus.
  const cardRef = useCallback(
    (element: HTMLDivElement | null) => {
      content.current = element;

      if (focusIn) element?.focus();
    },
    [focusIn]
  );

  // Focus moving into the card isn't leaving it; Radix closes a hover card on the trigger's blur.
  const within = (event: FocusEvent) =>
    event.relatedTarget instanceof Node && content.current?.contains(event.relatedTarget) === true;

  const card = usage === null ? null : contextCard(usage);
  const focus = useContextFocus(card);

  if (card === null) return null;
  const name = harnessHue(session.harness).name;
  const model = session.model === null ? null : modelLabel(models.models, session.model, null);
  const asOf = turnNumber === null ? null : `as of turn ${turnNumber}`;
  const full = card.percent === null ? null : `${card.percent}% full`;
  const hue: CssVars = { "--hue": hueVar(session.harness) };

  const usageWell = (
    <UsageWell
      key="usage"
      card={card}
      kicker={full === null && model === null ? [asOf ?? "", null] : [join([full, model]), asOf]}
      spend={spend}
      focus={focus}
      notes={
        <Notes
          card={card}
          harness={name}
          compaction={<Compacted hostKey={hostKey} session={session} />}
        />
      }
    />
  );

  return (
    <HoverCard
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          closed();

          return;
        }

        hovered();
      }}
    >
      <HoverCardTrigger asChild>
        <button
          type="button"
          className={
            props.triggerClassName ??
            "text-caption text-text-subtle hover:text-text-default tabular min-w-0 cursor-default truncate"
          }
          aria-label={`${label}: ${detail}`}
          aria-expanded={open}
          data-testid="session-context"
          onPointerEnter={() => want()}
          onFocus={() => want()}
          onBlur={(event) => {
            if (within(event)) event.preventDefault();
          }}
          onClick={() => {
            want();
            clicked();
          }}
        >
          {props.children ?? label}
        </button>
      </HoverCardTrigger>
      <InstrumentHoverCardContent
        align="end"
        style={hue}
        data-testid="context-card"
        tabIndex={-1}
        ref={cardRef}
        onBlur={(event) => {
          if (!within(event)) closed();
        }}
        className="outline-none"
        header={{ title: "Context", state: card.nearlyFull ? "nearly full" : undefined }}
        wells={
          focus.tab === null
            ? [usageWell]
            : [usageWell, <ContentsWell key="contents" card={card} focus={focus} />]
        }
        footer={{
          status: join([name, turnNumber === null ? null : `turn ${turnNumber}`, session.title]),
          action: can ? (
            <Button
              size="sm"
              className="rounded-full"
              data-testid="context-compact"
              onClick={() => {
                compact();
                closed();
              }}
            >
              Compact now
            </Button>
          ) : undefined,
        }}
      />
    </HoverCard>
  );
};
