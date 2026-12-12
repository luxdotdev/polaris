/**
 * The user or a constellation's lead dismisses; only the user reopens (ADR 0146). The menu asks why
 * with GitHub's four reasons and wants a note with Mitigated. An agent's proposal is a neutral
 * card the user accepts or answers with another reason; a lead's dismissal carries its stamp.
 */
import {
  DISMISSAL_REASON_LABELS,
  type DismissalProposal,
  type DismissalReason,
  type SessionId,
  type Sweep,
  type Vulnerability,
  type WorkspaceId,
} from "@polaris/protocol";
import {
  Button,
  ChevronDownIcon,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
} from "@polaris/ui";
import { useState } from "react";
import { useApp } from "../../../../shell/hooks.ts";
import type { ControlView } from "../../model/changes.ts";
import { constellationNameIn } from "../../model/books.ts";
import { dismisserOf, sweepLabel } from "../../model/copy.ts";
import { useListing } from "../../model/store.ts";
import { Age, Hue, Runner } from "../bits.tsx";

const REASONS: ReadonlyArray<{ readonly value: DismissalReason; readonly hint: string }> = [
  { value: "false-positive", hint: "The code doesn’t do what the sweep says." },
  { value: "wont-fix", hint: "It’s real, and you accept the risk." },
  { value: "used-in-tests", hint: "Only test code reaches it." },
  { value: "mitigated", hint: "Something else stops it. Say what." },
];

/** Mitigated needs the note that says what stops it. */
export const needsNote = (reason: DismissalReason) => reason === "mitigated";

/** "S3", the proposing session's title, or "An agent" ("an agent" mid-sentence). */
export const useProposer = (
  hostKey: string,
  sessionId: SessionId | null,
  sweeps: ReadonlyArray<Sweep>
) => {
  const title = useApp((s) =>
    sessionId === null ? undefined : s.hostModels[hostKey]?.sessions.get(sessionId)?.session.title
  );

  const sweep = sessionId === null ? undefined : sweeps.find((s) => s.sessionId === sessionId);

  const name = sweep === undefined ? title : sweepLabel(sweep.id);

  // `inSentence` is for the middle of a sentence, where "an agent" stays lowercase.
  return { name: name ?? "An agent", inSentence: name ?? "an agent", sweep };
};

export type Dismiss = (reason: DismissalReason, note: string | null) => Promise<boolean>;

const ReasonOption = ({
  reason,
  hint,
  checked,
  proposedBy,
  onPick,
}: {
  readonly reason: DismissalReason;
  readonly hint: string;
  readonly checked: boolean;
  readonly proposedBy: string | null;
  readonly onPick: () => void;
}) => (
  <label
    aria-label={DISMISSAL_REASON_LABELS[reason]}
    className={cn(
      "hover:bg-fill-hover flex cursor-default gap-2.5 rounded-[10px] px-2.5 py-2",
      checked && "bg-fill-selected"
    )}
  >
    <input
      type="radio"
      name="dismiss-reason"
      value={reason}
      checked={checked}
      onChange={onPick}
      className="accent-text-strong mt-[3px]"
    />
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-body text-text-strong">
        {DISMISSAL_REASON_LABELS[reason]}
        {proposedBy === null ? null : (
          <span className="text-micro text-text-subtle ml-2 font-normal">
            {proposedBy} proposed
          </span>
        )}
      </span>
      <span className="text-caption text-text-subtle">{hint}</span>
    </span>
  </label>
);

export const DismissMenu = ({
  open,
  onOpenChange,
  proposal,
  proposer,
  control,
  error,
  onDismiss,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly proposal: DismissalProposal | null;
  readonly proposer: string | null;
  readonly control: ControlView;
  readonly error: string | null;
  readonly onDismiss: Dismiss;
}) => {
  const [reason, setReason] = useState<DismissalReason | null>(null);
  const [note, setNote] = useState("");
  const missingNote = reason !== null && needsNote(reason) && note.trim() === "";
  const pending = control === "pending";

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setReason(null);
      setNote("");
    }

    onOpenChange(next);
  };

  const submit = async () => {
    if (reason === null || missingNote || control !== "ready") return;
    const ok = await onDismiss(reason, note.trim() === "" ? null : note.trim());

    if (ok) handleOpenChange(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          data-testid="vulnerability-dismiss"
          disabled={control === "unavailable" || (pending && !open)}
        >
          {pending && !open ? "Dismissing…" : "Dismiss"}
          <ChevronDownIcon size={12} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[350px] p-1.5"
        data-testid="vulnerability-dismiss-menu"
      >
        <div className="flex flex-col gap-0.5 px-2.5 pt-2 pb-1.5">
          <h2 className="text-body text-text-strong font-medium">Why dismiss it?</h2>
          <p className="text-caption text-text-subtle">
            Moves to Dismissed; you can reopen it anytime.
          </p>
        </div>
        <div role="radiogroup" aria-label="Reason" className="flex flex-col gap-0.5">
          {REASONS.map((r) => (
            <ReasonOption
              key={r.value}
              reason={r.value}
              hint={r.hint}
              checked={reason === r.value}
              proposedBy={proposal?.reason === r.value ? proposer : null}
              onPick={() => setReason(r.value)}
            />
          ))}
        </div>
        {reason === null ? null : (
          <div className="px-2.5 pt-1.5">
            <Textarea
              aria-label={needsNote(reason) ? "What stops it" : "Note"}
              data-testid="vulnerability-dismiss-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={needsNote(reason) ? "What stops it" : "A note, if you want one"}
              rows={2}
            />
          </div>
        )}
        {error === null ? null : (
          <p role="alert" className="text-caption text-failed-text px-2.5 pt-1.5">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 px-2.5 pt-2.5 pb-1.5">
          <Button variant="ghost" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            data-testid="vulnerability-dismiss-confirm"
            disabled={reason === null || missingNote || control !== "ready"}
            onClick={() => void submit()}
          >
            {pending
              ? "Dismissing…"
              : reason === null
                ? "Dismiss"
                : `Dismiss as ${DISMISSAL_REASON_LABELS[reason]}`}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};

/** An agent's proposal, waiting on the user: neutral, never Needs You. */
export const ProposalCard = ({
  hostKey,
  proposal,
  sweeps,
  control,
  onAccept,
  onAnotherReason,
}: {
  readonly hostKey: string;
  readonly proposal: DismissalProposal;
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly control: ControlView;
  readonly onAccept: () => void;
  readonly onAnotherReason: () => void;
}) => {
  const { name, sweep } = useProposer(hostKey, proposal.sessionId, sweeps);
  const label = DISMISSAL_REASON_LABELS[proposal.reason];

  return (
    <section
      aria-label="Proposed dismissal"
      data-testid="vulnerability-proposal"
      className="rounded-card border-hairline flex flex-col gap-2 border px-3.5 py-3"
    >
      <div className="flex items-center gap-2">
        <Hue harness={sweep?.harness ?? null} />
        <p className="text-body text-text-strong min-w-0 flex-1 truncate">
          {name} proposes dismissing it as {label}
        </p>
        <Age at={proposal.at} />
      </div>
      {proposal.note === "" ? null : (
        <p className="text-body text-text-default pl-4">“{proposal.note}”</p>
      )}
      <div className="flex gap-2 pl-4">
        <Button
          variant="primary"
          size="sm"
          data-testid="vulnerability-proposal-accept"
          disabled={control !== "ready"}
          onClick={onAccept}
        >
          {control === "pending" ? "Dismissing…" : `Dismiss as ${label}`}
        </Button>
        <Button variant="ghost" size="sm" disabled={control !== "ready"} onClick={onAnotherReason}>
          Another reason
        </Button>
      </div>
    </section>
  );
};

/** The Lead's Constellation by name: from the book listing, else the Host's Constellations. */
const useLeadsConstellation = (
  hostKey: string,
  workspaceId: WorkspaceId,
  constellationId: string
) => {
  const listed = constellationNameIn(useListing({ hostKey, workspaceId }), constellationId);

  const known = useApp(
    (s) =>
      s.constellations[hostKey]?.listed.get(constellationId)?.name ??
      s.constellations[hostKey]?.byId.get(constellationId)?.constellation.name ??
      null
  );

  return listed ?? known;
};

/** Who dismissed: "The lead of Harden sign-in", or "A constellation’s lead" when unnamed. */
export const leadSubject = (constellation: string | null) =>
  constellation === null ? "A constellation’s lead" : `The lead of ${constellation}`;

/** A Lead's own dismissal (ADR 0146): its runner, its Constellation, whose proposal it acted on. */
const LeadStamp = ({
  hostKey,
  v,
  sweeps,
}: {
  readonly hostKey: string;
  readonly v: Vulnerability;
  readonly sweeps: ReadonlyArray<Sweep>;
}) => {
  const lead = v.dismissal?.lead ?? null;

  const proposer = useProposer(hostKey, lead?.proposedBy ?? null, sweeps).inSentence;

  const constellation = useLeadsConstellation(
    hostKey,
    v.workspaceId,
    lead?.lead.constellationId ?? ""
  );

  if (lead === null) return null;
  const subject = leadSubject(constellation);

  return (
    <div className="flex flex-col gap-1" data-testid="vulnerability-lead-dismissal">
      <Runner harness={lead.lead.harness} model={lead.lead.model} />
      <p className="text-caption text-text-subtle">
        {lead.proposedBy === null
          ? `${subject} dismissed it on its own.`
          : `${subject} dismissed it on ${proposer}’s proposal.`}{" "}
        Reopen it and only you can dismiss it again.
      </p>
    </div>
  );
};

/** A Dismissed record: why, by whom, and Reopen. */
export const DismissedNote = ({
  hostKey,
  v,
  sweeps,
  control,
  onReopen,
}: {
  readonly hostKey: string;
  readonly v: Vulnerability;
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly control: ControlView;
  readonly onReopen: () => void;
}) =>
  v.dismissal === null ? null : (
    <section
      aria-label="Dismissed"
      data-testid="vulnerability-dismissed"
      className="rounded-card border-hairline bg-surface-sunken flex flex-col gap-1.5 border px-3.5 py-3"
    >
      <div className="flex items-center gap-2">
        <p className="text-body text-text-strong min-w-0 flex-1">
          Dismissed as {DISMISSAL_REASON_LABELS[v.dismissal.reason]} {dismisserOf(v.dismissal)}
        </p>
        <Age at={v.dismissal.at} />
      </div>
      {v.dismissal.note === null ? null : (
        <p className="text-caption text-text-subtle">{v.dismissal.note}</p>
      )}
      <LeadStamp hostKey={hostKey} v={v} sweeps={sweeps} />
      <Button
        size="sm"
        className="self-start"
        data-testid="vulnerability-reopen"
        disabled={control !== "ready"}
        onClick={onReopen}
      >
        {control === "pending" ? "Reopening…" : "Reopen"}
      </Button>
    </section>
  );
