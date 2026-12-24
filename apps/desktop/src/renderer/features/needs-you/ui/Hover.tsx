/**
 * The Needs You hover card (Paper 1-0): hover a waiting session's row, or a Workspace chip
 * with one waiting, and answer without opening it. Approvals show the command in a well with
 * Approve / Always here / Deny; questions show the question and its numbered answers; a Secret
 * Request shows its label and opens the session, where its card takes the value.
 */
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { askedText, hiddenNote, type SessionId, type WorkspaceId } from "@polaris/protocol";
import {
  ApprovalCard,
  Button,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  harnessHue,
  PixelKeyIcon,
  QuestionCard,
} from "@polaris/ui";
import { type ReactElement, useEffect, useId, useSyncExternalStore } from "react";
import { useShellActions } from "../../../shell/hooks.ts";
import { useNow } from "../../../shell/useNow.ts";
import { age } from "../../../shell/copy.ts";
import { useInboxUntimed } from "../hooks.ts";
import { modalOpen } from "../modal.ts";
import { type HoverEvent, hoverShown, hovers } from "../model/hover.ts";
import type { WaitingSession } from "../model/inbox.ts";
import { wantsOf } from "../model/popover.ts";
import { offersAlwaysAllow, quickLabel } from "../../data/approval/decide.ts";
import { useOnSharedHost } from "../../sharing/index.ts";
import { dataWantsLine } from "../../data/approval/model.ts";
import { answerDecision, questionViews } from "../../session/model/question.ts";
import { questionSteps } from "../../session/ui/questionSteps.tsx";
import { askingForSecret } from "../../session/model/secret.ts";
import { questionProgress, setQuestionProgress, uiKey, useSessionUi } from "../../session/state.ts";
import { approve, decide, deny } from "../respond.ts";
import { where } from "./Inbox.tsx";

export interface NeedsYouHoverProps {
  readonly hostKey: string;
  /** A session row: that session's first request. */
  readonly sessionId?: SessionId;
  /** A Workspace chip: the longest-waiting session in it. */
  readonly workspaceId?: WorkspaceId;
  readonly children: ReactElement;
}

export interface NeedsYouCardProps {
  readonly item: WaitingSession;
  /** Runs before an action opens the session, so an overlay showing the card can close first. */
  readonly onOpen?: () => void;
  /** Shows ↵ on Approve; Mission Control's ↵ opens the row instead. */
  readonly approveKey?: boolean;
}

/** One waiting session's first request, answered in place: the hover card's body (Mission Control reuses it). */
export const NeedsYouCard = ({ item, onOpen, approveKey = true }: NeedsYouCardProps) => {
  const now = useNow(30_000);
  const { selectSession } = useShellActions();
  const theirs = useOnSharedHost(item.hostKey);
  const { session } = item.entry;
  const request = item.requests[0];
  // A question's progress is the conversation's, so a sent answer stays sent however the card reopens.
  const kept = uiKey(item.hostKey, session.id);
  const ui = useSessionUi(kept);

  if (request === undefined) return null;
  const target = { hostKey: item.hostKey, sessionId: session.id, request };
  const name = harnessHue(session.harness).name;

  const open = () => {
    onOpen?.();
    selectSession({ hostKey: item.hostKey, sessionId: session.id });
  };

  if (request.kind === "secret") {
    return (
      <div className="flex flex-col gap-2.5 p-3.5" data-testid="needs-you-hover-secret">
        <div className="flex items-center gap-2.5">
          <PixelKeyIcon size={14} className="text-needs-you shrink-0" />
          <p className="text-caption text-text-subtle min-w-0 flex-1 truncate">
            {askingForSecret(name)} · {age(request.openedAt, now)}
          </p>
        </div>
        <p className="text-label text-text-strong [overflow-wrap:anywhere]">{request.title}</p>
        <div className="flex justify-end">
          <Button variant="primary" onClick={open}>
            Answer in the conversation
          </Button>
        </div>
      </div>
    );
  }

  if (request.kind === "computer-use") {
    return (
      <div className="flex flex-col gap-2.5 p-3.5" data-testid="needs-you-hover-computer-use">
        <p className="text-caption text-text-subtle min-w-0 truncate">
          {name} wants computer use · {age(request.openedAt, now)}
        </p>
        <p className="text-label text-text-strong [overflow-wrap:anywhere]">{request.title}</p>
        <div className="flex justify-end">
          <Button variant="primary" onClick={open}>
            Answer in the conversation
          </Button>
        </div>
      </div>
    );
  }

  if (request.kind === "question") {
    const views = questionViews(request);
    const typed = views.some((v) => v.answers.length === 0);
    const progress = questionProgress(ui, request);

    return (
      <div className="flex flex-col">
        <QuestionCard
          key={hostApprovalKey(item.hostKey, request)}
          className="rounded-none border-0"
          harness={session.harness}
          age={age(request.openedAt, now)}
          questions={questionSteps(views)}
          {...(progress === null ? {} : { progress })}
          onProgressChange={(next) => setQuestionProgress(kept, request, next)}
          onAnswer={(picks) => decide(target, answerDecision(views, picks))}
        />
        {typed ? (
          <div className="border-hairline flex justify-end border-t px-3.5 py-2.5">
            <Button onClick={open}>Answer in the conversation</Button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <ApprovalCard
      harness={session.harness}
      title={session.title || "Untitled session"}
      summary={`${dataWantsLine(session.title, request) ?? `${name} ${wantsOf(request)}`} · ${age(request.openedAt, now)}`}
      command={askedText(request)}
      note={hiddenNote(request)}
      where={
        item.branch === null
          ? where(item, null, now)
          : `${where(item, null, now)} · ⎇ ${item.branch}`
      }
      approveLabel={quickLabel(request)}
      onApprove={() => void approve(target, false, open)}
      {...(offersAlwaysAllow(request, theirs)
        ? { onAlwaysAllow: () => void approve(target, true) }
        : {})}
      onDeny={() => void deny(target, open)}
      approveKey={approveKey}
    />
  );
};

const useWaiting = ({ hostKey, sessionId, workspaceId }: Omit<NeedsYouHoverProps, "children">) => {
  const inbox = useInboxUntimed();

  return inbox.waiting.find(
    (w) =>
      w.hostKey === hostKey &&
      (sessionId === undefined || w.entry.session.id === sessionId) &&
      (workspaceId === undefined || w.entry.session.workspaceId === workspaceId)
  );
};

/** How long a card stays after the pointer leaves, so it can be reached. */
const CLOSE_MS = 150;

/** The trigger's own snapshot in `hovers`, forgotten when the trigger unmounts. */
const useHover = (waiting: boolean, modal: boolean) => {
  const key = useId();
  const snapshot = useSyncExternalStore(hovers.subscribe, () => hovers.get(key));
  const send = (event: HoverEvent) => hovers.send(key, event);

  useEffect(() => () => hovers.forget(key), [key]);

  // Nothing to answer, or a modal over it: the card goes and forgets the pointer on it.
  useEffect(() => {
    if (!waiting || modal) hovers.send(key, { type: "gone" });
  }, [key, waiting, modal]);

  useEffect(() => {
    if (snapshot.value !== "closing") return undefined;
    const timer = setTimeout(() => hovers.send(key, { type: "elapsed" }), CLOSE_MS);

    return () => clearTimeout(timer);
  }, [key, snapshot.value]);

  return { shown: hoverShown(snapshot, waiting, modal), send };
};

export const NeedsYouHover = ({ children, ...target }: NeedsYouHoverProps) => {
  const item = useWaiting(target);
  const modal = useSyncExternalStore(modalOpen.subscribe, modalOpen.get);
  const { shown, send } = useHover(item !== undefined, modal);

  if (item === undefined) return children;

  return (
    <HoverCard
      openDelay={350}
      closeDelay={CLOSE_MS}
      open={shown}
      onOpenChange={(open) => send({ type: "want", open })}
    >
      <HoverCardTrigger
        asChild
        onPointerEnter={() => send({ type: "enter" })}
        onPointerDown={() => send({ type: "press" })}
        onPointerLeave={() => send({ type: "leave" })}
        onFocus={(event) =>
          send({ type: "focus", visible: event.currentTarget.matches(":focus-visible") })
        }
        onBlur={() => send({ type: "blur" })}
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent
        side="right"
        align="start"
        sideOffset={8}
        data-testid="needs-you-hover"
        onPointerEnter={() => send({ type: "cardEnter" })}
        onPointerLeave={() => send({ type: "cardLeave" })}
      >
        <NeedsYouCard item={item} />
      </HoverCardContent>
    </HoverCard>
  );
};
