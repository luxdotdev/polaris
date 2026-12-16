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
import { hasCapability, useHost, useSession } from "../hooks.ts";
import {
  editSubagentDraft,
  readSubagentDraft,
  settleSubagentSend,
  startSubagentSend,
  subagentDraftKey,
  takeSubagentDraft,
  useSubagentDraft,
} from "../subagentDrafts.ts";
import type { SubagentGate } from "./subagentGate.ts";
import { type SteerAbility, type SubagentSendMode, subagentSendMode } from "./subagentSend.ts";

export { CATCHING_UP } from "./subagentGate.ts";

/** ↵ sends; ⇧↵ is a new line; nothing sends while blank or a send is in flight. */
export const sendsOn = (event: Pick<KeyboardEvent, "key" | "shiftKey" | "nativeEvent">) =>
  event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing;

const COPY = {
  send: { button: "Send", placeholder: "Message {name}", failure: "Couldn't message {name}" },
  steer: { button: "Steer", placeholder: "Steer {name}'s turn", failure: "Couldn't steer {name}" },
  queue: {
    button: "Queue",
    placeholder: "Queue a message for {name} after this turn",
    failure: "Couldn't queue for {name}",
  },
  checking: { button: "Send", placeholder: "Checking whether {name} can be steered…", failure: "" },
} as const;

const turnCommand = (sessionId: SessionId, text: string, mode: "send" | "queue"): Command => {
  const turn = { sessionId, prompt: text, attachments: [] };

  return mode === "queue" ? Commands.SendTurn({ ...turn, queue: true }) : Commands.SendTurn(turn);
};

/** Whether a steer reaches it: `steersAttachments` is the listing's only sign that it steers. */
export const useSteerAbility = (
  hostKey: string,
  harness: HarnessKind | null,
  working: boolean
): SteerAbility => {
  const hostCan = hasCapability(useHost(hostKey), "session.steer");
  const listing = useHarnessModels(hostKey, harness ?? "", working && hostCan && harness !== null);

  if (!hostCan || harness === null) return "no";

  if (listing.loading) return "checking";

  return listing.steersAttachments ? "yes" : "no";
};

/** The pane's one send mode: its composer and its failed steers' buttons both read it. */
export const useSubagentSendMode = (
  hostKey: string,
  session: SessionId,
  harness: HarnessKind | null,
  working: boolean,
  gate: SubagentGate
): SubagentSendMode => {
  const steer = useSteerAbility(hostKey, harness, working);
  const turnRunning = useSession(hostKey, session).turns.at(-1)?.turn.status === "working";

  return subagentSendMode({ away: gate.reason, working, steer, turnRunning });
};

export const SubagentComposer = ({
  hostKey,
  session,
  name,
  mode,
  gate,
  onSteer,
}: {
  readonly hostKey: string;
  readonly session: SessionId;
  /** The Subagent's name, for the placeholder and the accessible names. */
  readonly name: string;
  /** What ↵ does now (`useSubagentSendMode`), as its failed steers read it. */
  readonly mode: SubagentSendMode;
  /** The pane's readiness gate: nothing sends until it opens. */
  readonly gate: SubagentGate;
  /** Steers through its outbox, which shows the steer until it lands; false when it can't. */
  readonly onSteer: (text: string) => boolean;
}) => {
  const key = subagentDraftKey(hostKey, session);
  const draft = useSubagentDraft(key);
  const text = draft.text.trim();
  const blocked = mode.kind === "away" || mode.kind === "checking" || draft.sending !== null;

  const submit = async () => {
    const draftNow = readSubagentDraft(key);
    const sent = draftNow.text.trim();

    if (mode.kind === "away" || mode.kind === "checking") return;

    if (sent === "" || draftNow.sending !== null || !gate.still()) return;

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
