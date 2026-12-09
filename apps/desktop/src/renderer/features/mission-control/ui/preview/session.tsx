/**
 * A session in the preview: where it is and what it's doing, and its first request answered in
 * place with the Needs You card (an approval, a question or a Secret Request, each by its kind).
 */
import { shortcutLabel } from "../../../../../shared/chord.ts";
import type { SessionId } from "@polaris/protocol";
import { Celestial, harnessHue, sessionCelestial } from "@polaris/ui";
import { age, sessionStateLabel } from "../../../../shell/copy.ts";
import { useApp, useShellActions } from "../../../../shell/hooks.ts";
import { useNow } from "../../../../shell/useNow.ts";
import { openSessionReview } from "../../../../routes/review.ts";
import { useInboxUntimed } from "../../../needs-you/hooks.ts";
import type { WaitingSession } from "../../../needs-you/model/inbox.ts";
import { NeedsYouCard } from "../../../needs-you/ui/Hover.tsx";
import type { SessionItem } from "../../model/types.ts";
import { Action, Actions, Kicker, Meta } from "./parts.tsx";

/** The session's entry in Needs you, when it waits on the user. */
export const useWaiting = (
  hostKey: string | null,
  sessionId: SessionId | null
): WaitingSession | null => {
  const inbox = useInboxUntimed();

  if (hostKey === null || sessionId === null) return null;

  return (
    inbox.waiting.find((w) => w.hostKey === hostKey && w.entry.session.id === sessionId) ?? null
  );
};

/** The request answered in place; `onClose` closes Mission Control before an action opens the session. */
export const WaitingCard = ({
  item,
  onClose,
}: {
  readonly item: WaitingSession;
  readonly onClose: () => void;
}) => (
  <div
    className="rounded-row border-hairline bg-surface-raised overflow-hidden border"
    data-testid="preview-request"
    data-kind={item.requests[0]?.kind}
  >
    <NeedsYouCard item={item} onOpen={onClose} approveKey={false} />
  </div>
);

const KICKER: Readonly<Record<NonNullable<SessionItem["needsYou"]>, string>> = {
  approval: "session · approval",
  question: "session · asks you",
  secret: "session · secret request",
  "handed-up": "session · handed to you",
  failed: "session · failed",
  limited: "session · usage limit",
};

export const SessionPreviewPane = ({
  item,
  onClose,
}: {
  readonly item: SessionItem;
  readonly onClose: () => void;
}) => {
  const entry = useApp((s) => s.hostModels[item.hostKey]?.sessions.get(item.sessionId));
  const workspace = useApp((s) => s.hostModels[item.hostKey]?.workspaces.get(item.workspaceId));
  const waiting = useWaiting(item.hostKey, item.sessionId);
  const actions = useShellActions();
  const now = useNow();

  if (entry === undefined) return null;
  const { session } = entry;
  const request = waiting?.requests[0];
  // A Secret Request waits in a needs-you session too: say which kind it is.
  const secret = request?.kind === "secret";

  const kicker =
    item.needsYou === null
      ? `session · ${sessionStateLabel[item.state]}`
      : secret
        ? "session · secret"
        : KICKER[item.needsYou];

  const meta = [
    harnessHue(session.harness).name,
    workspace?.name ?? null,
    session.model,
    age(session.updatedAt, now),
  ].filter((p): p is string => p !== null && p !== "");

  const open = () => {
    onClose();
    actions.selectSession({ hostKey: item.hostKey, sessionId: item.sessionId });
  };

  const review = () => {
    open();
    openSessionReview(actions, item.hostKey, item.sessionId);
  };

  return (
    <div className="p-panel gap-panel flex flex-col" data-testid="session-preview">
      <div className="flex flex-col gap-1.5">
        <Kicker needsYou={item.needsYou !== null && item.needsYou !== "failed"}>{kicker}</Kicker>
        <div className="gap-gap flex items-center">
          <Celestial
            body={sessionCelestial(session.celestial, false)}
            harness={session.harness}
            size={16}
            working={session.state === "working"}
            dormant={session.state === "dormant"}
          />
          <h3 className="text-label text-text-strong min-w-0 truncate">{item.title}</h3>
        </div>
        <Meta>{meta.join(" · ")}</Meta>
      </div>
      {waiting === null ? null : <WaitingCard item={waiting} onClose={onClose} />}
      <Actions>
        <Action primary={waiting === null} label="Open" keys="↵" onClick={open} />
        <Action label="Open in Review" keys={shortcutLabel("CmdOrCtrl+Enter")} onClick={review} />
      </Actions>
    </div>
  );
};
