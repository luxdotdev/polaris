/**
 * Output's Subagent tab composer for a Polaris Subagent (ADR 0143). Between its Turns a message
 * is a Turn; while one runs it steers where its Harness can, else it queues for after it.
 */
import type { Command, HarnessKind, SessionId } from "@polaris/protocol";
import { Button, Textarea } from "@polaris/ui";
import type { KeyboardEvent } from "react";
import { Commands } from "../../../commands.ts";
import { useHarnessModels } from "../../harness/index.ts";
import { send } from "../dispatch.ts";
import { hasCapability, useHost, useHostAway } from "../hooks.ts";
import {
  editSubagentDraft,
  readSubagentDraft,
  settleSubagentSend,
  startSubagentSend,
  subagentDraftKey,
  takeSubagentDraft,
  useSubagentDraft,
} from "../subagentDrafts.ts";

/** ↵ sends; ⇧↵ is a new line; nothing sends while blank or a send is in flight. */
export const sendsOn = (event: Pick<KeyboardEvent, "key" | "shiftKey" | "nativeEvent">) =>
  event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing;

/** What ↵ does now: a Turn, a steer into the running one, a message queued after it, or nothing. */
export type SubagentSendMode =
  | { readonly kind: "send" | "steer" | "queue" }
  | { readonly kind: "away"; readonly reason: string };

export const subagentSendMode = (input: {
  readonly away: string | null;
  /** Its own feed hasn't caught up: whether it works isn't known yet. */
  readonly catchingUp?: boolean;
  readonly working: boolean;
  /** The Host and the Subagent's Harness both steer; false while the Harness's answer is pending. */
  readonly canSteer: boolean;
}): SubagentSendMode => {
  if (input.away !== null) return { kind: "away", reason: input.away };

  if (input.catchingUp === true) return { kind: "away", reason: CATCHING_UP };

  if (!input.working) return { kind: "send" };

  return { kind: input.canSteer ? "steer" : "queue" };
};

/** Said while its own feed catches up, before anything can be sent. */
export const CATCHING_UP = "Catching up on its transcript…";

const COPY = {
  send: { button: "Send", placeholder: "Message {name}", failure: "Couldn't message {name}" },
  steer: { button: "Steer", placeholder: "Steer {name}'s turn", failure: "Couldn't steer {name}" },
  queue: {
    button: "Queue",
    placeholder: "Queue a message for {name} after this turn",
    failure: "Couldn't queue for {name}",
  },
} as const;

const turnCommand = (sessionId: SessionId, text: string, mode: "send" | "queue"): Command => {
  const turn = { sessionId, prompt: text, attachments: [] };

  return mode === "queue" ? Commands.SendTurn({ ...turn, queue: true }) : Commands.SendTurn(turn);
};

/** Whether a steer reaches it: `steersAttachments` is the listing's only sign that it steers. */
export const useCanSteer = (hostKey: string, harness: HarnessKind | null, working: boolean) => {
  const hostCan = hasCapability(useHost(hostKey), "session.steer");
  const listing = useHarnessModels(hostKey, harness ?? "", working && hostCan && harness !== null);

  return hostCan && harness !== null && !listing.loading && listing.steersAttachments;
};

export const SubagentComposer = ({
  hostKey,
  session,
  name,
  harness,
  working,
  catchingUp,
  onSteer,
}: {
  readonly hostKey: string;
  readonly session: SessionId;
  /** The Subagent's name, for the placeholder and the accessible names. */
  readonly name: string;
  /** Its own Harness; null when the roster doesn't say. */
  readonly harness: HarnessKind | null;
  /** Its own session runs a Turn now. */
  readonly working: boolean;
  /** Its own feed hasn't caught up yet: nothing sends until it has. */
  readonly catchingUp: boolean;
  /** Steers through its outbox, which shows the steer until it lands; false when it can't. */
  readonly onSteer: (text: string) => boolean;
}) => {
  const key = subagentDraftKey(hostKey, session);
  const draft = useSubagentDraft(key);
  const { away } = useHostAway(hostKey);
  const canSteer = useCanSteer(hostKey, harness, working);
  const mode = subagentSendMode({ away, catchingUp, working, canSteer });
  const text = draft.text.trim();
  const blocked = mode.kind === "away" || draft.sending !== null;

  const submit = async () => {
    const draftNow = readSubagentDraft(key);
    const sent = draftNow.text.trim();

    if (mode.kind === "away" || sent === "" || draftNow.sending !== null) return;

    // A steer leaves the draft at once: the pane shows it until it lands, or why it didn't.
    if (mode.kind === "steer") {
      if (onSteer(sent)) takeSubagentDraft(key);

      return;
    }

    const revision = startSubagentSend(key);
    const failure = COPY[mode.kind].failure.replace("{name}", name);
    const ok = await send(hostKey, turnCommand(session, sent, mode.kind), failure);

    settleSubagentSend(key, revision, ok);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!sendsOn(event)) return;
    event.preventDefault();
    void submit();
  };

  const placeholder =
    mode.kind === "away" ? mode.reason : COPY[mode.kind].placeholder.replace("{name}", name);

  return (
    <form
      className="border-hairline flex shrink-0 items-end gap-2 border-t px-4 py-3"
      data-testid="subagent-composer"
      data-mode={mode.kind}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        bare
        rows={1}
        value={draft.text}
        placeholder={placeholder}
        aria-label={`Message ${name}`}
        className="max-h-40 min-h-7 py-1"
        onChange={(event) => editSubagentDraft(key, event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button type="submit" size="sm" disabled={text === "" || blocked}>
        {mode.kind === "away" ? "Send" : COPY[mode.kind].button}
      </Button>
    </form>
  );
};
