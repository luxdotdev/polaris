/**
 * One Vulnerability (Paper V1, V2, V4): Severity, evidence and status badges, the title and
 * description, its actions, an agent's proposal, evidence, locations, who found it, and its fix
 * or history. Dismiss and Reopen go through the user's own connection (`useDismissal`).
 */
import type { SessionId, Sweep, Vulnerability, VulnerabilityBookKey } from "@polaris/protocol";
import { Predicate } from "effect";
import { Badge, Button, SeverityBadge } from "@polaris/ui";
import { useState } from "react";
import { commandShortcut } from "../../../../../shared/keymap.ts";
import type { CheckoutName } from "../../model/books.ts";
import { AlertView, type ControlView, detailActionViewOf } from "../../model/changes.ts";
import { locationLabel } from "../../model/copy.ts";
import type { VulnerabilitiesAt } from "../../model/feed.ts";
import { Kicker } from "../bits.tsx";
import { CheckoutLabel } from "../Checkout.tsx";
import { PreExistingLabel } from "../PreExistingLabel.tsx";
import { Credits } from "./Credits.tsx";
import { DismissedNote, DismissMenu, ProposalCard, useProposer } from "./Dismiss.tsx";
import { Evidence } from "./Evidence.tsx";
import { FixSection, HistorySection } from "./Fix.tsx";
import { type RecordChanges, useRecordChanges } from "./useChanges.ts";
import { hasClientCapability } from "../../../bridge.ts";

const STATUS = { open: "Open", fixed: "Fixed", dismissed: "Dismissed" } as const;

export interface DetailProps {
  readonly at: VulnerabilitiesAt;
  readonly v: Vulnerability;
  readonly sweeps: ReadonlyArray<Sweep>;
  /** The record's Host is away: Dismiss, Reopen and a proposal's accept are unavailable. */
  readonly hostAway: boolean;
  /** The record's home book (ADR 0146), where dismiss and reopen go; null on an older Daemon. */
  readonly home: VulnerabilityBookKey | null;
  readonly checkout: CheckoutName | null;
  readonly onOpenSession: (sessionId: SessionId) => void;
  readonly onOpenSweep: (sweep: Sweep) => void;
  readonly onOpenLocation: (path: string, line: number | null) => void;
}

const Locations = ({ v, onOpenLocation }: Pick<DetailProps, "v" | "onOpenLocation">) => (
  <section className="flex flex-col gap-1" aria-label="Locations">
    <Kicker>Locations · {v.locations.length}</Kicker>
    <ul className="flex flex-col">
      {v.locations.map((location) => (
        <li key={locationLabel(location)} className="flex h-7 items-center">
          {Predicate.isTagged(location, "Code") && hasClientCapability("editor") ? (
            <button
              type="button"
              onClick={() => onOpenLocation(location.path, location.lines?.start ?? null)}
              className="text-code-inline text-text-default hover:text-text-strong cursor-default truncate font-mono"
            >
              {locationLabel(location)}
            </button>
          ) : (
            <span className="text-code-inline text-text-default truncate font-mono">
              {locationLabel(location)}
            </span>
          )}
        </li>
      ))}
    </ul>
  </section>
);

const Prose = ({ title, text }: { readonly title: string; readonly text: string | null }) =>
  text === null || text === "" ? null : (
    <section className="flex flex-col gap-1" aria-label={title}>
      <Kicker>{title}</Kicker>
      <p className="text-body text-text-default">{text}</p>
    </section>
  );

const Actions = ({
  at,
  v,
  sweeps,
  changes,
  dismiss,
  menuError,
  onOpenSession,
  onOpenLocation,
  menuOpen,
  onMenuOpenChange,
}: DetailProps & {
  readonly changes: RecordChanges;
  readonly dismiss: ControlView;
  readonly menuError: string | null;
  readonly menuOpen: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
}) => {
  const fix = v.fixes.at(-1);
  const code = v.locations.find((l) => Predicate.isTagged(l, "Code"));
  const proposer = useProposer(at.hostKey, v.proposedDismissal?.sessionId ?? null, sweeps).name;

  return (
    <div className="flex items-center gap-2">
      {v.status === "open" && fix !== undefined ? (
        <Button variant="primary" onClick={() => onOpenSession(fix.sessionId)}>
          Open the fix session
        </Button>
      ) : null}
      {dismiss === "hidden" ? null : (
        <DismissMenu
          open={menuOpen}
          onOpenChange={onMenuOpenChange}
          proposal={v.proposedDismissal}
          proposer={v.proposedDismissal === null ? null : proposer}
          control={dismiss}
          error={menuError}
          onDismiss={changes.dismiss}
        />
      )}
      {code === undefined ||
      !Predicate.isTagged(code, "Code") ||
      !hasClientCapability("editor") ? null : (
        <button
          type="button"
          onClick={() => onOpenLocation(code.path, code.lines?.start ?? null)}
          className="text-caption text-text-subtle hover:text-text-default ml-auto cursor-default"
        >
          {`Open in Edit ${commandShortcut("view.edit")}`}
        </button>
      )}
    </div>
  );
};

export const Detail = (props: DetailProps) => {
  const { at, v, sweeps } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const changes = useRecordChanges(at, v.id, props.home);

  const action = detailActionViewOf({
    state: changes.state,
    failure: changes.failure,
    status: v.status,
    hasProposal: v.proposedDismissal !== null,
    menuOpen,
    hostAway: props.hostAway,
  });

  const menuError = AlertView.$match(action.alert, {
    None: () => null,
    InMenu: ({ message }) => message,
    UnderActions: () => null,
  });

  const onMenuOpenChange = (open: boolean) => {
    if (open) changes.clearError();
    setMenuOpen(open);
  };

  return (
    <article
      aria-label={v.title}
      data-testid="vulnerability-detail"
      className="gap-section py-panel flex min-h-0 flex-1 flex-col overflow-y-auto px-[calc(var(--spacing-panel)+4px)]"
    >
      <header className="flex flex-col gap-2">
        <div className="flex items-center gap-1.5">
          <SeverityBadge severity={v.severity} />
          <Badge>{v.evidence._tag}</Badge>
          <Badge>{STATUS[v.status]}</Badge>
          {v.preExisting === true ? <PreExistingLabel /> : null}
          {props.checkout === null ? null : (
            <span className="text-caption text-text-subtle ml-2 flex min-w-0 items-center gap-1">
              in <CheckoutLabel checkout={props.checkout} />
            </span>
          )}
          <span className="text-micro text-text-subtle ml-auto shrink-0 font-mono">
            {v.cwe === null ? v.id : `${v.cwe} · ${v.id}`}
          </span>
        </div>
        <h2 className="text-title text-text-strong">{v.title}</h2>
        <p className="text-body text-text-default">{v.description}</p>
      </header>
      <Actions
        {...props}
        changes={changes}
        dismiss={action.dismiss}
        menuError={menuError}
        menuOpen={menuOpen}
        onMenuOpenChange={onMenuOpenChange}
      />
      {AlertView.$match(action.alert, {
        None: () => null,
        InMenu: () => null,
        UnderActions: ({ message }) => (
          <p role="alert" className="text-caption text-failed-text">
            {message}
          </p>
        ),
      })}
      {action.acceptProposal === "hidden" || v.proposedDismissal === null ? null : (
        <ProposalCard
          hostKey={at.hostKey}
          proposal={v.proposedDismissal}
          sweeps={sweeps}
          control={action.acceptProposal}
          onAccept={() => {
            const p = v.proposedDismissal;

            if (p !== null) void changes.dismiss(p.reason, p.note === "" ? null : p.note);
          }}
          onAnotherReason={() => onMenuOpenChange(true)}
        />
      )}
      {action.reopen === "hidden" ? null : (
        <DismissedNote
          hostKey={at.hostKey}
          v={v}
          sweeps={sweeps}
          control={action.reopen}
          onReopen={() => void changes.reopen()}
        />
      )}
      {v.status === "open" && v.lastLeadDismissal === undefined ? null : (
        <HistorySection v={v} sweeps={sweeps} />
      )}
      <Evidence v={v} onOpenSession={props.onOpenSession} />
      {Predicate.isTagged(v.evidence, "Proved") ? (
        <Prose title="Attack" text={v.attackScenario} />
      ) : null}
      <Locations v={v} onOpenLocation={props.onOpenLocation} />
      <Credits v={v} sweeps={sweeps} onOpenSweep={props.onOpenSweep} />
      <Prose title="Suggested fix" text={v.suggestedFix} />
      <FixSection hostKey={at.hostKey} v={v} onOpenSession={props.onOpenSession} />
    </article>
  );
};
