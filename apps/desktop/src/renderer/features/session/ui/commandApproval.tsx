/**
 * A command, edit or tool Approval in the conversation: Approve, Always here unless the Host is
 * someone else's, Deny. Answerable before the asking Harness is known, on the needs-you tile.
 */
import {
  type ApprovalDecision,
  type ApprovalRequest,
  askedText,
  commandDetail,
  hiddenNote,
} from "@polaris/protocol";
import {
  ApprovalCard,
  ApprovalNote,
  Button,
  CodeWell,
  type Harness,
  harnessHue,
  PixelHandIcon,
  Tile,
} from "@polaris/ui";
import type { ReactNode } from "react";
import { Decisions } from "../../../commands.ts";
import { offersRemember } from "../../data/approval/decide.ts";
import { useOnSharedHost } from "../../sharing/index.ts";
import { approvalAsker } from "../model/polarisSubagent.ts";

interface CardProps {
  readonly title: string;
  readonly summary: string;
  readonly command: string;
  readonly note: string | null;
  readonly where: ReactNode;
  readonly onApprove: () => void;
  /** Null where Always here isn't offered. */
  readonly onAlwaysAllow: (() => void) | null;
  readonly onDeny: () => void;
}

/** ApprovalCard's layout on the needs-you tile, for an Approval whose Harness has no hue yet. */
const UnknownHarnessCard = ({ title, summary, command, note, where, ...answer }: CardProps) => (
  <div className="flex flex-col">
    <div className="flex gap-3 px-3.5 pt-3.5 pb-3">
      <Tile hue="needs-you" size={32}>
        <PixelHandIcon size={16} className="text-needs-you" />
      </Tile>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-label text-text-strong truncate">{title}</p>
        <p className="text-caption text-text-subtle truncate">{summary}</p>
      </div>
    </div>
    <div className="flex flex-col gap-2 px-3.5 pb-3">
      <CodeWell>{command}</CodeWell>
      {note === null ? null : <ApprovalNote>{note}</ApprovalNote>}
    </div>
    <p className="text-caption text-text-subtle truncate px-3.5 pb-3">{where}</p>
    <div className="border-hairline flex items-center gap-1.5 border-t px-3.5 py-2.5">
      <Button variant="primary" onClick={answer.onApprove}>
        Approve
      </Button>
      {answer.onAlwaysAllow === null ? null : (
        <Button variant="secondary" className="px-2.5" onClick={answer.onAlwaysAllow}>
          Always here
        </Button>
      )}
      <span className="flex-1" />
      <Button variant="ghost" className="px-2.5" onClick={answer.onDeny}>
        Deny
      </Button>
    </div>
  </div>
);

const HarnessCard = ({ harness, onAlwaysAllow, ...rest }: CardProps & { harness: Harness }) =>
  onAlwaysAllow === null ? (
    <ApprovalCard harness={harness} {...rest} />
  ) : (
    <ApprovalCard harness={harness} {...rest} onAlwaysAllow={onAlwaysAllow} />
  );

export const CommandApproval = ({
  request,
  wants,
  harness,
  hostKey,
  where,
  onRespond,
}: {
  readonly request: ApprovalRequest;
  readonly wants: string;
  readonly harness: Harness | null;
  readonly hostKey: string;
  readonly where: ReactNode;
  readonly onRespond: (decision: ApprovalDecision) => void;
}) => {
  const theirs = useOnSharedHost(hostKey);
  const who = approvalAsker(request) ?? (harness === null ? "The agent" : harnessHue(harness).name);

  const command = askedText(request);

  const props: CardProps = {
    // A Harness that titles the request with its command says why in the detail.
    title:
      request.title === command ? (commandDetail(request).rest ?? request.title) : request.title,
    summary: `${who} ${wants}`,
    command,
    note: hiddenNote(request),
    where,
    onApprove: () => onRespond(Decisions.Allow({ remember: false })),
    onAlwaysAllow: offersRemember(request, theirs)
      ? () => onRespond(Decisions.Allow({ remember: true }))
      : null,
    onDeny: () => onRespond(Decisions.Deny({ reason: null })),
  };

  return (
    <div className="rounded-card border-hairline bg-surface-raised border" data-testid="approval">
      {harness === null ? (
        <UnknownHarnessCard {...props} />
      ) : (
        <HarnessCard harness={harness} {...props} />
      )}
    </div>
  );
};
